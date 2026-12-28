import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// An item of the menu bar of macOS does what its key does in the page.
export async function menuBar(page: Page, origin: string) {
  const choose = (item: string) =>
    page.evaluate((item) => window.canopyDesk.menu(item), item);
  const tabs = async () =>
    (await page.evaluate(() => window.canopyDesk.state())).groups.length;
  const focused = (id: number) =>
    page
      .locator(`[data-pane="${id}"][data-focused=true] textarea:focus`)
      .waitFor({ state: "attached" });
  const dialog = (name: string) =>
    page.getByRole("dialog", { name, exact: true });

  await page.goto(origin + "/index.html?platform=mac&projects#tabs");
  await page.reload();
  await focused(1);
  await choose("terminal.new");
  await focused(2);
  assert.equal(await tabs(), 2);
  for (const [item, name] of [
    ["settings.open", "Settings"],
    ["help.shortcuts", "Keyboard shortcuts"],
    ["project.new", "New project"],
  ]) {
    await choose(item);
    await dialog(name).waitFor();
    // The dialog has the window. No other item changes what is behind it.
    for (const other of ["terminal.new", "project.new", "settings.open"])
      await choose(other);
    assert.equal(await page.getByRole("dialog").count(), 1, item);
    await page.keyboard.press("Escape");
    await dialog(name).waitFor({ state: "detached" });
    await focused(2);
    assert.equal(await tabs(), 2, item);
  }

  // The way to find a tab gives the keyboard to the list of tabs.
  await choose("tabs.focus");
  await page.locator('[role="tab"][aria-selected="true"]:focus').waitFor();
  await page.keyboard.press("Escape");
  await focused(2);

  // The splits and the tabs have items, and each one runs once. A closed tab
  // comes back with its panes.
  const count = async () => {
    const { groups, sessions } = await page.evaluate(() =>
      window.canopyDesk.state(),
    );
    return [groups.length, sessions.length];
  };
  await choose("terminal.new");
  await focused(3);
  await choose("pane.split-right");
  await focused(4);
  await choose("pane.split-down");
  await focused(5);
  assert.deepEqual(await count(), [3, 5]);
  const close = async (...ids: number[]) => {
    await page.evaluate(
      (ids: number[]) =>
        ids.forEach((id: number) => window.canopyDesk.idle(id)),
      ids,
    );
    await choose("group.close");
    await focused(2);
    assert.deepEqual(await count(), [2, 2]);
  };
  await close(3, 4, 5);
  await choose("group.reopen");
  await focused(8);
  assert.deepEqual(await count(), [3, 5]);
  await close(6, 7, 8);

  // The prompts have items too. With no mark to go to, an item types nothing
  // into the program, as its key would.
  await choose("terminal.prompt-previous");
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => window.canopyDesk.typed(2)), "");
  const rows = page.locator('[data-pane="2"] .xterm-rows');
  const shows = (text: string) => rows.filter({ hasText: text }).waitFor();
  const prompt = "\x1b]133;A\x07CANOPY> ";
  await page.evaluate(
    (text: string) => window.canopyDesk.output(2, text),
    `\r\n${prompt}first build\r\n${"step\r\n".repeat(80)}${prompt}last build`,
  );
  await shows("last build");
  await choose("terminal.prompt-previous");
  await shows("first build");
  await choose("terminal.prompt-next");
  await shows("last build");

  // Preview has an item, so a person can find out that output opens as a
  // document.
  await choose("terminal.preview");
  // The name of the dialog has the source of the text too.
  const preview = page.getByRole("dialog", { name: "Preview" });
  await preview.getByText("step").first().waitFor();
  await page.keyboard.press("Escape");
  await preview.waitFor({ state: "detached" });
  await focused(2);

  // An item that is chosen with no window open brings the window back, and
  // runs once when its tab is there.
  await page.goto(origin + "/index.html?platform=mac&menu=settings.open#tabs");
  await dialog("Settings").waitFor();
  await page.keyboard.press("Escape");
  await dialog("Settings").waitFor({ state: "detached" });
  await focused(1);

  await page.goto(origin + "/index.html?platform=mac#overnight");
  await page.reload();
  await focused(1);
  await page.evaluate(() => window.agents.menu!("board.open"));
  await dialog("Tasks").waitFor();
  console.log("Browser passed the items of the macOS menu bar");
}
