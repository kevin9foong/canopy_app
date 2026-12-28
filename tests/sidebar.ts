import { deskDriver } from "./desk-driver.ts";
import type { Locator, Page } from "playwright-core";
import assert from "node:assert/strict";

// What a person does with terminals in the sidebar.
export async function sidebar(page: Page, origin: string) {
  const key = "canopy.navigation.v1";
  const press = (keys: string) => page.keyboard.press(keys);
  const nav = page.getByRole("navigation", { name: "Terminals" });
  const row = (id: number | string) => nav.locator(`[data-tab="${id}"]`);
  const cross = (label: string) =>
    nav.getByRole("button", { name: "Close " + label, exact: true });
  const focused = (id: number) =>
    page
      .locator(`[data-pane="${id}"][data-focused=true] textarea:focus`)
      .waitFor({ state: "attached" });
  const desk = deskDriver(page);
  const opacity = (locator: Locator) =>
    locator.evaluate((node) => Number(getComputedStyle(node).opacity));

  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 1120, height: 720 });
  await page.goto(origin + "/index.html?platform=mac&projects#tabs");
  await page.reload();
  await page.evaluate((key) => localStorage.removeItem(key), key);
  await page.reload();
  await focused(1);
  await desk("addProject", "Atlas", ["/code/atlas-web"]);
  await press("Meta+b");
  // Only the plus of a folder opens a tab. A press on its name does nothing.
  await nav.getByText("atlas-web", { exact: true }).click();
  await nav.getByRole("button", { name: "New tab in atlas-web" }).click();
  await focused(2);
  assert.equal((await desk("state")).groups.length, 2);
  // A new tab is in the project of the tab that it comes from.
  await press("Meta+t");
  await focused(3);
  await nav.locator('.project-folder [data-tab="3"]').waitFor();
  assert.equal(await nav.locator('[data-project=""] [data-tab]').count(), 1);

  // The cross shows on the tab in view and on the row under the pointer.
  // The name does not move when it does.
  await page.mouse.move(700, 400);
  const tall = (await row(2).boundingBox())!.height;
  await desk("title", 2, "a program with a name that takes two lines");
  await nav.getByText("a program with a name").waitFor();
  const label = "a program with a name that takes two lines";
  const strip = page.getByRole("tablist", { name: "Terminal tabs" });
  assert.equal(await opacity(cross("Terminal 1")), 0);
  assert.equal(await opacity(cross(label)), 0);
  assert.ok((await opacity(cross("Terminal 3"))) > 0);
  const before = await row(2).boundingBox();
  // A long name has the whole row until the cross takes its end.
  const words = () => nav.getByText("a program with a name").boundingBox();
  const wide = await words();
  assert.ok(
    before!.x + before!.width - wide!.x - wide!.width <= 8,
    "the name goes to the end of its row",
  );
  await row(2).hover();
  const beside = await words();
  assert.equal(beside!.x, wide!.x);
  assert.ok(
    beside!.x + beside!.width <= (await cross(label).boundingBox())!.x,
    "the name ends before the cross",
  );
  assert.ok((await opacity(cross(label))) > 0);
  assert.equal(await opacity(cross("Terminal 1")), 0);
  assert.deepEqual(await row(2).boundingBox(), before);
  assert.ok(await nav.evaluate((n) => n.scrollWidth <= n.clientWidth));

  // A long title keeps the row at the height that it had, and so does a sign.
  // The tooltip has the whole name.
  assert.equal(before!.height, tall);
  await desk("bell", 2);
  await desk("done", 1);
  await desk("working", 3);
  await row(2).locator(".tab-bell").waitFor();
  await row(1).locator(".tab-done").waitFor();
  // An agent that works says so in the tab in view too.
  await row(3).locator(".tab-working").waitFor();
  assert.deepEqual(await row(2).boundingBox(), before);
  assert.equal(
    await row(2).getAttribute("title"),
    label + "\nNeeds attention\n/code/atlas-web",
  );

  // A tab has the same name, signs, words and hint in the strip.
  const facts = (tabs: Locator) =>
    tabs.evaluateAll((nodes) =>
      nodes.map((node: Element) => ({
        name: node.ariaLabel ?? node.querySelector(".tab-label")!.textContent,
        about: node.getAttribute("aria-description"),
        hint: (node as HTMLElement).title,
        bell: node.querySelectorAll(".tab-bell").length,
        dot: node.querySelectorAll(".tab-done").length,
        working: node.querySelectorAll(".tab-working").length,
      })),
    );
  const listed = await facts(nav.locator("[data-tab]"));
  await press("Meta+b");
  assert.deepEqual(await facts(strip.getByRole("tab")), listed);
  assert.equal(listed[1].about, "Needs attention, /code/atlas-web");
  assert.equal(listed[2].about, "Working, /code/atlas-web");
  await press("Meta+b");
  await row(1).click();
  await row(2).click();
  await row(3).click();
  await focused(3);

  // It closes its own tab, and the tab in view keeps the keyboard. A shell
  // that runs a program asks first.
  await cross(label).click();
  const question = page.getByRole("dialog", { name: `Close “${label}”?` });
  await question.waitFor();
  await press("Escape");
  await question.waitFor({ state: "detached" });
  await focused(3);
  await desk("idle", 2);
  await cross(label).click();
  await row(2).waitFor({ state: "detached" });
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.equal(await row(3).getAttribute("aria-current"), "true");
  await focused(3);

  // With no tab left, the projects are still there to start from, also for a
  // person who uses the tab strip.
  await press("Meta+b");
  await nav.waitFor({ state: "detached" });
  const choice = await page.evaluate((key) => localStorage.getItem(key), key);
  for (const id of [1, 3]) await desk("end", id);
  await page.getByText("No tabs in this window").waitFor();
  const create = page.getByRole("button", { name: "New tab ⌘T" });
  assert.ok(await create.evaluate((n) => n === document.activeElement));
  await nav.getByRole("heading", { name: "Atlas" }).waitFor();
  assert.equal(
    await nav.getByRole("heading", { name: "No project" }).count(),
    0,
  );
  const [side, line] = [
    await nav.boundingBox(),
    await page.getByText("No tabs in this window").boundingBox(),
  ];
  const middle = (side!.x + side!.width + 1120) / 2;
  assert.ok(Math.abs(line!.x + line!.width / 2 - middle) < 1);
  // In a narrow window the two buttons go under each other, with a gap. The
  // fonts of Windows are narrow enough for one line at the smallest width.
  await page.setViewportSize({ width: 450, height: 320 });
  await page.waitForFunction(() => {
    const [upper, lower] = Array.from(
      document.querySelectorAll(".empty-window button"),
      (button) => button.getBoundingClientRect(),
    );
    if (!lower) return false;
    return lower.top === upper.top
      ? lower.left > upper.right
      : lower.top - upper.bottom >= 8;
  });
  await page.setViewportSize({ width: 1120, height: 720 });

  // The key for the sidebar works, and leaves the choice for tabs alone.
  await press("Meta+b");
  await nav.waitFor({ state: "detached" });
  await press("Meta+b");
  await nav.waitFor();
  assert.equal(
    await page.evaluate((key) => localStorage.getItem(key), key),
    choice,
  );

  // The key for the list goes to the projects, also when they are hidden.
  await press("Meta+b");
  await nav.waitFor({ state: "detached" });
  await press("Meta+Shift+s");
  const first = nav.getByRole("button", { name: "New tab in atlas-web" });
  assert.ok(await first.evaluate((n) => n === document.activeElement));
  await press("Escape");
  assert.ok(await create.evaluate((n) => n === document.activeElement));

  // A project dialog has the keys while it is open.
  const dialog = page.getByRole("dialog");
  await nav.getByRole("button", { name: "New project…" }).click();
  await dialog.getByLabel("Name", { exact: true }).fill("Borealis");
  await press("Meta+t");
  assert.equal((await desk("state")).groups.length, 0);
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  await nav.getByRole("button", { name: "Edit project Borealis" }).click();
  await dialog.getByRole("button", { name: "Delete project…" }).click();
  await dialog.getByRole("button", { name: "Delete project" }).click();
  await dialog.waitFor({ state: "detached" });
  assert.deepEqual(await nav.getByRole("heading").allTextContents(), ["Atlas"]);

  // A folder opens a terminal of its project.
  await nav.getByRole("button", { name: "New tab in atlas-web" }).click();
  await focused(4);
  await press("Meta+b");
  await row(4).waitFor();
  assert.ok(
    await nav
      .locator(".project-section")
      .filter({ has: page.getByRole("heading", { name: "Atlas" }) })
      .getByRole("button", { name: "Terminal 4", exact: true })
      .isVisible(),
  );

  // A tab goes to a project when its row is dragged there. The place where it
  // would go has a line, and the click at the end does not select the tab.
  await desk("addProject", "Borealis", ["/code/api", "/code/docs"]);
  await desk("addProject", "Bare", []);
  await press("Meta+t");
  await focused(5);
  const section = (name: string) =>
    nav
      .locator(".project-section")
      .filter({ has: page.getByRole("heading", { name, exact: true }) });
  const within = (name: string) =>
    section(name)
      .getByRole("button", { name: /^Terminal \d+$/ })
      .evaluateAll((nodes) => nodes.map((node) => node.ariaLabel));
  const folder = (name: string) =>
    nav.locator(".project-folder").filter({
      has: page.getByRole("button", { name: "New tab in " + name }),
    });
  const binding = async (id: number) =>
    page.evaluate(
      async (id: number) =>
        (await window.canopyDesk.bindings()).find((b) => b.id === id)?.folder,
      id,
    );
  const drag = async (id: number, target: Locator) => {
    const from = await row(id).boundingBox();
    const to = (await target.boundingBox())!;
    await page.mouse.move(from!.x + 20, from!.y + 10);
    await page.mouse.down();
    await page.mouse.move(from!.x + 24, from!.y + 24);
    await page.mouse.move(to.x + 30, to.y + 10, { steps: 4 });
  };
  const marked = () =>
    nav.locator("[data-drop]").evaluateAll((nodes) => nodes.length);
  const ghost = page.locator(".dragged-tab");
  const order = () =>
    nav
      .locator("[data-tab]")
      .evaluateAll((rows) => rows.map((row) => row.dataset.tab));

  await row(4).click();
  await focused(4);
  await drag(5, folder("docs"));
  assert.equal(await ghost.textContent(), "Terminal 5");
  assert.match(
    await ghost.evaluate((node) => getComputedStyle(node).backgroundColor),
    /^rgb\(/,
  );
  assert.equal(await folder("docs").getAttribute("data-drop"), "true");
  assert.equal(await marked(), 1);
  await page.mouse.up();
  await section("Borealis").getByLabel("Terminal 5", { exact: true }).waitFor();
  assert.equal(await binding(5), 1);
  assert.equal(await ghost.count(), 0);
  assert.equal(await row(4).getAttribute("aria-current"), "true");
  await focused(4);

  // The line around the place is whole, also over the row of the current tab.
  await folder("docs").locator('[data-tab="5"]').click();
  await focused(5);
  await drag(4, folder("docs"));
  assert.equal(await folder("docs").getAttribute("data-drop"), "true");
  const [around, inside] = [
    await folder("docs").boundingBox(),
    await row(5).boundingBox(),
  ];
  const png = await page.screenshot({
    clip: {
      x: around!.x,
      y: Math.round(inside!.y + inside!.height / 2),
      width: 1,
      height: 1,
    },
  });
  const [drawn, wanted] = await page.evaluate(async (png) => {
    const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
    const canvas = new OffscreenCanvas(1, 1).getContext("2d");
    const pixel = () => [...canvas!.getImageData(0, 0, 1, 1).data].join();
    canvas!.drawImage(await createImageBitmap(new Blob([bytes])), 0, 0);
    const seen = pixel();
    canvas!.fillStyle = getComputedStyle(
      document.documentElement,
    ).getPropertyValue("--accent");
    canvas!.fillRect(0, 0, 1, 1);
    return [seen, pixel()];
  }, png.toString("base64"));
  assert.equal(drawn, wanted);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await row(4).click();
  await focused(4);

  // In a narrow sidebar the name of a folder stays whole beside its plus.
  const width = await nav.evaluate((node) => {
    const { width } = node.style;
    node.style.width = "130px";
    return width;
  });
  assert.ok(
    await folder("docs")
      .locator(".folder-heading .tab-label")
      .evaluate((node) => node.scrollWidth <= node.clientWidth),
  );
  await nav.evaluate((node, width) => (node.style.width = width), width);

  // The tab is under its folder, and that folder comes after the one before it
  // in the strip and for the keys.
  await folder("docs").locator('[data-tab="5"]').waitFor();
  assert.equal(await folder("api").locator("[data-tab]").count(), 0);
  await folder("api")
    .getByRole("button", { name: "New tab in api" })
    .dblclick();
  await focused(6);
  await page.waitForTimeout(100);
  assert.deepEqual(await order(), ["4", "6", "5"]);
  await press("Meta+3");
  await focused(5);
  await press("Meta+b");
  await strip.waitFor();
  assert.deepEqual(await strip.getByRole("tab").allTextContents(), [
    "Terminal 4",
    "Terminal 6",
    "Terminal 5",
  ]);
  await press("Meta+b");
  // A tab moves among the tabs of its folder, and this one is alone there.
  await press("Control+Shift+PageUp");
  assert.deepEqual(await order(), ["4", "6", "5"]);
  await desk("idle", 6);
  await row(6).click({ button: "middle" });
  await row(6).waitFor({ state: "detached" });
  await row(4).click();
  await focused(4);

  // Escape and a release outside the sidebar leave it where it is. So does
  // the project that it is in.
  await drag(5, section("Atlas").getByRole("heading"));
  assert.equal(await marked(), 1);
  await press("Escape");
  assert.equal(await ghost.count(), 0);
  await page.mouse.up();
  await drag(5, page.locator(".pane-area"));
  assert.equal(await marked(), 0);
  await page.mouse.up();
  await drag(5, section("Borealis").getByRole("heading"));
  assert.equal(await marked(), 0);
  await page.mouse.up();
  assert.deepEqual(await within("Borealis"), ["Terminal 5"]);
  assert.equal(await binding(5), 1);

  // A project with no folder takes the tab, with the folder of its shell.
  // It is below the end of the list here: the list scrolls to it while the
  // tab is held at the edge.
  await page.setViewportSize({ width: 1120, height: 330 });
  await row(5).evaluate((node) => node.scrollIntoView({ block: "end" }));
  const bare = section("Bare").getByRole("heading");
  const edge = (await nav.boundingBox())!;
  const bottom = edge!.y + edge!.height;
  assert.ok((await bare.boundingBox())!.y > bottom);
  const held = await row(5).boundingBox();
  await page.mouse.move(held!.x + 20, held!.y + 10);
  await page.mouse.down();
  await page.mouse.move(held!.x + 24, bottom - 12, { steps: 4 });
  await section("Bare").and(page.locator("[data-drop]")).waitFor();
  assert.ok((await bare.boundingBox())!.y < bottom);
  await page.mouse.up();
  await page.setViewportSize({ width: 1120, height: 720 });
  await section("Bare").getByLabel("Terminal 5", { exact: true }).waitFor();
  await section("Bare")
    .getByRole("button", { name: "New tab in here" })
    .waitFor();
  assert.equal(await page.getByRole("alert").count(), 0);

  // No project takes it out of its project, and a plain click still selects.
  await drag(5, section("No project").getByRole("heading"));
  await page.mouse.up();
  await section("No project")
    .getByLabel("Terminal 5", { exact: true })
    .waitFor();
  assert.deepEqual(await within("Borealis"), []);

  // The menu of a tab moves it as a drag does, and the keys reach the menu. It
  // names each place but the one that the tab is in.
  const menu = page.getByRole("menu", { name: "Tab actions" });
  const moves = async () =>
    (await menu.getByRole("menuitem").allTextContents()).filter(
      (text: string) => text.startsWith("Move "),
    );
  await row(5).focus();
  await press("Shift+F10");
  await menu.waitFor();
  assert.deepEqual(await moves(), [
    "Move to “Atlas”",
    "Move to “Borealis”",
    "Move to “Bare”",
  ]);
  const target = menu.getByRole("menuitem", { name: "Move to “Borealis”" });
  while (!(await target.evaluate((node) => node === document.activeElement)))
    await press("ArrowDown");
  await press("Enter");
  await section("Borealis").getByLabel("Terminal 5", { exact: true }).waitFor();
  await focused(4);
  // The tab strip has the same menu.
  await press("Meta+b");
  await page
    .getByRole("tablist", { name: "Terminal tabs" })
    .getByRole("tab", { name: "Terminal 5" })
    .click({ button: "right" });
  assert.deepEqual(await moves(), [
    "Move out of its project",
    "Move to “Atlas”",
    "Move to “Bare”",
  ]);
  await menu.getByRole("menuitem", { name: "Move out of its project" }).click();
  await focused(4);
  await press("Meta+b");
  await section("No project")
    .getByLabel("Terminal 5", { exact: true })
    .waitFor();
  await row(5).click();
  await focused(5);

  // One key goes to the current tab in the sidebar, and the arrow keys go
  // through the tabs, the folders and New project. No tab opens on the way.
  const at = () =>
    page.evaluate(() => {
      const { dataset, ariaLabel, textContent } =
        document.activeElement as HTMLElement;
      return dataset.tab ?? ariaLabel ?? textContent;
    });
  const go = async (...keys: string[]) => {
    const places = [];
    for (const key of keys) {
      await press(key);
      places.push(await at());
    }
    return places;
  };
  await row(4).click();
  await focused(4);
  assert.deepEqual(await go("Meta+Shift+s", "ArrowDown", "ArrowDown"), [
    "4",
    "New tab in api",
    "New tab in docs",
  ]);
  assert.deepEqual(await go("End", "ArrowDown", "ArrowUp"), [
    "New project…",
    "New project…",
    "New tab in here",
  ]);
  assert.deepEqual(await go("Home", "ArrowUp"), ["5", "5"]);
  assert.equal(await row(4).getAttribute("aria-current"), "true");
  // Escape goes back to the terminal, and Enter opens the tab.
  await press("Escape");
  await focused(4);
  assert.deepEqual(await go("Meta+Shift+s", "Home"), ["4", "5"]);
  await press("Enter");
  await focused(5);
  // A tab can go while it has the keyboard: its shell can exit. The terminal
  // takes the keyboard then.
  await press("Meta+t");
  await row(5).and(page.locator(":not([aria-current])")).waitFor();
  await row(5).click();
  await focused(5);
  const [, going] = await go("Meta+Shift+s", "ArrowDown");
  assert.match(going, /^\d+$/);
  await desk("end", Number(going));
  await row(going).waitFor({ state: "detached" });
  await focused(5);

  // A row that is dragged past others of its folder goes there, and a line
  // shows the place. The tab in use stays in use.
  await press("Meta+t");
  await press("Meta+t");
  await page.waitForFunction(
    () => window.canopyDesk.state().groups.length === 4,
  );
  const inNone = () => within("No project");
  const [one, two, three] = await inNone();
  const slot = () =>
    nav
      .locator("[data-slot]")
      .evaluateAll((rows) =>
        rows.map((row) => [
          row.querySelector(".tab-label")!.textContent,
          row.dataset.slot,
        ]),
      );
  const hold = async (name: string, onto: string, part: number) => {
    const at = (label: string) =>
      section("No project").getByLabel(label, { exact: true }).boundingBox();
    const [from, to] = [await at(name), await at(onto)];
    await page.mouse.move(from!.x + 40, from!.y + from!.height / 2);
    await page.mouse.down();
    await page.mouse.move(to!.x + 40, to!.y + to!.height * part, { steps: 6 });
  };
  const used = await nav.locator("[aria-current]").getAttribute("data-tab");
  await hold(one!, three!, 0.8);
  assert.deepEqual(await slot(), [[three, "after"]]);
  assert.equal(await marked(), 0);
  await page.mouse.up();
  await page.waitForFunction(
    (name: string) =>
      [...document.querySelectorAll('[data-project=""] .tab-label')].at(-1)!
        .textContent === name,
    one!,
  );
  assert.deepEqual(await inNone(), [two, three, one]);
  await hold(one!, three!, 0.2);
  assert.deepEqual(await slot(), [[three, "before"]]);
  await press("Escape");
  assert.deepEqual(await slot(), []);
  await page.mouse.up();
  // Over its own row there is nowhere to go.
  await hold(two!, two!, 0.1);
  assert.deepEqual(await slot(), []);
  await page.mouse.up();
  assert.deepEqual(await inNone(), [two, three, one]);
  assert.equal(
    await nav.locator("[aria-current]").getAttribute("data-tab"),
    used,
  );

  // A tab can go while a row is held, and the rows below it move up. The row
  // goes where the line is then.
  await press("Meta+t");
  await page.waitForFunction(
    () => window.canopyDesk.state().groups.length === 5,
  );
  const last = (await inNone()).at(-1);
  await hold(two!, one!, 0.8);
  assert.deepEqual(await slot(), [[one, "after"]]);
  await desk("end", Number(three!.split(" ")[1]));
  await nav
    .locator(".terminal-row", { hasText: last! })
    .and(page.locator('[data-slot="after"]'))
    .waitFor();
  await page.mouse.up();
  await page.waitForFunction(
    (name: string) =>
      [...document.querySelectorAll('[data-project=""] .tab-label')].at(-1)!
        .textContent === name,
    two!,
  );
  assert.deepEqual(await inNone(), [one, last, two]);
  assert.equal(await page.getByRole("alert").count(), 0);

  await page.evaluate((key) => localStorage.removeItem(key), key);
  await page.setViewportSize(size!);
  console.log(
    "Browser passed closing a tab from the sidebar, the sidebar with no tab, and dragging a tab to a project",
  );
}
