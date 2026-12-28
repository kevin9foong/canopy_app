import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// A paste of several lines runs them at once in a program that does not know
// bracketed paste. Canopy asks first there, and nowhere else.
export async function paste(
  page: Page,
  origin: string,
  capture: (name: string) => Promise<unknown> = async () => {},
) {
  const focused = (id: number) =>
    page
      .locator(`[data-pane="${id}"][data-focused=true] textarea:focus`)
      .waitFor({ state: "attached" });
  const typed = () => page.evaluate(() => window.canopyDesk.typed(1));
  const settled = (text: string) =>
    page.waitForFunction(
      (text: string) => window.canopyDesk.typed(1) === text,
      text,
    );
  const question = page.getByRole("dialog", { name: /^Paste \d+ lines\?$/ });
  const start = async (query: string) => {
    await page.goto(origin + "/index.html" + query + "#tabs");
    await page.reload();
    await focused(1);
  };
  // As ⌘V does.
  const give = (text: string) =>
    page.evaluate((text) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", text);
      document.activeElement!.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData,
          bubbles: true,
          cancelable: true,
        }),
      );
    }, text);
  const lines = "rm -rf build\nnpm run deploy\n";
  const noText = page
    .locator("footer")
    .getByText(
      "The clipboard has no text. To send a picture, drag its file onto the pane.",
      { exact: true },
    );

  await start("?platform=mac");
  await give(lines);
  await question.waitFor();
  assert.equal(
    await question.getByRole("heading").textContent(),
    "Paste 2 lines?",
  );
  assert.equal(
    await question.getByLabel("Text to paste").textContent(),
    lines.trimEnd(),
  );
  await capture("paste-question");
  // A key of the window does nothing behind the question.
  await page.keyboard.press("Meta+t");
  await page.keyboard.press("Escape");
  await question.waitFor({ state: "detached" });
  await focused(1);
  assert.equal(await typed(), "");
  assert.deepEqual(
    await page.evaluate(() => window.canopyDesk.state().groups),
    [1],
  );
  await give(lines);
  await question.waitFor();
  await page.keyboard.press("Enter");
  await settled("rm -rf build\rnpm run deploy\r");
  await focused(1);

  // One line is what a person types, also with its end.
  await start("?platform=mac");
  await give("npm test\n");
  await settled("npm test\r");
  assert.equal(await question.count(), 0);

  // A shell or an agent that knows bracketed paste takes the lines as text.
  await page.evaluate(() => window.canopyDesk.output(1, "\x1b[?2004hready"));
  await page.locator(".xterm-rows").getByText("ready").waitFor();
  await give("one\ntwo");
  await settled("npm test\r\x1b[200~one\rtwo\x1b[201~");
  assert.equal(await question.count(), 0);
  // An empty paste tells an agent to read a picture from the clipboard.
  await give("");
  await settled("npm test\r\x1b[200~one\rtwo\x1b[201~\x1b[200~\x1b[201~");
  assert.equal(await noText.count(), 0);
  // Another program gets nothing from a picture, and the footer says so.
  await start("?platform=mac");
  await give("");
  await noText.waitFor();
  assert.equal(await typed(), "");

  // The key of Windows reads the clipboard itself. What a person types while
  // it does stays behind the paste.
  await start("");
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        readText: () => new Promise((done) => (window.finishPaste = done)),
      },
    }),
  );
  await page.keyboard.press("Control+Shift+v");
  await page.keyboard.press("x");
  await page.evaluate(() => window.finishPaste("dir\r\ncls"));
  await question.getByRole("button", { name: "Cancel" }).click();
  await settled("x");
  await page.keyboard.press("Control+Shift+v");
  await page.keyboard.press("y");
  await page.evaluate(() => window.finishPaste("dir\r\ncls"));
  await question.getByRole("button", { name: "Paste", exact: true }).click();
  await settled("xdir\rclsy");
  await page.keyboard.press("Control+Shift+v");
  await page.evaluate(() => window.finishPaste(""));
  await noText.waitFor();
  assert.equal(await typed(), "xdir\rclsy");
  console.log("Browser passed the question before a paste of several lines");
}
