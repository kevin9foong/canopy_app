import assert from "node:assert/strict";

// An item of the menu bar of macOS does what its key does in the page.
export async function menuBar(page, origin) {
  const choose = (item) =>
    page.evaluate((item) => window.canopyDesk.menu(item), item);
  const tabs = async () =>
    (await page.evaluate(() => window.canopyDesk.state())).groups.length;
  const focused = (id) =>
    page
      .locator(`[data-pane="${id}"][data-focused=true] textarea:focus`)
      .waitFor({ state: "attached" });
  const dialog = (name) => page.getByRole("dialog", { name, exact: true });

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
  await page.evaluate(() => window.agents.menu("board.open"));
  await dialog("Tasks").waitFor();
  console.log("Browser passed the items of the macOS menu bar");
}
