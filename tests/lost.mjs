import assert from "node:assert/strict";

// A terminal that loses its connection says so in its pane, also without the
// keyboard, and Reconnect draws the running program again.
export async function lost(page, origin) {
  const press = (keys) => page.keyboard.press(keys);
  const desk = (name, ...args) =>
    page.evaluate(
      ([name, args]) => window.canopyDesk[name](...args),
      [name, args],
    );
  const pane = (id) => page.locator(`[data-pane="${id}"]`);
  const focused = (id) =>
    page
      .locator(`[data-pane="${id}"][data-focused=true] textarea:focus`)
      .waitFor({ state: "attached" });
  const typed = (id, text) =>
    page.waitForFunction(
      ([id, text]) => window.canopyDesk.typed(id) === text,
      [id, text],
    );
  // The next read of pane 1 waits, and then the runtime refuses it.
  const refuse = async (act) => {
    await desk("holdStep", "read 1");
    await act();
    await page.waitForFunction(() => window.canopyDesk.waits("read 1"));
    await desk("letGo", "read 1", true);
  };
  const says = (id, text) =>
    pane(id).getByRole("alert").getByText(text, { exact: true }).waitFor();
  const lost = "Connection lost. The program can still be running.";
  const reconnect = (id) =>
    pane(id).getByRole("button", { name: "Reconnect", exact: true });
  const row = (id, text) =>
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

  // While the session does not answer, the rows stay and the pane says so.
  await desk("holdStep", "read 1");
  await reconnect(1).click();
  await page.waitForFunction(() => window.canopyDesk.waits("read 1"));
  await desk("letGo", "read 1", true);
  await says(1, "Could not reconnect. Try again, or close this pane.");
  await row(1, "I changed 4 files.").waitFor();

  // Then it draws the program as it is now, and the keys go there.
  await reconnect(1).click();
  await row(1, "Now I run the tests.").waitFor();
  assert.equal(await reconnect(1).count(), 0);
  await focused(1);
  await page.keyboard.type("b");
  await typed(1, "b");

  // From the keyboard: Tab goes to the button, and Enter reconnects.
  await refuse(() => desk("output", 1, "All tests pass.\r\n"));
  await says(1, lost);
  await page.keyboard.type("not sent");
  // In WebKit, the app lets Tab reach buttons. A test needs Option+Tab there.
  const webkit = page.context().browser().browserType().name() === "webkit";
  await press(webkit ? "Alt+Tab" : "Tab");
  await reconnect(1).and(page.locator(":focus")).waitFor();
  await press("Enter");
  await row(1, "All tests pass.").waitFor();
  await focused(1);
  await page.keyboard.type("c");
  await typed(1, "bc");

  // A pane whose session ended says how to close it.
  await page.goto(origin + "/index.html#tabs");
  await page.reload();
  await focused(1);
  await press("Control+Shift+d");
  await focused(2);
  await desk("end", 2);
  await page.waitForFunction(
    () =>
      getComputedStyle(
        document.querySelector('[data-pane="2"] main'),
        "::after",
      ).content === '"Session ended. Ctrl+Shift+W closes it."',
  );
  await press("Control+Shift+w");
  await page.getByRole("button", { name: "End session" }).click();
  await pane(2).waitFor({ state: "detached" });
}
