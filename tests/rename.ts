import type { Locator, Page } from "playwright-core";
type Split = { axis: string; ratio: number; first: number; second: number };
import assert from "node:assert/strict";

// A person can give a tab a name. The name comes before the title of the
// program, stays with the tab, and goes away with an empty name.
export async function rename(page: Page, origin: string) {
  const key = "canopy.navigation.v1";
  const press = (keys: string) => page.keyboard.press(keys);
  const strip = page.getByRole("tablist", { name: "Terminal tabs" });
  const tab = (name: string) => strip.getByRole("tab", { name, exact: true });
  const names = () => strip.locator(".tab-label").allTextContents();
  const focused = (id: number) =>
    page
      .locator(`[data-pane="${id}"][data-focused=true] textarea:focus`)
      .waitFor({ state: "attached" });
  const desk = () => page.evaluate(() => window.canopyDesk.state());
  const dialog = page.getByRole("dialog", { name: "Rename tab" });
  const field = dialog.getByLabel("Tab name");
  const item = (menu: string) =>
    page
      .getByRole("menu", { name: menu })
      .getByRole("menuitem", { name: "Rename tab…" });

  await page.goto(origin + "/index.html?platform=mac#tabs");
  await page.reload();
  await page.evaluate((key) => localStorage.removeItem(key), key);
  await page.reload();
  await focused(1);
  await press("Meta+t");
  await focused(2);
  await page.evaluate(() =>
    window.canopyDesk.title(2, "vim notes.md", "/home/me/notes"),
  );
  await tab("vim notes.md").waitFor();

  // The menu of a tab asks for the name. The field shows the title that the
  // tab has without a name.
  await tab("vim notes.md").click({ button: "right" });
  await item("Tab actions").click();
  await dialog.waitFor();
  // The heading says what the field is for, so no label repeats it.
  await dialog.getByRole("heading", { name: "Rename tab" }).waitFor();
  assert.equal(await dialog.getByText("Tab name", { exact: true }).count(), 0);
  assert.equal(await field.inputValue(), "");
  assert.equal(await field.getAttribute("placeholder"), "vim notes.md");
  assert.equal(await field.getAttribute("maxlength"), "60");
  // The keys go to the field, and not to the window behind it.
  await page.keyboard.type("  review  ");
  await press("Meta+t");
  assert.equal((await desk()).groups.length, 2);
  await press("Enter");
  await dialog.waitFor({ state: "detached" });
  await tab("review").waitFor();
  assert.deepEqual(await names(), ["Terminal 1", "review"]);
  // The title of the program moves to the tooltip.
  assert.equal(
    await tab("review").getAttribute("title"),
    "review\nvim notes.md",
  );
  await focused(2);

  // The name stays when the program reports another title.
  await page.evaluate(() => window.canopyDesk.title(2, "make test"));
  await page.waitForFunction(
    () =>
      (
        document.querySelector(
          '[role="tab"][aria-selected="true"]',
        ) as HTMLElement
      )?.title === "review\nmake test",
  );
  assert.deepEqual(await names(), ["Terminal 1", "review"]);

  // A pane that splits the tab is of the named tab: the tab keeps its name
  // when its first pane closes.
  await press("Meta+d");
  await page.waitForFunction(
    () => typeof window.canopyDesk.state().groups[1] === "object",
  );
  const added = ((await desk()).groups[1] as Split).second;
  await focused(added);
  await page.evaluate(() => window.canopyDesk.idle(2));
  await page.locator('[data-pane="2"] .xterm-screen').click();
  await focused(2);
  await press("Meta+w");
  await focused(added);
  assert.deepEqual((await desk()).groups, [1, added]);
  assert.deepEqual(await names(), ["Terminal 1", "review"]);

  // A double-click on the tab asks too, with the name ready to type over.
  // Escape leaves the name as it is.
  await tab("review").dblclick();
  await dialog.waitFor();
  assert.equal(await field.inputValue(), "review");
  assert.deepEqual(
    await field.evaluate((node) => [
      (node as HTMLInputElement).selectionStart,
      (node as HTMLInputElement).selectionEnd,
    ]),
    [0, 6],
  );
  await page.keyboard.type("other");
  await press("Escape");
  await dialog.waitFor({ state: "detached" });
  assert.deepEqual(await names(), ["Terminal 1", "review"]);
  await focused(added);

  // The pane menu of a window with every item opens above its button: a
  // second click on the button must not land on Close pane.
  const actions = page.getByRole("button", { name: "Pane actions" });
  await actions.click();
  const paneMenu = page.getByRole("menu", { name: "Pane actions" });
  await paneMenu.getByRole("menuitem", { name: "Close pane" }).waitFor();
  const [over, under] = [
    await paneMenu.boundingBox(),
    await actions.boundingBox(),
  ];
  assert(over!.y + over!.height <= under!.y, JSON.stringify([over, under]));
  await press("Escape");
  await paneMenu.waitFor({ state: "detached" });
  await focused(added);
  // The menu names the other tab as its tab does, not by a number.
  await strip.getByRole("tab").first().click();
  await focused(1);
  await actions.click();
  await paneMenu
    .getByRole("menuitem", { name: "Move to “review”", exact: true })
    .waitFor();
  await press("Escape");
  await paneMenu.waitFor({ state: "detached" });
  await tab("review").click();
  await focused(added);

  // The pane menu asks as well, which a window with one tab needs. An empty
  // name gives the tab back the title of its program.
  await page.evaluate((id) => window.canopyDesk.title(id, "htop"), added);
  await press("Control+Shift+p");
  await item("Pane actions").click();
  await dialog.waitFor();
  assert.equal(await field.inputValue(), "review");
  await field.fill("   ");
  await press("Enter");
  await dialog.waitFor({ state: "detached" });
  await tab("htop").waitFor();
  assert.deepEqual(await names(), ["Terminal 1", "htop"]);
  await focused(added);

  // A long name stays on one line of the menu, under the other items. Its
  // tooltip has the whole name.
  const long = "Find why the import of invoices stops after the third retry";
  await page.evaluate((name) => window.canopyDesk.title(1, name), long);
  await tab(long).waitFor();
  await actions.click();
  const move = paneMenu.getByRole("menuitem", { name: `Move to “${long}”` });
  assert.equal(await move.getAttribute("title"), long);
  const place = (item: Locator) =>
    item.evaluate((node: Element) => {
      const text = document.createRange();
      text.selectNodeContents(node);
      return {
        left: text.getBoundingClientRect().left,
        height: node.getBoundingClientRect().height,
      };
    });
  assert.deepEqual(
    await place(move),
    await place(paneMenu.getByRole("menuitem", { name: "Rename tab…" })),
  );
  await press("Escape");
  await paneMenu.waitFor({ state: "detached" });
  await focused(added);

  // A second press that turns into a short drag is no double-click.
  {
    const box = await strip.getByRole("tab").nth(1).boundingBox();
    const [x, y] = [box!.x + box!.width / 2, box!.y + box!.height / 2];
    await page.mouse.click(x, y);
    await page.mouse.move(x, y);
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.move(x + 5, y, { steps: 2 });
    await page.mouse.move(x + 10, y, { steps: 2 });
    await page.mouse.up({ clickCount: 2 });
    await page.evaluate(
      () => new Promise<void>((done) => requestAnimationFrame(() => done())),
    );
    assert.equal(await dialog.count(), 0);
  }

  // The first pane of a tab can go while the tab waits for its name: its
  // shell can exit. The name goes to the tab that is left.
  await press("Meta+d");
  await page.waitForFunction(
    () => typeof window.canopyDesk.state().groups[1] === "object",
  );
  const last = ((await desk()).groups[1] as Split).second;
  await focused(last);
  await strip.getByRole("tab").nth(1).dblclick();
  await dialog.waitFor();
  await page.evaluate((id) => window.canopyDesk.end(id), added);
  await page.waitForFunction(
    (id: number) => window.canopyDesk.state().groups[1] === id,
    last,
  );
  await field.fill("kept");
  await press("Enter");
  await dialog.waitFor({ state: "detached" });
  await tab("kept").waitFor();
  await focused(last);

  // A named tab that is closed and opened again shows its name.
  await page.evaluate((id) => window.canopyDesk.idle(id), last);
  await press("Meta+w");
  await focused(1);
  assert.equal(await tab("kept").count(), 0);
  await press("Meta+Shift+t");
  await tab("kept").waitFor();
  const back = (await desk()).active;
  await focused(back);
  await page.evaluate((id) => window.canopyDesk.idle(id), back);

  // The dialog of a tab that is gone does not come back with the next tab.
  await page.evaluate(() => window.canopyDesk.idle(1));
  await strip.getByRole("tab").first().click();
  await focused(1);
  await press("Meta+w");
  await focused(back);
  await press("Control+Shift+p");
  await item("Pane actions").click();
  await dialog.waitFor();
  await page.evaluate((id) => window.canopyDesk.end(id), back);
  const create = page
    .locator(".empty-window")
    .getByRole("button", { name: /^New tab/ });
  await create.waitFor();
  assert.equal(await dialog.count(), 0);
  await create.click();
  await focused((await desk()).active);
  assert.equal(await dialog.count(), 0);

  // The rows of the sidebar do what the tabs do: a right-click opens the
  // menu of the tab, a double-click asks for its name, and a middle click
  // closes it.
  await press("Meta+t");
  const second = (await desk()).active;
  await focused(second);
  await press("Meta+b");
  const sidebar = page.getByRole("navigation");
  await sidebar.waitFor();
  const sideRows = sidebar.locator("[data-tab]");
  assert.equal(await sideRows.count(), 2);
  await sideRows.first().click({ button: "right" });
  // The list runs down, so the menu names the tabs below this one.
  await page.getByRole("menuitem", { name: "Close tabs below" }).waitFor();
  await item("Tab actions").click();
  await dialog.waitFor();
  await field.fill("side");
  await press("Enter");
  await dialog.waitFor({ state: "detached" });
  await sideRows.first().getByText("side", { exact: true }).waitFor();
  await sideRows.first().dblclick();
  await dialog.waitFor();
  assert.equal(await field.inputValue(), "side");
  await press("Escape");
  await dialog.waitFor({ state: "detached" });
  await page.evaluate((id) => window.canopyDesk.idle(id), second);
  await sideRows.nth(1).click({ button: "middle" });
  await page.waitForFunction(
    () => window.canopyDesk.state().groups.length === 1,
  );
  assert.equal(await sideRows.count(), 1);
  await press("Meta+b");
  await sidebar.waitFor({ state: "detached" });
  await page.evaluate((key) => localStorage.removeItem(key), key);
  console.log(
    "Browser passed tab names from the tab menu, a double-click and the pane menu",
  );
}
