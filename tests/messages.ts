import { deskDriver } from "./desk-driver.ts";
import type { Locator, Page } from "playwright-core";
import assert from "node:assert/strict";

// What the footer says when an action fails, or when the window does not show
// what an action did. It says what to do next, goes away by itself, and never
// moves the terminal. The keyboard reaches each button of the footer.
export async function messages(
  page: Page,
  origin: string,
  capture: (name: string) => Promise<unknown> = async () => {},
) {
  const press = (keys: string) => page.keyboard.press(keys);
  const desk = deskDriver(page);
  const focused = (id: number) =>
    page
      .locator(`[data-pane="${id}"][data-focused=true] textarea:focus`)
      .waitFor({ state: "attached" });
  const footer = page.locator("footer");
  // In WebKit, the app lets Tab reach the buttons, and a test needs Option+Tab
  // for that.
  const tab =
    page.context().browser()!.browserType().name() === "webkit"
      ? "Alt+Tab"
      : "Tab";
  const alert = page.getByRole("alert");
  const says = (text: string) =>
    footer.getByText(text, { exact: true }).waitFor({ timeout: 3000 });
  // An action that the runtime refuses for a reason.
  const refused = async (
    step: string,
    act: () => Promise<unknown>,
    reason: string,
  ) => {
    await desk("holdStep", step);
    await act();
    await page.waitForFunction((step) => window.canopyDesk.waits(step), step);
    await desk("letGo", step, reason);
  };
  // Each wait of the page of 3 seconds or more ends when the scenario says so.
  const holdWaits = () =>
    page.evaluate(() => {
      const { setTimeout: start, clearTimeout: stop } = window;
      const waits = new Map();
      (window as Window).setTimeout = (run, ms = 0, ...rest) => {
        if (ms < 3000) return start(run, ms, ...rest);
        const id = start(() => {}, 2 ** 30);
        waits.set(id, { run, ms });
        return id;
      };
      window.clearTimeout = (id) => {
        waits.delete(id);
        stop(id);
      };
      window.endWaits = (upTo) => {
        for (const [id, { run, ms }] of waits)
          if (ms <= upTo) {
            waits.delete(id);
            run();
          }
      };
    });
  // The message stands over the first rows of the panes, or below the one of
  // them that was pressed, or else on the line of the footer. The last rows,
  // where an agent asks its question, stay clear.
  const stands = async () => {
    const [message, row, panes] = [
      await alert.boundingBox(),
      await footer.boundingBox(),
      await page.locator(".pane-area").boundingBox(),
    ];
    if (message!.y >= row!.y) return false;
    assert.ok(message!.y > panes!.y, "the message covers the tabs");
    const end = message!.y + message!.height - panes!.y;
    assert.ok(end < panes!.height / 2, `the message ends ${end} px down`);
    return true;
  };
  const later = (seconds: number) =>
    page.evaluate((ms: number) => window.endWaits(ms), seconds * 1000);
  const open = async (path: string) => {
    // The pointer comes from another cell, so the terminal looks for a link.
    await page.mouse.move(5, 5);
    const link = page.locator(".xterm-rows > div").filter({ hasText: path });
    const { x, y, height } = (await link.last().boundingBox())!;
    await page.keyboard.down("Meta");
    await page.mouse.move(x + 20, y + height / 2, { steps: 2 });
    await page.locator(".xterm-cursor-pointer").waitFor();
    await page.mouse.click(x + 20, y + height / 2);
    await page.keyboard.up("Meta");
  };

  const size = page.viewportSize()!;
  await page.goto(origin + "/index.html?platform=mac&titlebar&projects#tabs");
  await page.evaluate(() => localStorage.removeItem("canopy.navigation.v1"));
  await page.reload();
  await focused(1);
  await holdWaits();

  // A message has the words of the action, the reason and the next step.
  await refused("create", () => press("Meta+t"), "session limit reached (32)");
  await says(
    "32 terminals are open, which is the most Canopy can run. Close one, then try again.",
  );
  await focused(1);
  // The next thing that works takes it away.
  await press("Meta+t");
  await focused(2);
  assert.equal(await alert.count(), 0);
  await refused("create", () => press("Meta+d"), "invalid split");
  await says("Could not split the pane. Try again.");
  assert.equal(await stands(), false);
  await refused("select", () => press("Meta+1"), "unknown pane");
  await says("Could not go to that tab. It is closed.");
  // It goes away by itself, but not while the pointer rests on it.
  await later(7);
  assert.equal(await alert.count(), 1);
  await alert.hover();
  await later(60);
  assert.equal(await alert.count(), 1);
  await page.mouse.move(400, 300);
  await later(8);
  await alert.waitFor({ state: "detached" });
  // A window that does not open leaves its shell here, and says so.
  await desk("failMoves", true);
  await press("Meta+n");
  await says(
    "Could not open a new window, so its terminal is a tab here. Try again.",
  );
  // A pane that went to a window that did not open still runs, and the
  // message says how to get it back.
  const kept = await page.getByRole("tab").count();
  await desk("failMoves", "after");
  await press("Meta+n");
  await says(
    "The window did not open. Its terminal still runs: click Canopy in the Dock to open the window.",
  );
  await desk("failMoves", false);
  await page.waitForFunction(
    (count: number) =>
      document.querySelectorAll('[role="tab"]').length === count,
    kept,
  );
  // The dialog for a name says why, or what to do.
  await desk("holdStep", "rename");
  await page.getByRole("tab", { selected: true }).dblclick();
  const naming = page.getByRole("dialog", { name: "Rename tab" });
  await naming.getByLabel("Tab name").fill("review");
  await press("Enter");
  await desk("letGo", "rename", "unknown pane");
  await naming
    .getByRole("alert")
    .filter({ hasText: /^Could not rename the tab\. It is closed\.$/ })
    .waitFor();
  await press("Escape");
  await naming.waitFor({ state: "detached" });

  // A first project leaves the keyboard where it was, so the footer says how
  // to open a tab in it. A sentence stays longer than "Moved to Atlas".
  await press("Meta+b");
  await page.getByRole("button", { name: "New project…" }).click();
  const project = page.getByRole("dialog", { name: "New project" });
  await project.getByLabel("Name", { exact: true }).fill("Beacon");
  await project.getByLabel("Folders").fill("/code/beacon");
  await project.getByRole("button", { name: "Create" }).click();
  const next = "Select “beacon” in the list to open a tab there.";
  await says(next);
  await later(3);
  await says(next);
  await later(6);
  await footer.getByText(next).waitFor({ state: "detached" });
  await press("Meta+b");

  // The strip does not show the project of a tab, so the footer says where a
  // tab went.
  await desk("addProject", "Atlas", ["/code/atlas"]);
  await page.getByRole("tab", { selected: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to “Atlas”" }).click();
  await says("Moved to Atlas");
  assert.equal(await alert.count(), 0);
  await later(3);
  const moved = footer.getByText("Moved to Atlas");
  await moved.waitFor({ state: "detached" });
  // A folder that is taken out of its project leaves its tabs with none.
  await press("Meta+b");
  await page.getByRole("button", { name: "Edit project Atlas" }).click();
  await page
    .getByRole("button", { name: /^Remove \/code\// })
    .first()
    .click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await says("Moved 1 tab out of Atlas");
  await press("Meta+b");
  // A failure that comes next takes the place of such a message.
  await desk("addProject", "Birch", ["/code/birch"]);
  await page.getByRole("tab", { selected: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to “Birch”" }).click();
  await says("Moved to Birch");
  await desk("output", 3, "\r\ndocs/none.md\r\n");
  await open("docs/none.md");
  await says(
    "Could not open none.md. It is not in /code/app/docs. Ask the agent for its full path.",
  );
  assert.equal(await footer.getByText("Moved to Birch").count(), 0);
  // It can stand over the panes, where it stays twice as long.
  await later(16);
  await alert.waitFor({ state: "detached" });

  // In a small window with a bell, a done tab and the usage meter, a message
  // that does not fit stands over the panes with all of its words. The terminal
  // keeps its size.
  await desk("title", 1, "Fix the refund webhook that fails twice");
  await desk("bell", 1);
  await desk("done", 2);
  await desk("usage", {
    claude: "connected",
    agents: ["claude", "codex"].map((agent) => ({
      agent,
      age: 60,
      limits: [{ minutes: 300, used: 40 }],
    })),
  });
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await footer.locator("button.usage").waitFor();
  // The name of the tab that waits is whole where the footer has room.
  const name = footer.locator("button.bell span");
  await page.setViewportSize({ width: 1120, height: 480 });
  await name.waitFor();
  assert.deepEqual(
    await name.evaluate((node) => [
      node.textContent,
      node.scrollWidth > node.clientWidth,
    ]),
    ["Fix the refund webhook that fails twice", false],
  );
  await desk("file", "docs/plan.md", "# Plan\n");
  await desk("output", 3, "\x1b[2J\x1b[Hdocs/plan.md\r\ndocs/missing.md\r\n");
  await footer.getByText("Done (1)").waitFor();
  for (const width of [640, 900]) {
    await page.setViewportSize({ width, height: 480 });
    const height = () =>
      footer.evaluate((node) => (node as HTMLElement).offsetHeight);
    const before = await height();
    await open("docs/missing.md");
    const text =
      "Could not open missing.md. It is not in /code/app/docs. Ask the agent for its full path.";
    await says(text);
    assert.equal(await height(), before);
    assert.equal(
      await alert.evaluate((node) => node.scrollWidth > node.clientWidth),
      false,
    );
    const above = await stands();
    if (width === 640) {
      assert.equal(above, true);
      // The path that was pressed stays free for the next press.
      const row = page
        .locator(".xterm-rows > div")
        .filter({ hasText: "docs/missing.md" });
      const path = await row.last().boundingBox();
      const { y } = (await footer.locator(".message").boundingBox())!;
      const middle = path!.y + path!.height / 2;
      assert.ok(y > middle, `the message is at ${y}, the path at ${middle}`);
    }
    await capture(`message-${width}`);
    if (above) {
      // Find opens at the same place, and the message makes room for it.
      await press("Meta+f");
      const bar = page.locator('[data-pane="3"] .terminal-find');
      await bar.waitFor();
      const [find, message] = [
        await bar.boundingBox(),
        await footer.locator(".message").boundingBox(),
      ];
      assert.ok(message!.y > find!.y + find!.height, "Find covers the message");
      await press("Escape");
      await focused(3);
      // It stays twice as long, and longer while the keyboard is on it. The
      // button takes it away, and the keyboard goes back.
      await later(8);
      assert.equal(await alert.count(), 1);
      const dismiss = footer.getByRole("button", { name: "Dismiss message" });
      await press("Meta+Shift+s");
      for (let step = 0; step < 20; step++) {
        await press(tab);
        if (await dismiss.and(page.locator(":focus")).count()) break;
      }
      await later(60);
      assert.equal(await alert.count(), 1);
      await press("Enter");
      await alert.waitFor({ state: "detached" });
      await focused(3);
      await open("docs/missing.md");
      await says(text);
    }
    // Nothing in the footer is over the edge of the window.
    assert.deepEqual(
      await footer.evaluate(
        (node) =>
          [...node.querySelectorAll("button, [role=alert]")]
            .filter((part) => (part as HTMLElement).offsetWidth)
            .map((part) => part.getBoundingClientRect())
            .filter((box) => box.left < 0 || box.right > innerWidth).length,
      ),
      0,
    );
    // A file that opens takes the message away.
    await open("docs/plan.md");
    await page.getByRole("heading", { name: "Plan", exact: true }).waitFor();
    assert.equal(await alert.count(), 0);
    await press("Escape");
    await focused(3);
  }
  // Two tabs need attention. Their number stays inside its button.
  await page.setViewportSize({ width: 640, height: 480 });
  await desk("bell", 2);
  await footer.getByText("Done (1)").waitFor({ state: "detached" });
  await open("docs/missing.md");
  await alert.waitFor();
  const outside = await footer.locator("button.bell").evaluate((node) => {
    const number = document.createRange();
    number.selectNode(node.lastChild!);
    return (
      number.getBoundingClientRect().right - node.getBoundingClientRect().right
    );
  });
  assert.ok(outside < 0, `the number is ${outside} px outside its button`);
  await page.setViewportSize(size!);

  // A copy that fails says so, for long enough to read it, and moves nothing
  // beside it. The next click tries again. The clipboard of the computer stays
  // as it is.
  await page.evaluate(() => {
    let refused = true;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async () => {
          if (refused) throw Error("not allowed");
        },
      },
    });
    window.allowCopy = () => (refused = false);
  });
  await press("Meta+a");
  await press("Control+Shift+c");
  await says("Could not copy. Click the terminal, then copy again.");
  await open("docs/plan.md");
  const preview = page.getByRole("dialog", { name: "Preview" });
  const copy = preview.getByRole("button", { name: "Copy Markdown" });
  const place = (await copy.boundingBox())!;
  await copy.click();
  const again = preview.getByRole("button", { name: "Not copied" });
  await again.waitFor();
  assert.deepEqual(await again.boundingBox(), place);
  // Longer than "Copied" stays, which is no wait that the scenario holds.
  await page.waitForTimeout(1800);
  await later(7);
  assert.equal(await again.count(), 1);
  const colour = (element: Locator) =>
    element.evaluate((node: Element) => getComputedStyle(node).color);
  assert.notEqual(
    await colour(again.locator("span")),
    await colour(preview.getByRole("button", { name: "Copy for another" })),
  );
  await page.evaluate(() => window.allowCopy());
  await again.click();
  const copied = preview.getByRole("button", { name: "Copied" });
  await copied.waitFor();
  // The tick stands beside the word.
  const gap = await copied.locator(".copy-label").evaluate((label) => {
    const word = document.createRange();
    word.selectNodeContents(label);
    word.setStartAfter(label.querySelector("svg")!);
    return (
      word.getBoundingClientRect().left -
      label.querySelector("svg")!.getBoundingClientRect().right
    );
  });
  assert.ok(gap >= 0 && gap < 8, `${gap} px after the tick`);
  await press("Escape");
  await focused(3);

  // Tab goes from the list of tabs to each button of the footer, and not into
  // the terminal, where the program takes the key. Escape goes back.
  const buttons = await footer.evaluate((node) =>
    [...node.querySelectorAll("button")]
      .filter((button) => button.offsetWidth)
      .map((button) => button.getAttribute("aria-label") ?? button.textContent),
  );
  await press("Meta+Shift+s");
  const reached = [];
  // One more Tab after the last button goes out of the page.
  for (let step = 0; step < 20 && reached.at(-1) !== buttons.at(-1); step++) {
    await press(tab);
    const place = await page.evaluate(() => {
      const at = document.activeElement;
      return {
        label: at!.getAttribute("aria-label") ?? at!.textContent,
        footer: !!at!.closest("footer"),
        terminal: at!.matches(".xterm *"),
      };
    });
    assert.equal(place.terminal, false);
    if (place.footer) reached.push(place.label);
  }
  assert.deepEqual(reached, buttons);
  await footer.locator("button.usage").focus();
  await press("Escape");
  await focused(3);
  // Escape comes back also when Tab left every button behind.
  await page.evaluate(() => (document.activeElement as HTMLElement)!.blur());
  await press("Escape");
  await focused(3);

  // Close other tabs takes the tabs of every project. The question says so,
  // and the footer says how many went and how one comes back.
  const strip = page.getByRole("tablist", { name: "Terminal tabs" });
  const tabs = strip.getByRole("tab");
  const others = async () => {
    await strip.getByRole("tab", { selected: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Close other tabs" }).click();
  };
  const tabsOpen = (count: number) =>
    page.waitForFunction(
      (count: number) => window.canopyDesk.state().groups.length === count,
      count,
    );
  const before = await tabs.count();
  // A new tab whose shell takes a moment to start says so, for as long as it
  // takes.
  await holdWaits();
  await desk("holdStep", "create");
  await press("Meta+t");
  await says("Opening a tab…");
  await later(60);
  await says("Opening a tab…");
  await desk("letGo", "create");
  await tabsOpen(before + 1);
  await footer.getByText("Opening a tab…").waitFor({ state: "detached" });
  // One tab that closes can come back too.
  const last = await page.evaluate(() => window.canopyDesk.state().active);
  await focused(last);
  await desk("title", last, "npm run dev", "/code/app");
  await tabs.filter({ hasText: "npm run dev" }).waitFor();
  await desk("idle", last);
  await press("Meta+w");
  await says("Closed “npm run dev”. ⇧⌘T reopens it.");
  await tabsOpen(before);
  await others();
  const question = page.getByRole("dialog", {
    name: `Close ${before - 1} tabs, also in other projects?`,
  });
  await question.waitFor();
  await press("Enter");
  await says(`Closed ${before - 1} tabs. ⇧⌘T reopens one at a time.`);
  assert.equal(await tabs.count(), 1);
  for (let count = 2; count <= before; count++) {
    await press("Meta+Shift+t");
    await tabsOpen(count);
  }

  // Of more than ten tabs, the last ten come back. The footer says that.
  for (let count = before + 1; count <= 13; count++) {
    await press("Meta+t");
    await tabsOpen(count);
  }
  await others();
  await page
    .getByRole("dialog", { name: "Close 12 tabs, also in other projects?" })
    .waitFor();
  await press("Enter");
  await says("Closed 12 tabs. ⇧⌘T reopens the last 10, one at a time.");
  for (let count = 2; count <= 11; count++) {
    await press("Meta+Shift+t");
    await tabsOpen(count);
  }
  await press("Meta+Shift+t");
  await page.waitForTimeout(200);
  await tabsOpen(11);

  // A pane that closed in a split does not come back. The key says so.
  // A pane that is slow to start is not called a tab.
  await page.goto(origin + "/index.html?platform=mac#tabs");
  await focused(1);
  await desk("holdStep", "create");
  await press("Meta+d");
  await says("Opening a pane…");
  await desk("letGo", "create");
  await focused(2);
  await desk("idle", 2);
  await press("Meta+w");
  await focused(1);
  await press("Meta+Shift+t");
  await says("No closed tab to reopen. A closed pane does not come back.");
  assert.deepEqual((await desk("state")).groups, [1]);

  // Windows has no key for it. The menu of a tab has it.
  await page.goto(origin + "/index.html?platform=other#tabs");
  await focused(1);
  await press("Control+Shift+t");
  await focused(2);
  await desk("idle", 2);
  await press("Control+Shift+w");
  await says("Closed “Terminal 2”. Right-click a tab to reopen it.");
}
