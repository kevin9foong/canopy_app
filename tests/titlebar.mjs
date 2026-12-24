import assert from "node:assert/strict";

// On macOS the page draws under an overlay title bar. The top strip holds
// the tabs or the title, and its empty part moves and zooms the window.
export async function titlebar(page, origin) {
  const strip = page.getByRole("tablist", { name: "Terminal tabs" });
  const title = page.locator(".window-title");
  const moves = () => page.evaluate(() => window.canopyDesk.moves());
  const groups = async () =>
    (await page.evaluate(() => window.canopyDesk.state())).groups.length;
  const ready = () =>
    page
      .locator('[data-pane="1"][data-focused=true] textarea:focus')
      .waitFor({ state: "attached" });

  await page.goto(origin + "/index.html?platform=mac&titlebar#tabs");
  await page.reload();
  await page.evaluate(() => localStorage.removeItem("canopy.navigation.v1"));
  await page.reload();
  await ready();

  // The strip is there with one terminal, clear of the window buttons.
  await page.evaluate(() => window.canopyDesk.title(1, "me@host:~/code/app"));
  await strip.getByRole("tab", { name: "app", exact: true }).waitFor();
  assert.equal(await strip.getByRole("tab").count(), 1);
  const tab = await strip.getByRole("tab").boundingBox();
  assert.ok(tab.x >= 80, `tab starts at ${tab.x}, under the window buttons`);
  const bar = await page.locator(".tab-strip").boundingBox();
  assert.equal(bar.height, 38);
  const empty = { x: bar.x + bar.width - 60, y: bar.y + bar.height / 2 };

  // A press on a tab or the new-tab button stays in the page.
  await page.mouse.click(tab.x + 20, tab.y + tab.height / 2);
  await page.getByRole("button", { name: "New tab" }).click();
  await page.waitForFunction(
    () => window.canopyDesk.state().groups.length === 2,
  );
  assert.deepEqual(await moves(), []);

  // The empty part drags on a press and zooms on a double-click. The
  // double-click does not open a tab, unlike a strip below a native bar.
  await page.mouse.click(empty.x, empty.y);
  assert.deepEqual(await moves(), ["drag"]);
  await page.mouse.dblclick(empty.x, empty.y);
  assert.deepEqual(await moves(), ["drag", "drag", "zoom"]);
  assert.equal(await groups(), 2);
  await page.mouse.click(empty.x, bar.y + bar.height + 40);
  assert.equal((await moves()).length, 3);

  // With the sidebar open the strip shows the active terminal's name.
  await page.keyboard.press("Meta+b");
  await page.getByRole("navigation").waitFor();
  assert.equal(await strip.count(), 0);
  assert.equal(await title.textContent(), "Terminal 2");
  await page.evaluate(() => window.canopyDesk.title(2, "vim notes.md"));
  await title.filter({ hasText: "vim notes.md" }).waitFor();
  const head = await title.boundingBox();
  await page.mouse.dblclick(head.x + head.width - 60, head.y + 19);
  assert.deepEqual((await moves()).slice(3), ["drag", "zoom"]);
  await page.keyboard.press("Meta+b");
  await strip.waitFor();
  await page.evaluate(() => localStorage.removeItem("canopy.navigation.v1"));

  // Without the overlay nothing is reserved and one terminal has no strip.
  await page.goto(origin + "/index.html?platform=mac#tabs");
  await page.reload();
  await ready();
  assert.equal(await strip.count(), 0);
  assert.equal(await title.count(), 0);
  const pane = await page.locator('[data-pane="1"]').boundingBox();
  assert.equal(pane.y, 0);
  await page.mouse.click(pane.x + pane.width - 60, 19);
  assert.deepEqual(await moves(), []);
  console.log("Browser passed the overlay title bar strip, drag and zoom");
}
