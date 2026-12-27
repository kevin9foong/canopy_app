import assert from "node:assert/strict";

// A person goes to a tab, a folder or an item of a menu by the letters of its
// name, and tells tabs and folders of one name apart.
export async function tabNames(page, origin) {
  const key = "canopy.navigation.v1";
  const press = (keys) => page.keyboard.press(keys);
  const type = (text) => page.keyboard.type(text);
  const desk = (name, ...args) =>
    page.evaluate(
      ([name, args]) => window.canopyDesk[name](...args),
      [name, args],
    );
  const strip = page.getByRole("tablist", { name: "Terminal tabs" });
  const nav = page.getByRole("navigation", { name: "Terminals" });
  const focused = (id) =>
    page
      .locator(`[data-pane="${id}"][data-focused=true] textarea:focus`)
      .waitFor({ state: "attached" });
  const at = () => page.evaluate(() => document.activeElement.textContent);
  // Letters after this time start a new name.
  const pause = () => page.waitForTimeout(1050);
  // Text that is cut, with its end out of view.
  const cut = (locator) =>
    locator.evaluateAll(
      (nodes) => nodes.filter((n) => n.scrollWidth > n.clientWidth).length,
    );

  const size = page.viewportSize();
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
  const tab = (name) => strip.getByRole("tab", { name, exact: true });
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
      document.querySelectorAll('[role="tab"]')[5].innerText !== "Terminal 6",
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
  assert.ok(end.x + end.width <= edge.x + edge.width);
  assert.equal(await cut(strip.locator(".tab-place")), 0);
  await page.setViewportSize({ width: 1120, height: 720 });
  await desk("title", 6, "psql", "/code/beacon");

  // The key for the list, the letters of a name and Enter open a tab.
  await tab("psql").waitFor();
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
  await pause();
  await type("run dev");
  assert.equal(await at(), "npm run dev· beacon");
  assert.equal(
    await tab("triage flaky test").getAttribute("aria-selected"),
    "true",
  );
  // One letter that is pressed again goes through the names that start with it.
  await pause();
  await press("c");
  assert.equal(await at(), "claude· atlas");
  await press("c");
  assert.equal(await at(), "claude· beacon");
  // Letters that fit nothing stay where they are.
  await pause();
  await type("xyz");
  assert.equal(await at(), "claude· beacon");
  // After letters only Enter opens. A space is one of the letters after a
  // pause too, when it fits no name, and after an arrow key, so no text goes
  // to the program in a tab. The letters show beside the list.
  const typed = () =>
    page.evaluate(() =>
      [1, 2, 3, 4, 5, 6].map((id) => window.canopyDesk.typed(id)).join("|"),
    );
  const shown = () =>
    page.evaluate(
      () =>
        getComputedStyle(
          document.querySelector(".workspace"),
          "::after",
        ).content.match(/^"Find: (.*?)"/)?.[1],
    );
  const quiet = await typed();
  await pause();
  await type("npm");
  await pause();
  await type(" run dev");
  assert.match(await at(), /^npm run dev/);
  assert.equal(await shown(), "npm run dev");
  await pause();
  await type("npm-run dev");
  assert.match(await at(), /^npm run dev/);
  await press("ArrowRight");
  assert.equal(await shown(), undefined);
  await type(" run");
  assert.equal(await strip.locator(":focus").count(), 1);
  assert.equal(await typed(), quiet);
  // Enter opens the tab, and the next search starts with no letters. Space
  // opens a tab then, as it presses any button.
  await pause();
  await type("claude");
  await press("Enter");
  await focused(1);
  assert.equal(await shown(), undefined);
  await press("Meta+Shift+s");
  await press("ArrowRight");
  await press("ArrowRight");
  await press("Space");
  await focused(3);

  // The same letters go through the sidebar, with its folders and its last
  // button. Its headings tell the projects apart, so a tab in a project shows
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
  await press("Meta+Shift+s");
  await type("new p");
  assert.equal(await at(), "New project…");
  await pause();
  await type("atlas");
  assert.equal(await at(), "atlas");
  await press("Escape");
  await focused(7);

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
  const places = nav.locator(".open-folder .tab-place");
  assert.deepEqual(await places.allInnerTexts(), ["· billing", "· search"]);
  assert.equal(await cut(places), 0);
  assert.equal(await cut(nav.locator(".open-folder .tab-label")), 2);
  assert.ok(await nav.evaluate((n) => n.scrollWidth <= n.clientWidth));

  // A menu takes the letters too, and Home and End.
  const menu = page.getByRole("menu");
  const item = () => page.evaluate(() => document.activeElement.innerText);
  await page.getByRole("button", { name: "Pane actions" }).click();
  await menu.waitFor();
  await press("End");
  assert.match(await item(), /^Close pane/);
  await press("Home");
  assert.match(await item(), /^Split right/);
  await type("prev");
  assert.match(await item(), /^Preview output/);
  await press("Escape");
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
  const within = (list, item) =>
    page.waitForFunction(
      ([list, item]) => {
        const [out, one] = [list, item].map((query) =>
          document.querySelector(query).getBoundingClientRect(),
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
    () => document.querySelector("[role=tablist]").dataset.more === "start",
  );
  await within("[role=tablist]", ".tab[data-current]");
  await page.setViewportSize({ width: 700, height: 420 });
  await within("[role=tablist]", ".tab[data-current]");
  // A full strip leaves room for the words that tell two long names apart.
  await desk("title", 14, "claude: fix login redirect");
  await desk("title", 15, "claude: fix flaky test");
  const words = (name) =>
    tab(name).evaluate((node) => {
      const label = node.querySelector(".tab-label");
      const text = document.createRange();
      const { left, width } = label.getBoundingClientRect();
      const letters = label.firstChild;
      for (let end = letters.length; end; end--) {
        text.setEnd(letters, end);
        text.setStart(letters, 0);
        // The dots at the end need room too.
        if (text.getBoundingClientRect().right <= left + width - 10)
          return letters.data.slice(0, end);
      }
    });
  await tab("claude: fix flaky test").waitFor();
  assert.match(await words("claude: fix login redirect"), /login/);
  assert.match(await words("claude: fix flaky test"), /flaky/);
  await page.evaluate((key) => localStorage.removeItem(key), key);
  await page.setViewportSize(size);
  console.log(
    "Browser passed tabs by their letters, and names that tell apart",
  );
}
