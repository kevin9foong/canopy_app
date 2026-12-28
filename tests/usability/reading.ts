import type { person } from "./person.ts";
import type { Page } from "playwright-core";
import assert from "node:assert/strict";
import { desk, first, focused, print } from "./desk.ts";

// A person reads what an agent made.
const preview = (page: Page) => page.getByRole("dialog", { name: /^Preview/ });
const reply = `# How the export works

The export reads a form **in pages** and writes each page as it arrives.

## Numbers

| Service | Owner | Region | Requests per second | Error rate | Memory | Queue | Last change |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- |
| export-api | Platform team | Singapore | 1,204 | 0.02% | 104 MB | 12 | Reads responses in pages of 500 |
| export-worker | Platform team | Singapore | 310 | 0.40% | 1.9 GB | 4,410 | Retries a page three times |
| notifications | Growth team | Tokyo | 88 | 0.00% | 64 MB | 0 | Sends one mail for each export |

## Flow

\`\`\`mermaid
flowchart LR
  A[Form owner] --> B[Export API] --> C[(Responses)]
  B --> D[Worker] --> E[Object store]
  D --> F{Failed?}
  F -- yes --> D
  F -- no --> G[Mail]
\`\`\`

\`\`\`ts
for await (const page of pages(form, 500)) await out.write(page.map(toRow).join("\\n") + "\\n"); // one long line of code
\`\`\`

1. Read [the plan](docs/plan.md).
2. Then see \`src/export/stream.ts\`.
`;

async function show(page: Page, origin: string, text: string) {
  await first(page, origin);
  await desk(page, "file", "docs/plan.md", "# The plan\n\nFirst this.\n");
  await print(page, text);
  // A small window shows only the end of the text. The selection has it all.
  await page.keyboard.press("Meta+a");
  await page.keyboard.press("Meta+Shift+R");
  await preview(page).waitFor();
}

export const states = {
  async reply(page: Page, origin: string) {
    await show(page, origin, reply);
    await preview(page).locator(".md-diagram img").first().waitFor();
  },
  async "wide table"(page: Page, origin: string) {
    await show(page, origin, reply);
    await preview(page).locator(".md-diagram img").first().waitFor();
    await preview(page).locator(".md-table table").scrollIntoViewIfNeeded();
  },
  async "broken diagram"(page: Page, origin: string) {
    await show(
      page,
      origin,
      "# Broken\n\n```mermaid\nflowchart LR\n  A --> \n  ((\n```\n",
    );
    await page.waitForTimeout(700);
  },
  "nothing to show": (page: Page, origin: string) => show(page, origin, "\n"),
};

export const keyTasks = [
  {
    name: "Read the last column of a wide table",
    budget: 2,
    start: async (page: Page, origin: string) => {
      await first(page, origin);
      await print(page, reply);
    },
    async run(user: ReturnType<typeof person>, page: Page) {
      await user.press("Meta+Shift+R");
      const last = preview(page).getByRole("columnheader", {
        name: "Last change",
      });
      await last.waitFor();
      const inView = () =>
        last.evaluate((el) => {
          const edge = el.closest(".md-table")!.getBoundingClientRect().right;
          return el.getBoundingClientRect().right <= edge + 1;
        });
      if (!(await inView())) {
        await user.click(last);
        await user.press("ArrowRight");
      }
      assert(await inView(), "The last column stays out of view");
      // The names that a person sees can be a copy over those of the table.
      const beside = await preview(page).evaluate((dialog) => {
        const copy = dialog.querySelector("[inert] table")?.parentElement;
        const name = copy?.querySelector("th:last-child");
        return name
          ? name.getBoundingClientRect().right -
              copy!.getBoundingClientRect().right
          : 0;
      });
      assert(beside <= 1, "The name of the last column stays out of view");
      await page.keyboard.press("Escape");
      await focused(page, 1);
    },
  },
  {
    name: "Follow a link to a file and come back",
    budget: 2,
    start: (page: Page, origin: string) => states.reply(page, origin),
    async run(user: ReturnType<typeof person>, page: Page) {
      await user.click(preview(page).getByRole("link", { name: "the plan" }));
      await preview(page).getByText("First this.").waitFor();
      const back = preview(page).getByRole("button", { name: /^Back/ });
      if (await back.count()) await user.click(back);
      else {
        await user.press("Escape");
        await user.press("Meta+Shift+R");
      }
      await preview(page).getByText("How the export works").waitFor();
    },
  },
  {
    name: "Find a word in a document",
    budget: 2,
    start: (page: Page, origin: string) => states.reply(page, origin),
    async run(user: ReturnType<typeof person>, page: Page) {
      await user.press("Meta+f");
      await page.waitForTimeout(100);
      if (
        !(await page.evaluate(() => document.activeElement!.matches("input")))
      )
        throw Error("The Find key does nothing in Preview");
      await user.type("Retries");
      await page.getByText(/1 of 1|1\/1/).waitFor();
    },
  },
];
