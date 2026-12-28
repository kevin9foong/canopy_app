import type { person } from "./person.ts";
import type { Page } from "playwright-core";
import { busy, desk, first, focused, pane, print } from "./desk.ts";

// A person runs several agents and watches for the one that waits.
const log = Array.from(
  { length: 60 },
  (_, i) => `line ${i} of the build output`,
).join("\n");

async function waiting(page: Page, origin: string) {
  await busy(page, origin);
  await desk(page, "bell", 2);
  await desk(page, "bell", 4);
  await desk(page, "done", 3);
  await page.waitForTimeout(400);
}
const report = {
  claude: "installed",
  agents: [
    {
      agent: "codex",
      age: 720,
      limits: [{ minutes: 10080, used: 91, resetsIn: 90000 }],
    },
    {
      agent: "claude",
      age: 5,
      limits: [
        { minutes: 300, used: 70, resetsIn: 8000 },
        { minutes: 10080, used: 41, resetsIn: 260000 },
      ],
    },
  ],
};

export const states = {
  waiting,
  async "waiting in a split"(page: Page, origin: string) {
    await first(page, origin);
    await page.keyboard.press("Meta+d");
    await focused(page, 2);
    await desk(page, "title", 1, "claude");
    await desk(page, "bell", 1);
    await page.waitForTimeout(400);
  },
  async find(page: Page, origin: string) {
    await first(page, origin);
    await print(page, log);
    await page.keyboard.press("Meta+f");
    await page.keyboard.insertText("build");
  },
  async usage(page: Page, origin: string) {
    await waiting(page, origin);
    await desk(page, "usage", report);
    await page.evaluate(() => dispatchEvent(new Event("focus")));
    await page.locator("footer button.usage").click();
  },
  async "close a running program"(page: Page, origin: string) {
    await busy(page, origin);
    await page.keyboard.press("Meta+w");
    await page
      .getByRole("button", { name: /^(End session|Close (pane|tab))$/ })
      .waitFor();
  },
  async "session ended"(page: Page, origin: string) {
    await first(page, origin);
    await page.keyboard.press("Meta+d");
    await focused(page, 2);
    await page.evaluate(() => {
      window.canopyFixture.end();
      window.canopyFixture.advance(100);
    });
  },
  async "connection lost"(page: Page, origin: string) {
    await first(page, origin);
    await page.evaluate(() => {
      window.canopyFixture.disconnect();
      window.canopyFixture.advance(5000);
    });
  },
};

export const keyTasks = [
  {
    name: "Go to each of the two agents that wait",
    budget: 2,
    start: waiting,
    async run(user: ReturnType<typeof person>, page: Page) {
      const bell = page
        .locator("footer")
        .getByRole("button", { name: /waits|attention|Bell|Needs you/i })
        .first();
      await user.click(bell);
      await page.waitForTimeout(500);
      const seen = await page.evaluate(() => window.canopyDesk.state().active);
      await user.click(bell);
      await page.waitForFunction((seen) => {
        const { active } = window.canopyDesk.state();
        return active !== seen && [2, 4].includes(active);
      }, seen);
    },
  },
  {
    name: "Find a word in the output",
    budget: 2,
    start: states.find,
    async run(user: ReturnType<typeof person>, page: Page) {
      await page.keyboard.press("Escape");
      await user.press("Meta+f");
      await user.type("line 7 ");
      await page.getByText(/1 of 1|1\/1/).waitFor();
      await page.keyboard.press("Escape");
      await focused(page, 1);
    },
  },
  {
    name: "Close a pane that runs a program",
    budget: 2,
    start: busy,
    async run(user: ReturnType<typeof person>, page: Page) {
      await user.press("Meta+w");
      await user.press("Enter");
      await pane(page, 6).waitFor({ state: "detached" });
    },
  },
  {
    name: "Open the reply of the agent as a document",
    budget: 1,
    start: first,
    async run(user: ReturnType<typeof person>, page: Page) {
      await print(page, "Report done.\nuser@host project % ");
      await user.press("Meta+Shift+R");
      await page.getByRole("dialog", { name: /^Preview/ }).waitFor();
      await page.keyboard.press("Escape");
      await focused(page, 1);
    },
  },
];
