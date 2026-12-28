import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// On macOS the page draws under an overlay title bar. The top strip holds
// the tabs or the title, and its empty part moves and zooms the window.
export async function titlebar(page: Page, origin: string) {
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
  assert.ok(tab!.x >= 80, `tab starts at ${tab!.x}, under the window buttons`);
  const bar = await page.locator(".tab-strip").boundingBox();
  assert.equal(bar!.height, 38);
  const empty = { x: bar!.x + bar!.width - 60, y: bar!.y + bar!.height / 2 };

  // A press on a tab or the new-tab button stays in the page.
  await page.mouse.click(tab!.x + 20, tab!.y + tab!.height / 2);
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
  await page.mouse.click(empty.x, bar!.y + bar!.height + 40);
  assert.equal((await moves()).length, 3);

  // With the sidebar open the strip shows the active terminal's name.
  await page.keyboard.press("Meta+b");
  await page.getByRole("navigation").waitFor();
  assert.equal(await strip.count(), 0);
  assert.equal(await title.textContent(), "Terminal 2");
  await page.evaluate(() => window.canopyDesk.title(2, "vim notes.md"));
  await title.filter({ hasText: "vim notes.md" }).waitFor();
  const head = (await title.boundingBox())!;
  // A title that is too long ends before the room at the edge of the window,
  // and its tooltip has the whole of it.
  const last = {
    x: head!.x + head!.width - 80,
    y: head!.y + 4,
    width: 80,
    height: head!.height - 8,
  };
  const clear = await page.screenshot({ clip: last });
  const long = "Find why the import of invoices stops ".repeat(6).trim();
  await page.evaluate((name) => window.canopyDesk.title(2, name), long);
  await title.filter({ hasText: long }).waitFor();
  assert.ok(clear.equals(await page.screenshot({ clip: last })));
  assert.equal(await title.getAttribute("title"), long);
  await page.mouse.dblclick(head!.x + head!.width - 60, head!.y + 19);
  assert.deepEqual((await moves()).slice(3), ["drag", "zoom"]);
  await page.keyboard.press("Meta+b");
  await strip.waitFor();
  await page.evaluate(() => localStorage.removeItem("canopy.navigation.v1"));

  // Tabs that fill the strip leave the New tab button in view, with room
  // after it that moves the window.
  const width = page.viewportSize()!.width;
  for (let n = (await groups()) + 1; n <= 8; n++) {
    await page.keyboard.press("Meta+t");
    await page.waitForFunction(
      (n: number) => window.canopyDesk.state().groups.length === n,
      n,
    );
  }
  const plus = await page
    .getByRole("button", { name: "New tab" })
    .boundingBox();
  assert.ok(
    plus!.x + plus!.width <= width - 48,
    `the New tab button ends at ${plus!.x + plus!.width} of ${width}`,
  );
  const dragged = (await moves()).length;
  await page.mouse.click(width - 24, 19);
  assert.deepEqual((await moves()).slice(dragged), ["drag"]);

  // A window with no tabs keeps the band that holds the window buttons.
  await page.evaluate(() => {
    for (const { id } of window.canopyDesk.state().sessions)
      window.canopyDesk.end(id);
  });
  const none = page.locator(".empty-window");
  await none.waitFor();
  assert.deepEqual(
    await none.evaluate((node) => {
      const band = getComputedStyle(node, "::before");
      return [band.content, band.height];
    }),
    ['""', "38px"],
  );

  // The footer's buttons have one look: no border, and one width for the
  // icons, so their centres are as far apart as each other. Projects and
  // Tasks say what they are for.
  await page.goto(origin + "/index.html?platform=mac&titlebar#overnight");
  await page.reload();
  const board = page.getByRole("button", { name: "Tasks", exact: true });
  await board.waitFor();
  const buttons = await page
    .locator(".workspace footer button:not(.quit, .usage):visible")
    .evaluateAll((nodes) =>
      nodes.map((node) => ({
        name: node.ariaLabel ?? node.textContent,
        border: getComputedStyle(node).borderTopWidth,
        width: node.getBoundingClientRect().width,
        icon: !node.textContent.trim(),
      })),
    );
  for (const button of buttons)
    assert.equal(button.border, "0px", `${button.name} has a border`);
  const icons = buttons.filter((button) => button.icon);
  assert.equal(icons.length, 3, JSON.stringify(buttons));
  assert.deepEqual(
    buttons.filter((button) => !button.icon).map((button) => button.name),
    ["Projects", "Tasks"],
  );
  assert.equal(new Set(icons.map((button) => button.width)).size, 1);
  // The button says what a press does, and looks pressed while its list is
  // open.
  const projects = page.getByRole("button", { name: "Projects", exact: true });
  const look = () =>
    projects.evaluate((node) => [
      (node as HTMLElement).title,
      getComputedStyle(node).backgroundColor,
    ]);
  const [show, plain] = await look();
  assert.equal(show, "Show projects (⌘B)");
  await page.keyboard.press("Meta+b");
  await page.getByRole("navigation", { name: "Terminals" }).waitFor();
  const [hide, pressed] = await look();
  assert.equal(hide, "Hide projects (⌘B)");
  assert.notEqual(pressed, plain);
  await page.keyboard.press("Meta+b");

  // The toolbar of the tasks page fills the top of the window, and its buttons clear
  // the window buttons.
  await board.click();
  const tools = page.locator(".board-tools");
  await tools.waitFor();
  assert.equal((await tools.boundingBox())!.y, 0);
  const back = await tools.getByRole("button").first().boundingBox();
  assert.ok(back!.y >= 38, `the toolbar's first button is at ${back!.y}`);

  // Without the overlay nothing is reserved and one terminal has no strip.
  await page.goto(origin + "/index.html?platform=mac#tabs");
  await page.reload();
  await ready();
  assert.equal(await strip.count(), 0);
  assert.equal(await title.count(), 0);
  const pane = await page.locator('[data-pane="1"]').boundingBox();
  assert.equal(pane!.y, 0);
  await page.mouse.click(pane!.x + pane!.width - 60, 19);
  assert.deepEqual(await moves(), []);
  console.log("Browser passed the overlay title bar strip, drag and zoom");
}
