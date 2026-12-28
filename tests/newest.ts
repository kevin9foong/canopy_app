import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// A person who scrolled up sees a way back to the newest output, and learns
// there when more output came.
export async function newest(
  page: Page,
  origin: string,
  capture: (name: string) => Promise<unknown> = async () => {},
) {
  const rows = page.locator('[data-pane="1"] .xterm-rows');
  const back = page.locator('[data-pane="1"] .to-newest');
  const output = (text: string) =>
    page.evaluate((text) => window.canopyDesk.output(1, text), text);
  const focused = () =>
    page
      .locator('[data-pane="1"][data-focused=true] textarea:focus')
      .waitFor({ state: "attached" });
  const quiet = back.and(
    page.getByRole("button", { name: "Scroll to bottom", exact: true }),
  );
  const news = back.and(
    page.getByRole("button", { name: "New output. Scroll to bottom" }),
  );

  await page.goto(origin + "/index.html?platform=mac#tabs");
  await page.reload();
  await focused();
  await output(
    "\r\n" +
      Array.from({ length: 120 }, (_, i) => `line ${i}\r\n`).join("") +
      "working 1\r\nprompt> ",
  );
  await rows.getByText("prompt>").waitFor();
  // At the newest output there is nothing to go back to.
  assert.equal(await back.count(), 0);
  await page.keyboard.press("Meta+Home");
  await rows.getByText("line 1", { exact: true }).waitFor();
  await quiet.waitFor();
  assert.equal(await quiet.getAttribute("title"), "Scroll to bottom (⌘End)");
  await capture("newest-quiet");

  // An agent draws its last rows again while it works. That is not news.
  await output("\x1b[1A\rworking 2\r\nprompt> ");
  await page.waitForTimeout(300);
  await quiet.waitFor();
  // The view stays where the person reads.
  await output("an answer\r\nprompt> ");
  await news.waitFor();
  await rows.getByText("line 1", { exact: true }).waitFor();
  await capture("newest-new");
  await news.click();
  await rows.getByText("an answer").waitFor();
  await back.waitFor({ state: "detached" });
  await focused();

  // The next time it starts again with no news. The wheel does the same as
  // the keys, and typing goes back too.
  const { x, y } = (await rows.boundingBox())!;
  await page.mouse.move(x + 100, y + 100);
  await page.mouse.wheel(0, -600);
  await quiet.waitFor();
  await page.keyboard.press("Meta+f");
  await back.waitFor({ state: "detached" });
  await page.keyboard.press("Escape");
  await quiet.waitFor();
  await page.keyboard.type("x");
  await back.waitFor({ state: "detached" });

  // A program that fills the screen has no output above it.
  await page.keyboard.press("Meta+Home");
  await quiet.waitFor();
  await output("\x1b[?1049h\x1b[Hfull screen");
  await back.waitFor({ state: "detached" });
  console.log("Browser passed the way back to the newest output");
}
