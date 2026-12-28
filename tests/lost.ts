import { deskDriver } from "./desk-driver.ts";
import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// A terminal that loses its connection says so in its pane, also without the
// keyboard, and Reconnect draws the running program again.
export async function lost(page: Page, origin: string) {
  const press = (keys: string) => page.keyboard.press(keys);
  const desk = deskDriver(page);
  const pane = (id: number) => page.locator(`[data-pane="${id}"]`);
  const focused = (id: number) =>
    page
      .locator(`[data-pane="${id}"][data-focused=true] textarea:focus`)
      .waitFor({ state: "attached" });
  const typed = (id: number, text: string) =>
    page.waitForFunction(([id, text]) => window.canopyDesk.typed(id) === text, [
      id,
      text,
    ] as const);
  // The next read of pane 1 waits, and then the runtime refuses it.
  const refuse = async (act: () => Promise<unknown>) => {
    await desk("holdStep", "read 1");
    await act();
    await page.waitForFunction(() => window.canopyDesk.waits("read 1"));
    await desk("letGo", "read 1", true);
  };
  const says = (id: number, text: string) =>
    pane(id).getByRole("alert").getByText(text, { exact: true }).waitFor();
  const lost =
    "Connection lost. The terminal can still be running, but what you type does not reach it.";
  const reconnect = (id: number) =>
    pane(id).getByRole("button", { name: "Reconnect", exact: true });
  const row = (id: number, text: string) =>
    pane(id).locator(".xterm-rows").filter({ hasText: text });

  await page.goto(origin + "/index.html?platform=mac&titlebar#tabs");
  await page.reload();
  await focused(1);
  await press("Meta+d");
  await focused(2);

  // The pane beside the keyboard loses its connection. It keeps its rows, and
  // says what happened and what to do. The other pane works as before.
  await desk("output", 1, "\r\nI changed 4 files.\r\n");
  await row(1, "I changed 4 files.").waitFor();
  await refuse(() => desk("output", 1, "Now I run the tests.\r\n"));
  await says(1, lost);
  await row(1, "I changed 4 files.").waitFor();
  assert.equal(await reconnect(2).count(), 0);
  await page.keyboard.type("a");
  await typed(2, "a");

  // While the session does not answer, the rows stay. The button says that it
  // tries, and then the pane says that it failed.
  const trying = pane(1).getByRole("button", { name: "Reconnecting…" });
  await desk("holdStep", "read 1");
  await reconnect(1).click();
  await trying.waitFor();
  await page.waitForFunction(() => window.canopyDesk.waits("read 1"));
  await desk("letGo", "read 1", true);
  await says(1, "Could not reconnect. Try again, or close this pane.");
  await row(1, "I changed 4 files.").waitFor();
  // A second refusal has the same words, and the button shows that it tried.
  // The button keeps the keyboard.
  await desk("holdStep", "read 1");
  await reconnect(1).focus();
  await press("Enter");
  await desk("letGo", "read 1", true);
  await trying.waitFor();
  await reconnect(1).and(page.locator(":focus")).waitFor();

  // Then it draws the program as it is now, and the keys go there.
  await reconnect(1).click();
  await row(1, "Now I run the tests.").waitFor();
  assert.equal(await reconnect(1).count(), 0);
  await focused(1);
  await page.keyboard.type("b");
  await typed(1, "b");

  // From the keyboard: Tab goes to the button, and Enter reconnects. The pane
  // says what happened, and the footer does not say it again.
  await refuse(() => desk("output", 1, "All tests pass.\r\n"));
  await says(1, lost);
  const state = page.locator('footer [data-state="Connection lost"]');
  assert.equal(
    await state.evaluate((node) => (node as HTMLElement).offsetWidth),
    1,
  );
  await page.keyboard.type("not sent");
  // In WebKit, the app lets Tab reach buttons. A test needs Option+Tab there.
  const webkit = page.context().browser()!.browserType().name() === "webkit";
  await press(webkit ? "Alt+Tab" : "Tab");
  await reconnect(1).and(page.locator(":focus")).waitFor();
  await press("Enter");
  await row(1, "All tests pass.").waitFor();
  await focused(1);
  await page.keyboard.type("c");
  await typed(1, "bc");

  // A session that ends leaves its answer in the pane, also when the last of
  // it came while the tab was not in view. The message covers no text.
  await page.goto(origin + "/index.html#tabs");
  await page.reload();
  await focused(1);
  await press("Control+Shift+d");
  await focused(2);
  const lines = Array.from({ length: 60 }, (_, i) => "line " + i + "\r\n");
  await desk("output", 2, "\r\n" + lines.join(""));
  await row(2, "line 59").waitFor();
  await press("Control+Shift+t");
  await focused(3);
  await desk("output", 2, "All 214 tests pass.");
  await desk("end", 2);
  await press("Control+PageUp");
  const over = pane(2).locator(".terminal-stopped");
  await over.getByText("Session ended.", { exact: true }).waitFor();
  const last = pane(2)
    .locator(".xterm-rows > div")
    .filter({ hasText: "All 214 tests pass." });
  await last.waitFor();
  // The empty rows that lift the text can come a moment after the message.
  await page.waitForFunction(() => {
    const pane = document.querySelector('[data-pane="2"]');
    const text = [...pane!.querySelectorAll(".xterm-rows > div")].find((row) =>
      row.textContent.includes("All 214 tests pass."),
    );
    const message = pane!.querySelector(".terminal-stopped");
    return (
      text?.getBoundingClientRect().bottom! <=
      message!.getBoundingClientRect().top
    );
  });
  // Its text can still be searched.
  await focused(2);
  await press("Control+Shift+f");
  await page.keyboard.type("214");
  await pane(2).getByText("1 of 1", { exact: true }).waitFor();
  await press("Escape");
  // It closes with no question: nothing runs in it.
  await press(webkit ? "Alt+Tab" : "Tab");
  const close = pane(2).getByRole("button", { name: "Close pane" });
  await close.and(page.locator(":focus")).waitFor();
  assert.equal(await close.getAttribute("title"), "Close pane (Ctrl+Shift+W)");
  await press("Enter");
  await pane(2).waitFor({ state: "detached" });
  await focused(1);
  assert.equal(await page.getByRole("dialog").count(), 0);
  console.log("Browser passed a lost connection and a session that ended");
}
