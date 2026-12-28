import type { person } from "./person.ts";
import type { Page } from "playwright-core";
import { board, card, finish, phase, press, tasks, terminal } from "./board.ts";

// A person comes back after a while, reads what happened and changes the
// course.
const report = `## What I found

The export times out for forms with more than **50,000** responses.

| Responses | Before | After | Memory before | Memory after |
| ---: | ---: | ---: | ---: | ---: |
| 50,000 | 61 s | 9 s | 1.9 GB | 104 MB |

1. I did not change the XLSX export.
2. \`src/export/stream.ts\` reads responses in pages of 500.
`;
// The words of Claude Code 2.1 for a busy service, and a long path.
const failure =
  "API Error: 529 Overloaded. This is a server-side issue, usually temporary — try again in a moment. The session /Users/person/.claude/projects/-work-canopy/6f0c7c1e-8b7a-4f7e-9a43-0b0f3a1c2d9e.jsonl was kept.";

/** One task is done, one failed, one was not allowed, one runs, one waits. */
async function away(page: Page) {
  await press(page, "Run 5 tasks").click();
  await phase(page, 1, "running");
  await finish(page, 1, "done", report);
  await phase(page, 2, "running");
  await finish(page, 2, "failed", failure);
  await finish(page, 5, "interrupted", "Bash(git push)");
  await phase(page, 5, "needs");
}
async function back(page: Page, origin: string) {
  await tasks(page, origin);
  await away(page);
}
const opened = (id: number) => async (page: Page, origin: string) => {
  await back(page, origin);
  await card(page, id).click();
  await board(page).locator(".side").waitFor();
};

export const states = {
  "come back": back,
  done: opened(1),
  failed: opened(2),
  running: opened(3),
  "not allowed": opened(5),
  async "from a terminal"(page: Page, origin: string) {
    await back(page, origin);
    await press(page, "Terminal").click();
    await page.locator(".xterm textarea:focus").waitFor({ state: "attached" });
  },
};

const fromTerminal = states["from a terminal"];
export const keyTasks = [
  {
    name: "Go from a terminal to what needs me and run it again",
    budget: 3,
    start: fromTerminal,
    async run(user: ReturnType<typeof person>, page: Page) {
      await user.click(page.getByRole("button", { name: /^Tasks/ }));
      const again = press(page, "Run again");
      await page.waitForTimeout(300);
      if (!(await again.count()))
        await user.click(
          board(page)
            .getByRole("button", { name: /needs? you/ })
            .first(),
        );
      await user.click(again);
      await page.waitForTimeout(300);
    },
  },
  {
    name: "The same with the keyboard",
    budget: 7,
    start: fromTerminal,
    async run(user: ReturnType<typeof person>, page: Page) {
      const at = (words: string) =>
        page.evaluate(
          (words) =>
            new RegExp(words).test(
              (document.activeElement as HTMLElement)!.innerText,
            ),
          words,
        );
      await user.press("Meta+Shift+B");
      await page.waitForTimeout(300);
      if (!(await press(page, "Run again").count())) {
        for (let i = 0; i < 40 && !(await at("needs? you")); i++)
          await user.press("Tab");
        await user.press("Enter");
        await page.waitForTimeout(300);
      }
      for (let i = 0; i < 60 && !(await at("^Run again")); i++)
        await user.press("Tab");
      await user.press("Enter");
      await page.waitForTimeout(300);
    },
  },
  {
    name: "Read a new result",
    budget: 2,
    start: fromTerminal,
    async run(user: ReturnType<typeof person>, page: Page) {
      await user.click(page.getByRole("button", { name: /^Tasks/ }));
      await user.click(card(page, 1));
      await board(page).getByRole("cell", { name: "104 MB" }).waitFor();
    },
  },
  {
    name: "Stop one task",
    budget: 3,
    start: terminal,
    async run(user: ReturnType<typeof person>, page: Page) {
      await user.press("Meta+Shift+B");
      await press(page, "Run 5 tasks").click();
      await phase(page, 5, "running");
      await user.click(card(page, 5));
      await user.click(press(page, "Stop"));
      await page.locator('[data-task="5"]:not([data-phase=running])').waitFor();
    },
  },
];
