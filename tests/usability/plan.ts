import type { person } from "./person.ts";
import type { Page } from "playwright-core";
import assert from "node:assert/strict";
import {
  board,
  chains,
  empty,
  newest,
  phase,
  press,
  saved,
  tasks,
  terminal,
} from "./board.ts";

// A person queues several chains of goals to run one after the other.
const goals = [
  "Research how other calendar apps import events",
  "Write the plan for the import",
  "Build the import from the plan",
  "Test the import with large files",
  "Review the change and fix what you find",
];
const long = (chain: number, step: number) =>
  `${goals[step % goals.length]} for a team with several owners, part ${chain + 1}`;

export const states = {
  empty,
  planned: tasks,
  async "new task"(page: Page, origin: string) {
    await tasks(page, origin);
    await press(page, "New task").click();
    await board(page)
      .getByRole("complementary", { name: "New task" })
      .waitFor();
  },
  async "five chains"(page: Page, origin: string) {
    await empty(page, origin);
    await chains(page, 5, 4, long);
  },
  async "run later"(page: Page, origin: string) {
    await tasks(page, origin);
    await press(page, "Run later").click();
  },
};

const after = async (
  page: Page,
  first: Awaited<ReturnType<typeof import("./board.ts").saved>>,
) => {
  const chain = (await saved(page)).slice(-5);
  assert.deepEqual(
    chain.map(([, draft]) => draft.instruction),
    goals,
  );
  assert.deepEqual(
    chain.map(([, draft]) => draft.dependencies),
    [first, ...chain.slice(0, 4).map(([id]) => [id])],
  );
};

export const keyTasks = [
  {
    name: "Run every task, from a terminal",
    budget: 2,
    start: terminal,
    async run(user: ReturnType<typeof person>, page: Page) {
      await user.press("Meta+Shift+B");
      await user.click(press(page, "Run 5 tasks"));
      await phase(page, 1, "running");
    },
  },
  {
    name: "Save a first task and run it",
    budget: 4,
    start: empty,
    async run(user: ReturnType<typeof person>, page: Page) {
      await user.press("n");
      await user.type(goals[0]);
      await user.press("Meta+Enter");
      await user.click(press(page, "Run 1 task"));
      await phase(page, (await newest(page))![0], "running");
    },
  },
  {
    name: "Five goals as one chain, with the keyboard",
    budget: 11,
    start: empty,
    async run(user: ReturnType<typeof person>, page: Page) {
      await user.press("n");
      const next = press(page, "Save and add next");
      const quick = (await next.count()) > 0;
      for (const [index, goal] of goals.entries()) {
        const side = board(page).locator(".side textarea").first();
        await side.waitFor();
        await user.type(goal);
        if (index === goals.length - 1) await user.press("Meta+Enter");
        else if (quick) await user.press("Meta+Shift+Enter");
        else {
          await user.press("Meta+Enter");
          const [id] = (await newest(page))!;
          const add = board(page).locator(`[data-task="${id}"] .step-add`);
          await add.waitFor({ state: "attached" });
          for (let i = 0; i < 40; i++) {
            await user.press("Tab");
            if (await add.evaluate((el) => el === document.activeElement))
              break;
          }
          await user.press("Enter");
        }
      }
      await page.waitForFunction(() => window.agents.tasks().length === 11);
      await after(page, []);
    },
  },
];
