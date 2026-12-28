import { deskDriver } from "./desk-driver.ts";
import type { Locator, Page } from "playwright-core";
import assert from "node:assert/strict";

// A person goes to a tab, a folder or an item of a menu by the letters of its
// name, and tells tabs and folders of one name apart.
export async function tabNames(page: Page, origin: string) {
  const key = "canopy.navigation.v1";
  const press = (keys: string) => page.keyboard.press(keys);
  const type = (text: string) => page.keyboard.type(text);
  const desk = deskDriver(page);
  const strip = page.getByRole("tablist", { name: "Terminal tabs" });
  const nav = page.getByRole("navigation", { name: "Terminals" });
  const focused = (id: number) =>
    page
      .locator(`[data-pane="${id}"][data-focused=true] textarea:focus`)
      .waitFor({ state: "attached" });
  const at = () => page.evaluate(() => document.activeElement!.textContent);
  // Letters go on after a pause, however long it is. The key for the list, an
  // arrow or Escape starts a new name.
  const pause = () => page.waitForTimeout(1050);
  const again = () => press("Meta+Shift+s");
  // What the list says beside it.
  const shown = () =>
    page.evaluate(
      () =>
        getComputedStyle(
          document.querySelector(".workspace")!,
          "::after",
        ).content.match(/^"(.*?)" \//)?.[1],
    );
  // Text that is cut, with its end out of view.
  const cut = (locator: Locator) =>
    locator.evaluateAll(
      (nodes) => nodes.filter((n) => n.scrollWidth > n.clientWidth).length,
    );

  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 1120, height: 720 });
  await page.goto(origin + "/index.html?platform=mac&titlebar&projects#tabs");
  await page.reload();
  await page.evaluate((key) => localStorage.removeItem(key), key);
  await page.reload();
  await focused(1);
  await desk("addProject", "Atlas", ["/code/atlas"]);
  await desk("addProject", "Beacon", ["/code/beacon"]);
  await desk("title", 1, "claude", "/code/atlas");
  const names = ["npm run dev", "claude", "npm run dev", "triage flaky test"];
  for (const [i, name] of names.entries()) {
    await press("Meta+t");
    await focused(i + 2);
    await desk("title", i + 2, name, i < 1 ? "/code/atlas" : "/code/beacon");
  }

  // Tabs of one name show the folder that differs. A tab whose name says
  // enough shows its name alone.
  const tab = (name: string) => strip.getByRole("tab", { name, exact: true });
  await tab("triage flaky test").waitFor();
  assert.deepEqual(await strip.getByRole("tab").allInnerTexts(), [
    "claude\n· atlas",
    "npm run dev\n· atlas",
    "claude\n· beacon",
    "npm run dev\n· beacon",
    "triage flaky test",
  ]);
  assert.equal(await cut(strip.locator(".tab-place")), 0);
  // The footer names the one that needs attention in full too, and so does
  // what a screen reader hears.
  const needs = "Needs attention: claude · atlas";
  const bell = page.locator("footer button.bell");
  await desk("bell", 1);
  await bell.getByText("claude · atlas", { exact: true }).waitFor();
  assert.equal(await bell.getAttribute("aria-label"), needs);
  assert.equal(
    await page.locator(".activity-announcement").textContent(),
    needs,
  );
  await bell.click();
  await focused(1);
  await press("Meta+5");
  await focused(5);
  // Two tabs of one name in one folder have nothing to tell them apart.
  await press("Meta+t");
  await focused(6);
  await desk("title", 6, "triage flaky test", "/code/beacon");
  await page.waitForFunction(
    () =>
      (document.querySelectorAll('[role="tab"]')[5] as HTMLElement)
        .innerText !== "Terminal 6",
  );
  assert.deepEqual((await strip.getByRole("tab").allInnerTexts()).slice(4), [
    "triage flaky test",
    "triage flaky test",
  ]);
  // In a full strip the names stay, and the tab in view stays in sight.
  await page.setViewportSize({ width: 640, height: 480 });
  await desk("title", 6, "claude", "/code/preview");
  await tab("claude · preview").waitFor();
  assert.ok(await strip.evaluate((n) => n.scrollWidth > n.clientWidth));
  const seen = strip.locator(".tab[data-current] .tab-place");
  const [edge, end] = [await strip.boundingBox(), await seen.boundingBox()];
  assert.ok(end!.x + end!.width <= edge!.x + edge!.width);
  assert.equal(await cut(strip.locator(".tab-place")), 0);
  await page.setViewportSize({ width: 1120, height: 720 });
  await desk("title", 6, "psql", "/code/beacon");

  // The key for the list, the letters of a name and Enter open a tab.
  await tab("psql").waitFor();
  assert.equal(await shown(), undefined);
  await press("Meta+Shift+s");
  assert.equal(await shown(), "Type a name");
  await press("Escape");
  await focused(6);
  assert.equal(await shown(), undefined);
  await press("Meta+Shift+s");
  await type("triage");
  assert.equal(await at(), "triage flaky test");
  await press("Enter");
  await focused(5);
  // The folder that tells tabs apart finds one too, and so does a word inside
  // a name. A space is a letter there, and does not open the tab.
  await press("Meta+Shift+s");
  await type("beacon");
  assert.equal(await at(), "claude· beacon");
  await again();
  await type("run dev b");
  assert.equal(await at(), "npm run dev· beacon");
  assert.equal(
    await tab("triage flaky test").getAttribute("aria-selected"),
    "true",
  );
  // One letter that is pressed again goes through the names that start with it.
  await again();
  await press("c");
  assert.equal(await at(), "claude· atlas");
  await press("c");
  assert.equal(await at(), "claude· beacon");
  // With letters that no tab has, the list says so and lights no tab, and Enter
  // opens none. Backspace takes one letter, so a slip can be put right.
  const typed = () =>
    page.evaluate(() =>
      [1, 2, 3, 4, 5, 6].map((id) => window.canopyDesk.typed(id)).join("|"),
    );
  const quiet = await typed();
  const lit = page.locator(
    ":is(nav, [role=tablist]) :is([data-tab], [role=tab], button):focus",
  );
  const noTab = async (text: string) => {
    assert.equal(await shown(), `No tab has “${text}”`);
    assert.equal(await lit.count(), 0);
    // A screen reader hears it with the list, which has the keyboard.
    assert.equal(
      await page.evaluate(() =>
        document.activeElement!.getAttribute("aria-description"),
      ),
      `No tab has “${text}”`,
    );
    assert.equal(
      await page.evaluate(
        () => getComputedStyle(document.activeElement!).outlineStyle,
      ),
      "none",
    );
    await press("Enter");
    assert.equal(await shown(), `No tab has “${text}”`);
    assert.equal(await lit.count(), 0);
  };
  const opened = () =>
    page.evaluate(() => window.canopyDesk.state().groups.length);
  const count = await opened();
  await again();
  await type("trk");
  await noTab("trk");
  await type("s run");
  await noTab("trks run");
  for (let i = 0; i < 6; i++) await press("Backspace");
  assert.equal(await shown(), "Find: tr");
  assert.equal(await at(), "triage flaky test");
  await type("i");
  assert.equal(await at(), "triage flaky test");
  // The last letter goes too, and the tab stays lit.
  for (let i = 0; i < 3; i++) await press("Backspace");
  assert.equal(await shown(), "Type a name");
  assert.equal(await at(), "triage flaky test");
  // An arrow goes on from the tab that was lit last, and a new name starts
  // after a pause.
  await type("zz");
  await noTab("zz");
  await press("ArrowLeft");
  assert.equal(await at(), "npm run dev· beacon");
  assert.equal(await shown(), "Type a name");
  await type("zz");
  await again();
  await type("claude b");
  assert.equal(await at(), "claude· beacon");
  await press("Backspace");
  assert.equal(await at(), "claude· beacon");
  assert.equal(await typed(), quiet);
  assert.equal(await opened(), count);
  // After letters only Enter opens. A space is one of the letters after a
  // pause too, when it fits no name, and after an arrow key, so no text goes
  // to the program in a tab. The letters show beside the list.
  await again();
  await type("npm ");
  await pause();
  await type("run");
  await pause();
  await type(" dev");
  assert.match(await at(), /^npm run dev/);
  assert.equal(await shown(), "Find: npm run dev");
  await again();
  await type("npm-run dev");
  await noTab("npm-run dev");
  await press("ArrowRight");
  assert.equal(await shown(), "Type a name");
  await type(" run");
  assert.equal(await strip.locator(":focus").count(), 1);
  assert.equal(await typed(), quiet);
  // Enter opens the tab, and the next search starts with no letters. Space
  // opens a tab then, as it presses any button.
  await again();
  await type("claude");
  await press("Enter");
  await focused(1);
  assert.equal(await shown(), undefined);
  await press("Meta+Shift+s");
  assert.equal(await shown(), "Type a name");
  await press("ArrowRight");
  await press("ArrowRight");
  await press("Space");
  await focused(3);

  // The same letters go through the sidebar. Its headings tell the projects apart, so a tab in a project shows
  // its name alone, and two in Scratch show what differs.
  await press("Meta+b");
  await nav.waitFor();
  await nav.getByRole("button", { name: "New tab in beacon" }).click();
  await focused(7);
  await desk("title", 7, "claude", "/code/beacon");
  await nav
    .locator('.project-folder [data-tab="7"]', { hasText: "claude" })
    .waitFor();
  assert.equal(await nav.locator('[data-tab="7"]').innerText(), "claude");
  // The title of the window has the words of the row.
  const title = page.locator(".window-title");
  assert.equal(await title.innerText(), "claude");
  await nav.locator('[data-tab="3"]').click();
  await focused(3);
  assert.equal(await title.innerText(), "claude · beacon");
  await nav.locator('[data-tab="7"]').click();
  await focused(7);
  assert.equal(
    await nav.locator('[data-tab="3"]').innerText(),
    "claude\n· beacon",
  );
  // Letters go to a tab before a folder, which opens a new tab: to one that has
  // them in its name, or else to the first one under that folder or project.
  // The arrow keys and End go to a folder and to the last button.
  const all = await opened();
  await press("Meta+Shift+s");
  await type("atlas");
  assert.equal(await at(), "claude· atlas");
  await again();
  await desk("title", 7, "psql", "/code/beacon");
  await desk("title", 3, "claude", "/code/preview");
  await desk("title", 4, "npm run dev");
  await nav.locator('[data-tab="7"]', { hasText: "psql" }).waitFor();
  await type("new p");
  await noTab("new p");
  await again();
  await type("beacon");
  assert.equal(await nav.locator('[data-tab="7"]:focus').count(), 1);
  // A name that two tabs have goes on with the folder or the project.
  await desk("title", 7, "npm run dev", "/code/beacon");
  await nav.locator('[data-tab="7"]', { hasText: "npm run dev" }).waitFor();
  await desk("renameProject", "Beacon", "Shop");
  await nav.getByRole("heading", { name: "Shop" }).waitFor();
  for (const place of ["b", "beacon", "shop"]) {
    await again();
    await type("npm run dev " + place);
    assert.equal(await shown(), "Find: npm run dev " + place);
    assert.equal(await nav.locator('[data-tab="7"]:focus').count(), 1);
  }
  await desk("renameProject", "Shop", "Beacon");
  await nav.getByRole("heading", { name: "Beacon" }).waitFor();
  await press("End");
  assert.equal(await at(), "New project…");
  await press("ArrowUp");
  assert.equal(await nav.locator('[data-tab="7"]:focus').count(), 1);
  await press("ArrowUp");
  // The plus of a folder has the keyboard, beside the name.
  const plus = nav.getByRole("button", { name: "New tab in beacon" });
  assert.equal(await plus.and(page.locator(":focus")).count(), 1);
  await press("Escape");
  await focused(7);
  assert.equal(await shown(), undefined);
  assert.equal(await opened(), all);
  await desk("title", 7, "claude", "/code/beacon");
  await desk("title", 3, "claude", "/code/beacon");
  await nav.locator('[data-tab="3"]', { hasText: "beacon" }).waitFor();

  // Two folders of one name in a project show the folder around each of them,
  // and a long name gives way before it.
  const long = "procurement-platform-service";
  await desk("addProject", "Worktrees", [
    `/trees/billing/${long}`,
    `/trees/search/${long}`,
  ]);
  await nav
    .getByRole("button", { name: `New tab in ${long} · billing` })
    .waitFor();
  const places = nav.locator(".folder-heading .tab-place");
  assert.deepEqual(await places.allInnerTexts(), ["· billing", "· search"]);
  assert.equal(await cut(places), 0);
  assert.equal(await cut(nav.locator(".folder-heading .tab-label")), 2);
  assert.ok(await nav.evaluate((n) => n.scrollWidth <= n.clientWidth));

  // A project or a folder with no tab has only its folder. It gets the
  // keyboard, and the list says that Enter opens a new tab there. The letters
  // alone open nothing.
  const enter = `New tab in ${long} · billing`;
  const folder = nav.getByRole("button", { name: enter });
  for (const name of ["procurement", "worktrees"]) {
    await again();
    await type(name);
    assert.equal(await shown(), `No tab has “${name}”. Enter: ${enter}`);
    assert.equal(await folder.and(page.locator(":focus")).count(), 1, name);
  }
  // One letter more that nothing has, and then back.
  await type("q");
  await noTab("worktreesq");
  await press("Backspace");
  assert.equal(await shown(), `No tab has “worktrees”. Enter: ${enter}`);
  await press("Escape");
  await focused(7);
  assert.equal(await opened(), all);
  // The label goes with the list.
  await again();
  await press("Meta+b");
  await focused(7);
  assert.equal(await shown(), undefined);
  await press("Meta+b");
  await nav.waitFor();

  // In a small window two tabs of one name keep it, and the end of each folder,
  // which is the part that differs. The tab in view has less room.
  await page.setViewportSize({ width: 640, height: 480 });
  await desk("title", 1, "claude", "/trees/export-streaming-service-csv");
  await desk("title", 3, "claude", "/trees/export-streaming-service-json");
  await nav.locator('[data-tab="3"]').click();
  await focused(3);
  const twins = nav.locator('[data-tab="1"], [data-tab="3"]');
  await twins.filter({ hasText: "service-csv" }).waitFor();
  assert.equal(await cut(twins.locator(".tab-label")), 0);
  assert.equal(await cut(twins.locator(".tab-place")), 2);
  assert.deepEqual(
    await twins.locator(".tab-place").evaluateAll((all) =>
      all.map((place) => {
        const [box, text] = [place, place.firstChild].map((node) =>
          (node! as HTMLElement).getBoundingClientRect(),
        );
        return box.width > 30 && text.right <= box.right + 1;
      }),
    ),
    [true, true],
  );
  await page.setViewportSize({ width: 1120, height: 720 });
  await desk("title", 1, "claude", "/code/atlas");
  await desk("title", 3, "claude", "/code/beacon");
  await nav.locator('[data-tab="7"]').click();
  await focused(7);

  // A menu takes the letters too, and Home and End.
  const menu = page.getByRole("menu");
  const item = () =>
    page.evaluate(() => (document.activeElement as HTMLElement)!.innerText);
  await page.getByRole("button", { name: "Pane actions" }).click();
  await menu.waitFor();
  await press("End");
  assert.match(await item(), /^Close pane/);
  await press("Home");
  assert.match(await item(), /^Split right/);
  await type("previe");
  assert.match(await item(), /^Preview output/);
  await press("Escape");
  await focused(7);
  await nav.locator('[data-tab="7"]').click({ button: "right" });
  // It names the way to find a tab, which gives the list the keyboard.
  await type("find");
  assert.match(await item(), /^Find a tab by name\s+⇧⌘S$/);
  await press("Enter");
  await menu.waitFor({ state: "detached" });
  assert.equal(await nav.locator('[data-tab="7"]:focus').count(), 1);
  assert.equal(await shown(), "Type a name");
  await type("psql");
  await press("Enter");
  await focused(6);
  await nav.locator('[data-tab="7"]').click();
  await focused(7);
  await nav.locator('[data-tab="7"]').click({ button: "right" });
  await type("atlas");
  assert.equal(await item(), "Move to “Atlas”");
  await press("Enter");
  await focused(7);
  // The key for the list shows where the keyboard is, also after a click on
  // the same row.
  await nav.locator('[data-tab="3"]').click();
  await focused(3);
  await press("Meta+Shift+s");
  const row = nav.locator('[data-tab="3"]');
  await row.and(page.locator(":focus")).waitFor();
  assert.notEqual(
    await row.evaluate((node) => getComputedStyle(node).outlineStyle),
    "none",
  );
  await press("Escape");
  await focused(3);

  // The tab in view stays in sight when the window gets smaller, in the
  // sidebar and in the strip.
  const within = (list: string, item: string) =>
    page.waitForFunction(
      ([list, item]) => {
        const [out, one] = [list, item].map((query) =>
          document.querySelector(query)!.getBoundingClientRect(),
        );
        return (
          one.left >= out.left - 1 &&
          one.right <= out.right + 1 &&
          one.top >= out.top - 1 &&
          one.bottom <= out.bottom + 1
        );
      },
      [list, item],
    );
  await page.setViewportSize({ width: 1920, height: 1080 });
  for (let id = 8; id <= 15; id++) {
    await press("Meta+t");
    await focused(id);
  }
  await within(".workspace nav", 'nav [aria-current="true"]');
  await page.setViewportSize({ width: 700, height: 420 });
  await within(".workspace nav", 'nav [aria-current="true"]');
  await press("Meta+b");
  await nav.waitFor({ state: "detached" });
  await page.setViewportSize({ width: 1920, height: 1080 });
  // The strip has seen its new width when it fades only at its other end.
  await page.waitForFunction(
    () =>
      (document.querySelector("[role=tablist]") as HTMLElement)!.dataset
        .more === "start",
  );
  await within("[role=tablist]", ".tab[data-current]");
  await page.setViewportSize({ width: 700, height: 420 });
  await within("[role=tablist]", ".tab[data-current]");
  // A full strip leaves room for the words that tell two long names apart.
  await desk("title", 14, "claude: fix login redirect");
  await desk("title", 15, "claude: fix flaky test");
  const words = (name: string) =>
    tab(name).evaluate((node) => {
      const label = node.querySelector(".tab-label");
      const text = document.createRange();
      const { left, width } = label!.getBoundingClientRect();
      const letters = label!.firstChild;
      for (let end = (letters! as Text).length; end; end--) {
        text.setEnd(letters!, end);
        text.setStart(letters!, 0);
        // The dots at the end need room too.
        if (text.getBoundingClientRect().right <= left + width - 10)
          return (letters! as Text).data.slice(0, end);
      }
    });
  await tab("claude: fix flaky test").waitFor();
  assert.match((await words("claude: fix login redirect"))!, /login/);
  assert.match((await words("claude: fix flaky test"))!, /flaky/);
  // A short folder stays whole beside a very long name.
  const report = "claude: " + "fix the report of the login ".repeat(6).trim();
  await desk("title", 14, report, "/code/atlas");
  await desk("title", 15, report, "/code/beacon");
  const reports = strip.getByRole("tab", { name: "claude: fix the report" });
  await reports.nth(1).locator(".tab-place").waitFor();
  assert.deepEqual(
    await reports.locator(".tab-place").evaluateAll((all) =>
      all.flatMap((place) => {
        // `scrollWidth` rounds. A part of a pixel is enough for the dots.
        const width = () => place.getBoundingClientRect().width;
        const has = width();
        place.style.flex = "none";
        const needs = width();
        place.style.flex = "";
        return needs > has
          ? [`${place.textContent} needs ${needs} px and has ${has} px`]
          : [];
      }),
    ),
    [],
  );
  await page.evaluate((key) => localStorage.removeItem(key), key);
  // The names in the menu stay clear of their keys, which are long on Windows.
  await page.goto(origin + "/index.html?platform=other&projects#tabs");
  await focused(1);
  await press("Control+Shift+t");
  await focused(2);
  await nav.locator('[data-tab="1"]').click({ button: "right" });
  const gaps = await menu.locator("button:has(kbd)").evaluateAll((items) =>
    items.map((item) => {
      const name = document.createRange();
      name.selectNode(item.firstChild!);
      const key = item.querySelector("kbd")!.getBoundingClientRect();
      return (
        key.left - name.getBoundingClientRect().right > 8 &&
        key.right <= item.getBoundingClientRect().right - 8
      );
    }),
  );
  assert.ok(gaps.length > 1 && gaps.every(Boolean), String(gaps));
  await press("Escape");
  await page.setViewportSize(size!);
  console.log(
    "Browser passed tabs by their letters, and names that tell apart",
  );
}
