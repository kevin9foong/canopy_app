import type { Locator, Page } from "playwright-core";
type Split = { axis: string; ratio: number; first: number; second: number };
import assert from "node:assert/strict";

// The tab strip stands in for the sidebar. macOS starts with tabs, and other
// platforms start with the sidebar until the person hides it.
export async function tabs(page: Page, origin: string) {
  const key = "canopy.navigation.v1";
  const press = (keys: string) => page.keyboard.press(keys);
  const strip = page.getByRole("tablist", { name: "Terminal tabs" });
  const tab = (name: string) => strip.getByRole("tab", { name, exact: true });
  const names = () => strip.locator(".tab-label").allTextContents();
  const sidebar = page.getByRole("navigation");
  const focused = (id: number) =>
    page
      .locator(`[data-pane="${id}"][data-focused=true] textarea:focus`)
      .waitFor({ state: "attached" });
  const desk = () => page.evaluate(() => window.canopyDesk.state());
  const selected = async (name: string) =>
    assert.equal(await tab(name).getAttribute("aria-selected"), "true");

  await page.goto(origin + "/index.html?platform=mac#tabs");
  await page.reload();
  await page.evaluate((key) => localStorage.removeItem(key), key);
  await page.reload();

  // One terminal needs no strip. A second one brings it up, not the sidebar.
  await focused(1);
  assert.equal(await strip.count(), 0);
  await press("Meta+t");
  await focused(2);
  assert.deepEqual(await names(), ["Terminal 1", "Terminal 2"]);
  await selected("Terminal 2");
  assert.equal(await sidebar.count(), 0);

  // Tabs take their label from what the shell reports.
  await page.evaluate(() => {
    window.canopyDesk.title(1, "me@host:~/code/app");
    window.canopyDesk.title(2, "vim notes.md", "/home/me/notes");
  });
  await tab("app").waitFor();
  assert.deepEqual(await names(), ["app", "vim notes.md"]);
  assert.equal(await tab("app").getAttribute("title"), "app\n~/code/app");
  assert.equal(
    await tab("vim notes.md").getAttribute("title"),
    "vim notes.md\n/home/me/notes",
  );

  await tab("app").click();
  await focused(1);
  await selected("app");

  // A pane keeps its place in the scrollback and its selection during a
  // visit to another tab.
  const rows = page.locator('[data-pane="1"] .xterm-rows');
  const marked = page.locator('[data-pane="1"] .xterm-selection div');
  await page.evaluate(() => {
    window.canopyFixture.output(
      "first row\r\n" +
        Array.from({ length: 80 }, (_, n) => `row ${n + 1}\r\n`).join(""),
    );
    window.canopyFixture.advance(25);
  });
  await rows.filter({ hasText: "row 80" }).waitFor();
  await press("Meta+Home");
  await rows.filter({ hasText: "first row" }).waitFor();
  await press("Meta+a");
  await marked.first().waitFor();
  await press("Meta+2");
  await focused(2);
  await press("Meta+1");
  await focused(1);
  await rows.filter({ hasText: "first row" }).waitFor();
  assert.equal(await rows.filter({ hasText: "row 80" }).count(), 0);
  assert.ok((await marked.count()) > 0);
  // A new width wraps the text again, so the cells of the selection hold
  // other text. The selection goes; a stale one would copy the wrong text.
  const size = page.viewportSize()!;
  const width = () =>
    page
      .locator('[data-pane="1"] .xterm-screen')
      .evaluate((screen) => screen.clientWidth);
  const wide = await width();
  await page.setViewportSize({
    width: size!.width - 200,
    height: size!.height,
  });
  await marked.first().waitFor({ state: "detached" });
  assert.ok((await width()) < wide);
  await page.setViewportSize(size!);
  await assert.doesNotReject(
    page.waitForFunction(
      (wide) =>
        document.querySelector('[data-pane="1"] .xterm-screen')!.clientWidth ===
        wide,
      wide,
    ),
  );
  await press("Escape");
  await press("Meta+End");
  await rows.filter({ hasText: "row 80" }).waitFor();

  // A bell in the pane in view does nothing while the window is in front.
  // While another app is in front, it marks the tab and asks for attention.
  // The mark goes when the window is in front again.
  const belled = strip.locator(
    '[role="tab"][aria-description*="Needs attention"]',
  );
  const asked = () =>
    page.evaluate(
      () =>
        window.canopyDesk.moves().filter((move) => move === "attention").length,
    );
  const ring = (after: string) =>
    page.evaluate((text) => {
      window.canopyFixture.output("\x07" + text + "\r\n");
      window.canopyFixture.advance(25);
    }, after);
  // The fixture shell echoed the Escape key above. CAN ends that sequence.
  await page.evaluate(() => window.canopyFixture.output("\x18"));
  await ring("rang in front");
  await rows.filter({ hasText: "rang in front" }).waitFor();
  assert.equal(await belled.count(), 0);
  assert.equal(await asked(), 0);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await ring("rang behind");
  await belled.waitFor();
  assert.equal(await belled.getAttribute("aria-selected"), "true");
  assert.equal(await asked(), 1);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await belled.waitFor({ state: "detached" });
  // So does a program that says that it waits for an answer. Canopy first
  // told it that it can say so.
  const say = (report: string) =>
    page.evaluate((report) => {
      window.canopyFixture.output("\x1b]7501;" + report + "\x1b\\");
      window.canopyFixture.advance(25);
    }, report);
  await say("?");
  await page.waitForFunction(() =>
    window.canopyDesk
      .typed(1)
      .includes("\x1b]7501;?:states=idle,working,done,blocked,error:"),
  );
  await page.evaluate(() => window.canopyFixture.output("\x18"));
  // So does one that stopped with an error.
  for (const [times, report] of [
    [2, "state=blocked:kind=permission"],
    [3, "state=error:app=codex"],
  ] as const) {
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await say(report);
    await belled.waitFor();
    assert.equal(await asked(), times);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await belled.waitFor({ state: "detached" });
  }

  await press("Meta+d");
  await focused(3);
  assert.match(
    (await tab("Terminal 1").getAttribute("aria-description"))!,
    /2 panes/,
  );
  // A tab with more than one pane says how many in one way, in the strip
  // and in the sidebar: a small split and the number, in the colour of the
  // tab's name. A box around the number would look like a count of alerts.
  const badge = (root: Locator) =>
    root.locator(".tab-panes").evaluate((node: Element) => {
      const look = getComputedStyle(node);
      return {
        text: node.textContent,
        line: look.borderTopWidth,
        split: node.querySelector("svg")!.getBoundingClientRect().width,
        size: look.fontSize,
        quiet: look.color === getComputedStyle(node.closest("button")!).color,
      };
    });
  const stripBadge = await badge(strip);
  assert.deepEqual(stripBadge, {
    text: "2",
    line: "0px",
    split: 13,
    size: "11px",
    quiet: true,
  });
  await press("Meta+b");
  assert.deepEqual(await badge(sidebar), stripBadge);
  // The light palette colours the words of the sidebar, and not the badge.
  const palette = (name: string) =>
    page.evaluate((name) => {
      const root = document.documentElement;
      const before = root.dataset.palette;
      if (name) root.dataset.palette = name;
      else delete root.dataset.palette;
      return before;
    }, name);
  const dark = await palette("light");
  assert.equal((await badge(sidebar)).quiet, true);
  await palette(dark!);
  assert.equal(
    await sidebar
      .getByRole("button", { name: "Terminal 1", exact: true })
      .getAttribute("aria-description"),
    "2 panes",
  );
  // The tooltip says in words what the signs mean.
  const hint = () =>
    sidebar
      .getByRole("button", { name: "Terminal 1", exact: true })
      .getAttribute("title");
  assert.match((await hint())!, /\n2 panes$/);
  await press("Meta+b");
  await strip.waitFor();

  // A tab turns a sign while work goes on. A look at the tab keeps it, and
  // the sign stands still for a person who wants less motion.
  const working = strip.locator('[role="tab"][aria-description*="Working"]');
  const motion = () =>
    working
      .locator(".tab-working")
      .evaluate((node) => getComputedStyle(node).animationName);
  await page.evaluate(() => window.canopyDesk.working(2));
  await working.waitFor();

  // Tabs that start to work at different times turn on one beat. The spinner
  // that an agent draws in its title is not in the name.
  await page.evaluate(() => {
    window.canopyDesk.title(3, "⠹ Write a tree story");
    window.canopyDesk.working(3);
  });
  await tab("Write a tree story").waitFor();
  const beats = await strip
    .locator(".tab-working")
    .evaluateAll((nodes) =>
      nodes.flatMap((node) => node.getAnimations().map((a) => a.startTime)),
    );
  assert.deepEqual(beats, [0, 0]);
  await page.evaluate(() => {
    window.canopyDesk.working(3, false);
    window.canopyDesk.title(3, "");
  });
  await tab("Terminal 1").waitFor();

  assert.notEqual(await motion(), "none");
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await motion(), "none");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await tab("vim notes.md").click();
  await focused(2);
  assert.equal(await working.getAttribute("aria-selected"), "true");
  await tab("Terminal 1").click();
  await focused(3);

  // The circle closes into the dot, so both are one element, and the name
  // beside it stays in its place.
  const circle = await working.locator(".tab-circle").elementHandle();
  const nameAt = () =>
    tab("vim notes.md")
      .locator(".tab-label")
      .evaluate((node) => node.getBoundingClientRect().x);
  const place = await nameAt();

  // Work that is done in a background tab marks it. Selecting the tab clears the mark.
  await page.evaluate(() => window.canopyDesk.done(2));
  await working.waitFor({ state: "detached" });
  await strip.locator('[role="tab"][aria-description*="Done"]').waitFor();
  assert.ok(
    await circle.evaluate(
      (node) => node.isConnected && node.matches(".tab-done"),
    ),
  );
  assert.deepEqual(
    await circle.evaluate((node) =>
      node
        .getAnimations()
        .filter((a) => a instanceof CSSAnimation)
        .map((a) => a.playState),
    ),
    ["paused"],
  );
  assert.equal(await nameAt(), place);
  await tab("vim notes.md").click();
  await focused(2);
  await strip
    .locator('[role="tab"][aria-description*="Done"]')
    .waitFor({ state: "detached" });

  // A bell in a background tab marks it with a bell in place of the dot.
  // Selecting the tab clears the mark.
  await page.evaluate(() => {
    window.canopyDesk.done(3);
    window.canopyDesk.bell(3);
  });
  await belled.waitFor();
  assert.equal(await belled.locator(".tab-bell").count(), 1);
  assert.equal(await belled.locator(".tab-done").count(), 0);
  assert.equal(await asked(), 3);
  // The footer names the tab that rang and leads to its pane. Work
  // that is done in that pane is not counted beside it.
  const footer = page.locator("footer");
  assert.equal(await footer.getByText(/^Done \(/).count(), 0);
  await footer
    .getByRole("button", { name: "Needs attention: Terminal 1" })
    .click();
  await focused(3);
  await belled.waitFor({ state: "detached" });
  assert.equal(
    await footer.getByRole("button", { name: /^Needs attention/ }).count(),
    0,
  );
  await tab("vim notes.md").click();
  await focused(2);
  // Two panes of one tab are one tab that rang, with the name of the first
  // one. A new title in that tab does not make a screen reader say the bell
  // again.
  const said = page.locator(".activity-announcement");
  await page.evaluate(() => {
    window.canopyDesk.bell(1);
    window.canopyDesk.bell(3);
  });
  await said.getByText("Needs attention: app", { exact: true }).waitFor();
  const rung = footer.getByRole("button", { name: /^Needs attention/ });
  assert.equal(await rung.textContent(), "app");
  await page.evaluate(() => {
    window.canopyDesk.title(1, "build 2%");
    window.canopyDesk.title(3, "build 2%");
  });
  await rung.getByText("build 2%").waitFor();
  assert.equal(await said.textContent(), "Needs attention: app");
  await page.evaluate(() => {
    window.canopyDesk.title(1, "");
    window.canopyDesk.title(3, "");
  });
  // The tab opens at the first of the two. The other one still waits, in view.
  await tab("Terminal 1").click();
  await focused(1);
  await rung.click();
  await focused(3);
  await rung.waitFor({ state: "detached" });
  await tab("vim notes.md").click();
  await focused(2);

  // The plus button opens a tab at the end.
  await page.getByRole("button", { name: "New tab", exact: true }).click();
  await focused(4);
  assert.deepEqual(await names(), ["Terminal 1", "vim notes.md", "Terminal 4"]);

  // So does a double-click on the empty part of the strip.
  const bar = await page.locator(".tab-strip").boundingBox();
  await page.mouse.dblclick(bar!.x + bar!.width - 12, bar!.y + bar!.height / 2);
  await focused(5);
  await page.getByRole("button", { name: "Close Terminal 5" }).click();
  await press("Enter");
  await tab("Terminal 5").waitFor({ state: "detached" });
  await focused(4);

  // Drag the last tab to the front.
  const box = async (name: string) => tab(name).boundingBox();
  const from = await box("Terminal 4");
  const to = await box("Terminal 1");
  await page.mouse.move(from!.x + from!.width / 2, from!.y + from!.height / 2);
  await page.mouse.down();
  await page.mouse.move(to!.x + to!.width / 2, to!.y + to!.height / 2, {
    steps: 8,
  });
  await page.mouse.up();
  await page.waitForFunction(() => window.canopyDesk.state().groups[0] === 4);
  assert.deepEqual(await names(), ["Terminal 4", "Terminal 1", "vim notes.md"]);
  await selected("Terminal 4");
  await focused(4);
  // The first click after a drag counts.
  await tab("Terminal 1").click();
  await selected("Terminal 1");
  await focused(3);
  await tab("Terminal 4").click();
  await focused(4);

  // Closing a live tab asks first. Escape keeps it.
  await page.getByRole("button", { name: "Close vim notes.md" }).click();
  const confirm = page.getByRole("dialog", { name: "Close “vim notes.md”?" });
  await confirm.waitFor();
  // The buttons sit at the right as in every other dialog, the answer last.
  const gap = await confirm.evaluate((node) => {
    const last = [...node.querySelectorAll("button")].at(-1);
    return (
      node.getBoundingClientRect().right - last!.getBoundingClientRect().right
    );
  });
  assert.ok(gap > 0 && gap <= 22, `the answer is ${gap}px from the edge`);
  await press("Escape");
  await confirm.waitFor({ state: "detached" });
  assert.equal((await desk()).groups.length, 3);
  // A thin line parts two tabs that are both at rest. The tab in view has
  // its own shape, so no line touches it.
  const lines = await strip.locator(".tab").evaluateAll((tabs) =>
    tabs.map((tab, index: number) => ({
      line: getComputedStyle(tab, "::before").content !== "none",
      rest:
        index > 0 && !tab.dataset.current && !tabs[index - 1].dataset.current,
    })),
  );
  assert.equal(lines.length, 3);
  assert.ok(lines.some((tab) => tab.rest));
  for (const tab of lines) assert.equal(tab.line, tab.rest);
  await page.getByRole("button", { name: "Close vim notes.md" }).click();
  await confirm.getByRole("button", { name: "Close tab", exact: true }).click();
  await tab("vim notes.md").waitFor({ state: "detached" });
  assert.deepEqual(await names(), ["Terminal 4", "Terminal 1"]);

  // A tab with two panes names how many terminals end. A tab whose shell
  // exits closes by itself: tests/exit.ts has the rest.
  await page.getByRole("button", { name: "Close Terminal 1" }).click();
  const both = page.getByRole("dialog", { name: "Close “Terminal 1”?" });
  assert.match(await both.innerText(), /ends 2 terminals/);
  await press("Enter");
  await page.waitForFunction(
    () => window.canopyDesk.state().groups.length === 1,
  );
  assert.equal(await strip.count(), 0);
  await focused(4);
  await press("Meta+t");
  await focused(6);
  await page.evaluate(() => window.canopyDesk.end(6));
  await page.waitForFunction(
    () => window.canopyDesk.state().groups.length === 1,
  );
  assert.equal(await page.getByRole("dialog").count(), 0);
  await focused(4);

  // Showing the sidebar replaces the strip, and the choice is kept.
  await press("Meta+t");
  await focused(7);
  await strip.waitFor();
  // The current tab has one fill, in the strip and in the sidebar.
  const fill = async (current: Locator) => {
    // The tab of the strip fades to its colour.
    await page.waitForTimeout(250);
    return current.evaluate(
      (node: Element) => getComputedStyle(node).backgroundColor,
    );
  };
  const stripFill = await fill(strip.locator(".tab[data-current]"));
  await press("Meta+b");
  await sidebar.waitFor();
  assert.equal(await strip.count(), 0);
  assert.equal(await fill(sidebar.locator("[aria-current]")), stripFill);
  assert.equal(
    await page.evaluate((key) => localStorage.getItem(key), key),
    "sidebar",
  );
  await press("Meta+t");
  await focused(8);
  await sidebar.waitFor();
  await press("Meta+b");
  await strip.waitFor();
  assert.equal(await sidebar.count(), 0);
  assert.equal(
    await page.evaluate((key) => localStorage.getItem(key), key),
    "tabs",
  );

  // Command+W asks about the tab when its pane is the only one, and about
  // the pane when the tab has others.
  const only = (await desk()).active;
  await press("Meta+w");
  const whole = page.getByRole("dialog", { name: /^Close “Terminal \d+”\?$/ });
  await whole.waitFor();
  await press("Escape");
  await whole.waitFor({ state: "detached" });
  await focused(only);
  await press("Meta+d");
  // The pane with the keys is at full strength, and the other pane steps back.
  const strength = (expected: string[][]) =>
    page.waitForFunction(
      (expected) =>
        JSON.stringify(
          Array.from(document.querySelectorAll("[data-pane]"), (pane) => [
            (pane as HTMLElement).dataset.focused,
            getComputedStyle(pane).opacity,
          ]),
        ) === JSON.stringify(expected),
      expected,
    );
  await strength([
    ["false", "0.85"],
    ["true", "1"],
  ]);
  // A program can hide the cursor, so a line shows which pane has the keys.
  assert.deepEqual(
    await page
      .locator("[data-pane]")
      .evaluateAll((panes) =>
        panes.map((pane) => getComputedStyle(pane).boxShadow !== "none"),
      ),
    [false, true],
  );
  // Forced colours remove the shadow, so an outline takes its place.
  await page.emulateMedia({ forcedColors: "active" });
  assert.deepEqual(
    await page
      .locator("[data-pane]")
      .evaluateAll((panes) =>
        panes.map((pane) => getComputedStyle(pane).outlineStyle),
      ),
    ["none", "solid"],
  );
  await page.emulateMedia({ forcedColors: null });
  // Light colours lose more, so the pane steps back less. A person who asks
  // for more contrast gets no dimmed text, in either theme.
  const light = (on: boolean) =>
    page.evaluate((on) => {
      if (on) document.documentElement.dataset.palette = "light";
      else delete document.documentElement.dataset.palette;
    }, on);
  await light(true);
  await strength([
    ["false", "0.9"],
    ["true", "1"],
  ]);
  await page.emulateMedia({ contrast: "more" });
  await strength([
    ["false", "1"],
    ["true", "1"],
  ]);
  await page.emulateMedia({ contrast: "no-preference" });
  await light(false);
  await press("Meta+Alt+ArrowLeft");
  await strength([
    ["true", "1"],
    ["false", "0.85"],
  ]);
  await press("Meta+Alt+ArrowRight");
  await page.waitForFunction(
    (only) => window.canopyDesk.state().active !== only,
    only,
  );
  await press("Meta+w");
  const one = page.getByRole("dialog", { name: "Close this pane?" });
  await one.waitFor();
  await press("Escape");
  await one.waitFor({ state: "detached" });
  // An agent that says what it does is in the question, so that a person ends
  // the right one.
  const agent = (await desk()).active;
  await page.evaluate(
    (id: number) => window.canopyDesk.title(id, "claude: fix the export"),
    agent,
  );
  await strip.getByRole("tab", { name: "claude: fix the export" }).waitFor();
  await press("Meta+w");
  await page
    .getByRole("dialog", { name: "Close the pane “claude: fix the export”?" })
    .getByRole("button", { name: "Close pane" })
    .and(page.locator(":focus"))
    .waitFor();
  await press("Enter");
  await one.waitFor({ state: "detached" });
  await focused(only);

  // A shell that waits at its prompt closes with no question: the pane by
  // Command+W, and the tab by its Close button. A tab asks when one of its
  // shells runs a program.
  await press("Meta+d");
  await page.waitForFunction(
    (only) => window.canopyDesk.state().active !== only,
    only,
  );
  const split = (await desk()).active;
  await page.evaluate((id) => window.canopyDesk.idle(id), split);
  await press("Meta+w");
  await focused(only);
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.ok(!(await desk()).sessions.some((s) => s.id === split));
  await press("Meta+t");
  await page.waitForFunction(
    (only) => window.canopyDesk.state().active !== only,
    only,
  );
  const fresh = (await desk()).active;
  await press("Meta+d");
  await page.waitForFunction(
    (fresh) => window.canopyDesk.state().active !== fresh,
    fresh,
  );
  const beside = (await desk()).active;
  await page.evaluate((id) => window.canopyDesk.idle(id), fresh);
  const shut = page.getByRole("button", { name: "Close Terminal " + fresh });
  await shut.click();
  await whole.waitFor();
  await press("Escape");
  await whole.waitFor({ state: "detached" });
  await page.evaluate((id) => window.canopyDesk.idle(id), beside);
  await shut.click();
  await focused(only);
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.deepEqual(
    (await desk()).sessions.filter((s) => [fresh, beside].includes(s.id)),
    [],
  );

  // Command+W with a dialog open closes the dialog. The page takes the
  // key, so it never reaches the menu bar, which would close the window.
  await page.evaluate(() => {
    window.taken = [];
    window.addEventListener("keydown", (event) => {
      if (event.metaKey && event.key === "w")
        window.taken.push(event.defaultPrevented);
    });
  });
  const sessions = (await desk()).sessions.length;
  for (const [keys, name] of [
    ["Meta+Comma", "Settings"],
    ["Meta+Slash", "Keyboard shortcuts"],
    ["Meta+Shift+R", /^Preview/],
    ["Meta+w", /^Close “Terminal \d+”\?$/],
  ] as const) {
    await press(keys);
    const open = page.getByRole("dialog", { name });
    await open.waitFor();
    await press("Meta+w");
    await open.waitFor({ state: "detached" });
    await focused(only);
  }
  assert.deepEqual(await page.evaluate(() => window.taken), [
    true,
    true,
    true,
    true,
  ]);
  assert.equal((await desk()).sessions.length, sessions);

  // On macOS the footer does not repeat Quit, which the menu bar gives.
  // New tab has one name, and one button shows at a time: the strip's, or
  // the footer's when the sidebar hides the strip.
  const create = page.getByRole("button", { name: "New tab", exact: true });
  const quit = page.getByRole("button", { name: "Quit", exact: true });
  assert.equal(await page.locator("footer").locator(create).count(), 0);
  assert.equal(await quit.count(), 0);
  await create.waitFor();
  await press("Meta+b");
  await sidebar.waitFor();
  await page.locator("footer").locator(create).waitFor();
  assert.equal(await create.count(), 1);
  assert.equal(await quit.count(), 0);
  await press("Meta+b");
  await strip.waitFor();

  // A tab whose shell exits while it is held leaves, and the strip stays.
  const before = await names();
  await press("Meta+t");
  const held = (await desk()).active;
  await focused(held);
  const gone = await box("Terminal " + held);
  await page.mouse.move(gone!.x + gone!.width / 2, gone!.y + gone!.height / 2);
  await page.mouse.down();
  await page.mouse.move(gone!.x - 40, gone!.y + gone!.height / 2, { steps: 4 });
  await page.evaluate((id) => window.canopyDesk.end(id), held);
  await tab("Terminal " + held).waitFor({ state: "detached" });
  await page.mouse.move(gone!.x - 80, gone!.y + gone!.height / 2, { steps: 4 });
  await page.mouse.up();
  assert.deepEqual(await names(), before);

  // A tab has a menu, as a browser tab has. It closes the tabs after the
  // tab, or every other tab with one question for all of them.
  const added = [];
  for (let n = 0; n < 3; n++) {
    const last = (await desk()).active;
    await press("Meta+t");
    await page.waitForFunction(
      (last) => window.canopyDesk.state().active !== last,
      last,
    );
    added.push((await desk()).active);
  }
  const [, middle, end] = added;
  await focused(end);
  const menu = page.getByRole("menu", { name: "Tab actions" });
  const item = (name: string) =>
    menu.getByRole("menuitem", { name, exact: true });
  const open = async (id: number) => {
    await tab("Terminal " + id).click({ button: "right" });
    await menu.waitFor();
  };
  await open(middle);
  assert.equal(await item("New tab").locator("kbd").textContent(), "⌘T");
  assert.equal(
    await item("New tab").getAttribute("aria-keyshortcuts"),
    "Meta+T",
  );
  // The menu does not select the tab, and Escape gives the keys back.
  await selected("Terminal " + end);
  await press("Escape");
  await menu.waitFor({ state: "detached" });
  await focused(end);
  // Command+W closes the menu, not a tab, and gives the keys back too.
  await open(middle);
  await press("Meta+w");
  await menu.waitFor({ state: "detached" });
  await focused(end);
  assert.equal(await page.getByRole("dialog").count(), 0);
  // A middle press leaves the keys in the terminal. On Windows, one that the
  // page does not take scrolls the strip, and the tab stays open.
  await tab("Terminal " + middle).hover();
  await page.mouse.down({ button: "middle" });
  await focused(end);
  await page.mouse.move(200, 300);
  await page.mouse.up({ button: "middle" });
  // A shell at its prompt closes with no question.
  await page.evaluate((id) => window.canopyDesk.idle(id), end);
  await open(middle);
  await item("Close tabs to the right").click();
  await tab("Terminal " + end).waitFor({ state: "detached" });
  assert.equal(await page.getByRole("dialog").count(), 0);
  // The keys of the strip are those of the sidebar: an arrow moves through the
  // tabs, Escape goes back to the terminal, and Enter opens a tab.
  const at = () => page.evaluate(() => document.activeElement!.textContent);
  const labels = await names();
  await focused(middle);
  await press("Meta+Shift+s");
  assert.equal(await at(), "Terminal " + middle);
  await press("Home");
  assert.equal(await at(), labels[0]);
  await press("ArrowRight");
  assert.equal(await at(), labels[1]);
  assert.equal(
    await tab("Terminal " + middle).getAttribute("aria-selected"),
    "true",
  );
  await press("Escape");
  await focused(middle);
  await press("Meta+Shift+s");
  await press("Home");
  await press("Enter");
  await page.waitForFunction(
    () =>
      document.querySelector('[role="tab"]')!.ariaSelected === "true" &&
      document.activeElement!.matches("textarea"),
  );
  // The last tab has no tab after it. The menu key opens the menu too.
  await tab("Terminal " + middle).click();
  await focused(middle);
  await tab("Terminal " + middle).focus();
  await press("Shift+F10");
  await menu.waitFor();
  assert(await item("Close tabs to the right").isDisabled());
  await item("Close other tabs").click();
  const all = page.getByRole("dialog", { name: /^Close \d+ tabs\?$/ });
  await all.waitFor();
  await press("Escape");
  await all.waitFor({ state: "detached" });
  await focused(middle);
  assert((await names()).length > 2);
  // The question says what is lost, with the names of the tabs that run a
  // program, and its button says what closes. The first tab is at its prompt.
  for (let more = (await names()).length; more < 6; more++) {
    await press("Meta+t");
    await page.waitForFunction(
      (count: number) =>
        document.querySelectorAll('[role="tab"]').length > count,
      more,
    );
  }
  const [quiet, ...busy] = (await names()).filter(
    (name: string) => name !== "Terminal " + middle,
  );
  const first = (await desk()).groups[0];
  await page.evaluate(
    (id) => window.canopyDesk.idle(id),
    (first as Split).first ?? (first as number),
  );
  await open(middle);
  await item("Close other tabs").click();
  const [a, b, c] = busy;
  await all
    .getByText(
      `This ends ${busy.length + 1} terminals and what runs in them: “${a}”, “${b}”, “${c}” and 1 more. Their output is lost.`,
      { exact: true },
    )
    .waitFor();
  assert.equal(await all.getByText(quiet).count(), 0);
  await all.getByRole("button", { name: "Close tabs" }).click();
  await focused(middle);
  assert.equal(await strip.count(), 0);
  assert.deepEqual(
    (await desk()).sessions.map((session) => session.id),
    [middle],
  );
  // A window with one tab shows no list. The key brings the sidebar.
  await press("Meta+Shift+s");
  await sidebar.locator(`[data-tab="${middle}"]:focus`).waitFor();
  // The person did not choose the sidebar, so the choice stays as it was.
  assert.equal(
    await page.evaluate((key) => localStorage.getItem(key), key),
    "tabs",
  );
  await press("Meta+b");
  await sidebar.waitFor({ state: "detached" });

  // The two menus look the same: an item that closes has the colour of the
  // other items. The question that follows marks the action that ends shells.
  const colour = (item: Locator) =>
    item.evaluate((node: Element) => getComputedStyle(node).color);
  await press("Meta+t");
  await strip.waitFor();
  await tab("Terminal " + middle).click({ button: "right" });
  await menu.waitFor();
  const plain = await colour(item("Close other tabs"));
  assert.equal(await colour(item("Close tab")), plain);
  await press("Escape");
  await menu.waitFor({ state: "detached" });
  await page.locator("[data-focused=true]").click({ button: "right" });
  const actions = page.getByRole("menu", { name: "Pane actions" });
  await actions.waitFor();
  for (const name of ["Split down", "Close pane"])
    assert.equal(
      await colour(actions.getByRole("menuitem", { name, exact: true })),
      plain,
    );
  await press("Escape");
  await actions.waitFor({ state: "detached" });
  await page.evaluate(
    (id: number) => window.canopyDesk.idle(id),
    (await desk()).active,
  );
  await press("Meta+w");
  await focused(middle);
  assert.equal(await strip.count(), 0);

  // A closed tab comes back, as in a browser. The tab that Command+W closed
  // was second, and it is second again, with a new shell that has the keys.
  const idle = (id: number) =>
    page.evaluate((id) => window.canopyDesk.idle(id), id);
  await press("Meta+Shift+t");
  await strip.waitFor();
  let now = await desk();
  assert.equal(now.groups.length, 2);
  assert.equal(now.groups[0], middle);
  const back = now.groups[1] as number;
  assert.equal(typeof back, "number");
  assert(!now.sessions.find((session) => session.id === back)!.ended);
  await focused(back);
  // A tab with a split comes back with its split, from the menu of a tab.
  await press("Meta+d");
  await page.waitForFunction(
    () => typeof window.canopyDesk.state().groups[1] === "object",
  );
  const halves = (await desk()).groups[1] as Split;
  for (const id of [halves.first, halves.second]) await idle(id);
  await open(halves.first);
  await item("Close tab").click();
  await strip.waitFor({ state: "detached" });
  await press("Meta+t");
  await strip.waitFor();
  const extra = (await desk()).active;
  await open(extra);
  const reopen = item("Reopen closed tab");
  assert.equal(await reopen.locator("kbd").textContent(), "⇧⌘T");
  assert.equal(await reopen.getAttribute("aria-keyshortcuts"), "Meta+Shift+T");
  await reopen.click();
  await page.waitForFunction(
    () => window.canopyDesk.state().groups.length === 3,
  );
  now = await desk();
  assert.equal(now.groups[0], middle);
  assert.equal(now.groups[2], extra);
  assert.deepEqual(
    {
      axis: (now.groups[1] as Split).axis,
      ratio: (now.groups[1] as Split).ratio,
    },
    { axis: halves.axis, ratio: halves.ratio },
  );
  let reopened = [
    (now.groups[1] as Split).first,
    (now.groups[1] as Split).second,
  ];
  assert(reopened.every((id) => id > extra));
  // The new pane of the split had the keyboard when the tab closed.
  await focused(reopened[1]);
  // Option+Command+W closes the whole tab, with both of its panes, and the
  // menu of a tab shows the key.
  await open(reopened[0]);
  assert.equal(await item("Close tab").locator("kbd").textContent(), "⌥⌘W");
  await press("Escape");
  await menu.waitFor({ state: "detached" });
  for (const id of reopened) await idle(id);
  await press("Meta+Alt+w");
  await page.waitForFunction(
    () => window.canopyDesk.state().groups.length === 2,
  );
  await press("Meta+Shift+t");
  await page.waitForFunction(
    () => window.canopyDesk.state().groups.length === 3,
  );
  now = await desk();
  assert.equal(typeof now.groups[1], "object");
  reopened = [(now.groups[1] as Split).first, (now.groups[1] as Split).second];
  await focused(reopened[1]);
  // Tabs that close together come back each to its place: the first tab
  // that returns is the last of the strip again.
  await press("Meta+t");
  await page.waitForFunction(
    () => window.canopyDesk.state().groups.length === 4,
  );
  const four = (await desk()).groups;
  for (const id of [...reopened, extra, (await desk()).active]) await idle(id);
  await open(middle);
  await item("Close tabs to the right").click();
  await strip.waitFor({ state: "detached" });
  for (const count of [2, 3, 4]) {
    await press("Meta+Shift+t");
    await page.waitForFunction(
      (count: number) => window.canopyDesk.state().groups.length === count,
      count,
    );
  }
  now = await desk();
  assert.equal(now.groups[0], middle);
  // The split is second again, and the two tabs after it are in their
  // order: the one that came back first has the lower pane number.
  assert.equal(typeof now.groups[1], "object");
  assert.equal(typeof four[1], "object");
  assert(now.groups[3] < now.groups[2], JSON.stringify(now.groups));
  // In a window with no closed tab, the item is off and the key does nothing.
  await page.reload();
  await focused(1);
  await press("Meta+t");
  await strip.waitFor();
  await press("Meta+Shift+t");
  await open((await desk()).active);
  assert(await item("Reopen closed tab").isDisabled());
  assert.equal((await desk()).groups.length, 2);
  await press("Escape");
  await menu.waitFor({ state: "detached" });
  // The last tab of a window can come back to the empty window.
  for (const id of (await desk()).groups) await idle(id as number);
  await press("Meta+w");
  await strip.waitFor({ state: "detached" });
  await press("Meta+w");
  const again = page.getByRole("button", { name: "Reopen closed tab" });
  await again.waitFor();
  // New tab has the keyboard, so Enter would start one.
  await page
    .locator("button:focus", { hasText: "New tab" })
    .waitFor({ state: "attached" });
  await again.click();
  await page.waitForFunction(
    () => window.canopyDesk.state().groups.length === 1,
  );
  await focused((await desk()).active);

  // A full strip keeps each tab at its smallest width. A name such as
  // "Terminal 12" still shows whole there: the close button takes the end
  // of a tab only while it shows.
  while ((await desk()).groups.length < 14) {
    const count = (await desk()).groups.length;
    await press("Meta+t");
    await page.waitForFunction(
      (count: number) => window.canopyDesk.state().groups.length > count,
      count,
    );
  }
  const room = (name: string) =>
    tab(name).evaluate((node) => {
      const label = node.querySelector(".tab-label")!.getBoundingClientRect();
      const close = node.parentElement!.querySelector(".tab-close");
      return {
        width: label.width,
        whole:
          node.querySelector(".tab-label")!.scrollWidth <=
          Math.ceil(label.width),
        shows: getComputedStyle(close!).opacity !== "0",
        clear: label.right <= close!.getBoundingClientRect().left,
      };
    });
  const rest = (await names()).at(-4);
  assert.equal(rest!.length, "Terminal 12".length);
  await page.mouse.move(400, 300);
  const atRest = await room(rest!);
  assert.deepEqual([atRest.whole, atRest.shows], [true, false]);
  // Under the pointer the button shows over the end of the tab, and the
  // name does not move.
  await tab(rest!).hover();
  const under = await room(rest!);
  assert.deepEqual([under.shows, under.width], [true, atRest.width]);
  await page.mouse.move(400, 300);
  // The tab in view keeps its button, and is wider so that its name is
  // whole beside it.
  const last = (await names()).at(-1);
  await selected(last!);
  const inView = await room(last!);
  assert.deepEqual(
    [inView.whole, inView.shows, inView.clear],
    [true, true, true],
  );
  // The strip scrolls when it is full. Its edge fades on each side where
  // tabs are out of view, and the tab in view stays clear of the fade.
  const more = (side: string) =>
    page.waitForFunction(
      (side) =>
        ((document.querySelector("[role=tablist]") as HTMLElement)!.dataset
          .more ?? "none") === side,
      side,
    );
  await more("start");
  await press("Meta+1");
  await more("end");
  // Each step to the next tab ends before the mark is read.
  for (const name of (await names()).slice(1)) {
    await press("Meta+Shift+BracketRight");
    await strip.locator(".tab[data-current]", { hasText: name }).waitFor();
    if ((await strip.getAttribute("data-more")) === "both") break;
  }
  await more("both");
  const clear = await strip.evaluate((list) => {
    const tab = list.querySelector(".tab[data-current]");
    return Math.round(
      list.getBoundingClientRect().right - tab!.getBoundingClientRect().right,
    );
  });
  assert(clear >= 24, `the tab in view is ${clear}px from the faded edge`);
  // The fade follows a scroll by the wheel, and goes when all tabs fit.
  await strip.evaluate((list) => (list.scrollLeft = 0));
  await more("end");
  await strip.evaluate((list) => (list.scrollLeft = list.scrollWidth));
  await more("start");
  // A click on a tab that is partly in view brings it into view, so it
  // moves under the pointer. The second click of a double-click is still
  // for that tab: it asks for the tab's name, wherever the click lands.
  const renaming = page.getByRole("dialog", { name: "Rename tab" });
  for (const fromEdge of [10, 45]) {
    await press("Meta+1");
    await more("end");
    const edge = await strip.evaluate((list) => {
      // The first tab that can show 60px at the end of the strip.
      const tab = [...list.querySelectorAll(".tab")].find(
        (tab) =>
          (tab as HTMLElement).offsetLeft -
            (list as HTMLElement).offsetLeft +
            60 >=
          list.clientWidth,
      );
      list.scrollLeft =
        (tab as HTMLElement)!.offsetLeft -
        (list as HTMLElement).offsetLeft +
        60 -
        list.clientWidth;
      const box = list.getBoundingClientRect();
      return {
        name: tab!.querySelector(".tab-label")!.textContent,
        x: box.right,
        y: box.top + box.height / 2,
      };
    });
    await more("both");
    const count = (await desk()).groups.length;
    await page.mouse.dblclick(edge.x - fromEdge, edge.y);
    await renaming.waitFor();
    assert.equal(
      await renaming.getByRole("textbox").getAttribute("placeholder"),
      edge.name,
    );
    assert.equal((await desk()).groups.length, count);
    assert.equal(
      await strip.locator(".tab[data-current] .tab-label").textContent(),
      edge.name,
    );
    await press("Escape");
    await renaming.waitFor({ state: "detached" });
  }
  // The tab in view is wider than the rest. Dragged 600px, it passes the
  // four tabs whose middles it crossed.
  await press("Meta+1");
  await more("end");
  const order = await names();
  const wideTab = await strip.locator(".tab[data-current]").boundingBox();
  await page.mouse.move(
    wideTab!.x + wideTab!.width / 2,
    wideTab!.y + wideTab!.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    wideTab!.x + wideTab!.width / 2 + 600,
    wideTab!.y + 10,
    {
      steps: 8,
    },
  );
  await page.mouse.up();
  await page.waitForFunction(
    (name: string) =>
      [...document.querySelectorAll("[role=tablist] .tab-label")][4]
        ?.textContent === name,
    order[0],
  );
  assert.deepEqual(await names(), [
    ...order.slice(1, 5),
    order[0],
    ...order.slice(5),
  ]);
  await page.mouse.move(400, 300);
  // Two quick clicks on a close button close two tabs, as in a browser.
  for (const id of (await desk()).groups) await idle(id as number);
  const open14 = (await desk()).groups.length;
  const cross = await strip
    .locator(".tab[data-current] .tab-close")
    .boundingBox();
  assert.deepEqual([cross!.width, cross!.height], [24, 24]);
  await page.mouse.dblclick(
    cross!.x + cross!.width / 2,
    cross!.y + cross!.height / 2,
  );
  await page.waitForFunction(
    (count: number) => window.canopyDesk.state().groups.length === count,
    open14 - 2,
  );
  assert.equal(await page.getByRole("dialog").count(), 0);
  await open((await desk()).groups[1] as number);
  await item("Close tabs to the right").click();
  await page.waitForFunction(
    () => window.canopyDesk.state().groups.length === 2,
  );
  await more("none");
  // Other platforms keep the sidebar until the person hides it.
  await page.evaluate((key) => localStorage.removeItem(key), key);
  await page.goto(origin + "/index.html#tabs");
  await page.reload();
  await focused(1);
  await press("Control+Shift+t");
  await focused(2);
  await sidebar.waitFor();
  assert.equal(await strip.count(), 0);
  await page.getByRole("button", { name: "Projects", exact: true }).click();
  await strip.waitFor();
  assert.deepEqual(await names(), ["Terminal 1", "Terminal 2"]);
  // A strip with all its tabs in view has no faded edge.
  assert.equal(await strip.getAttribute("data-more"), null);
  // Windows keeps Quit in the footer, and the Live label. New tab shows
  // once here too, in the strip.
  await create.waitFor();
  assert.equal(await create.count(), 1);
  assert.equal(await page.locator("footer").locator(create).count(), 0);
  await quit.waitFor();
  const live = page.locator(".workspace footer").getByRole("status");
  assert.equal(await live.textContent(), "Live");
  assert.ok((await live.boundingBox())!.width > 20);
  await press("Control+Shift+t");
  await focused(3);
  assert.equal(await sidebar.count(), 0);
  assert.equal((await names()).length, 3);
  await page.evaluate((key) => localStorage.removeItem(key), key);
  console.log(
    "Browser passed tab titles, activity, reorder, close and the sidebar choice",
  );
}
