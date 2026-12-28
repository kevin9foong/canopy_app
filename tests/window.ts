import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// Command+N opens a window with a shell of its own. The window it came
// from keeps its tabs and its keyboard focus.
export async function newWindow(page: Page, origin: string) {
  const press = (keys: string) => page.keyboard.press(keys);
  const strip = page.getByRole("tablist", { name: "Terminal tabs" });
  const names = () => strip.locator(".tab-label").allTextContents();
  const focused = (id: number) =>
    page
      .locator(`[data-pane="${id}"][data-focused=true] textarea:focus`)
      .waitFor({ state: "attached" });
  const away = () => page.evaluate(() => window.canopyDesk.away());

  await page.goto(origin + "/index.html?platform=mac#tabs");
  await page.reload();
  await focused(1);
  await press("Meta+t");
  await focused(2);
  await press("Meta+t");
  await focused(3);
  await press("Meta+2");
  await focused(2);

  // The most tabs the strip showed at any moment from here on.
  await page.evaluate(() => {
    window.mostTabs = 0;
    new MutationObserver(() => {
      window.mostTabs = Math.max(
        window.mostTabs,
        document.querySelectorAll('[role="tab"]').length,
      );
    }).observe(document.body, { subtree: true, childList: true });
  });

  await press("Meta+n");
  await page.waitForFunction(() => window.canopyDesk.away().length === 1);
  assert.deepEqual(await away(), [4]);
  // The fixture, like the desktop, falls back to another tab when the
  // pane with the keyboard leaves. The window returns to where it was.
  await focused(2);
  assert.deepEqual(await names(), ["Terminal 1", "Terminal 2", "Terminal 3"]);
  assert.equal(
    await strip.getByRole("tab", { selected: true }).innerText(),
    "Terminal 2",
  );
  // The shell of the new window was never a tab here.
  assert.ok((await page.evaluate(() => window.mostTabs)) <= 3);

  // The dialog lists the key.
  await press("Meta+Slash");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  assert.match(await help.innerText(), /New window\s*⌘N/);
  await press("Escape");
  await focused(2);

  // A window that cannot open leaves its shell here as a tab, and says so.
  await page.evaluate(() => window.canopyDesk.failMoves(true));
  await press("Meta+n");
  await page
    .getByRole("alert")
    .filter({ hasText: "Could not open a new window" })
    .waitFor();
  await focused(5);
  assert.deepEqual(await names(), [
    "Terminal 1",
    "Terminal 2",
    "Terminal 3",
    "Terminal 5",
  ]);
  assert.deepEqual(await away(), [4]);

  // Other platforms keep Ctrl+Shift+N for a draft task.
  await page.goto(origin + "/index.html#tabs");
  await page.reload();
  await focused(1);
  await press("Meta+n");
  await press("Control+Shift+T");
  await focused(2);
  assert.deepEqual(await away(), []);
  console.log("Browser passed a new window from the keyboard");
}
