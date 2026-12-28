import type { Locator, Page } from "playwright-core";
import assert from "node:assert/strict";

// Short cases for tabs and panes. Each one starts from a fresh window, so
// one case cannot hide behind the state that another left.
export async function panes(page: Page, origin: string) {
  const press = (keys: string) => page.keyboard.press(keys);
  const desk = () => page.evaluate(() => window.canopyDesk.state());
  const focused = (id: number) =>
    page
      .locator(`[data-pane="${id}"][data-focused=true] textarea:focus`)
      .waitFor({ state: "attached" });
  const tab = (index: number) => page.getByRole("tab").nth(index);
  const settle = () => page.waitForTimeout(250);
  // The shell stops running a program, so its pane closes with no question.
  const idle = (...ids: number[]) =>
    page.evaluate(
      (ids: number[]) =>
        ids.forEach((id: number) => window.canopyDesk.idle(id)),
      ids,
    );
  const end = (id: number) =>
    page.evaluate((id) => window.canopyDesk.end(id), id);
  const sessions = (count: number) =>
    page.waitForFunction(
      (count: number) => window.canopyDesk.state().sessions.length === count,
      count,
    );
  const alerts = () => page.locator("footer [role=alert]").allTextContents();
  const groups = (count: number) =>
    page.waitForFunction(
      (count: number) => window.canopyDesk.state().groups.length === count,
      count,
    );
  // The footer has its lit button only while one pane hides the others.
  const zoomed = (on: boolean) =>
    page
      .locator("footer button.zoom")
      .waitFor({ state: on ? "visible" : "detached" });
  // The pane that has the keyboard, or the element that took it.
  const where = () =>
    page.evaluate(() => {
      const active = document.activeElement;
      const pane = active!.closest("[data-pane]");
      return pane
        ? "pane " + (pane as HTMLElement).dataset.pane
        : active!.tagName;
    });
  const open = async () => {
    await page.goto(origin + "/index.html?platform=mac&titlebar=1#tabs");
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await focused(1);
  };
  // Tab 1 has the panes 1 and 2. Tab 2 has the pane 3 and is in view.
  const two = async () => {
    await open();
    await press("Meta+d");
    await focused(2);
    await press("Meta+t");
    await focused(3);
  };
  const typed = (id: number) =>
    page.evaluate((id) => window.canopyDesk.typed(id), id);
  const received = async (id: number, text: string) => {
    await page
      .waitForFunction(([id, text]) => window.canopyDesk.typed(id) === text, [
        id,
        text,
      ] as const)
      .catch(() => {});
    assert.equal(JSON.stringify(await typed(id)), JSON.stringify(text));
  };
  const hold = (step: string) =>
    page.evaluate((step) => window.canopyDesk.holdStep(step), step);
  const letGo = (step: string, fail?: boolean) =>
    page.evaluate(([step, fail]) => window.canopyDesk.letGo(step!, fail), [
      step,
      fail,
    ] as const);
  const output = (id: number, text: string) =>
    page.evaluate(([id, text]) => window.canopyDesk.output(id, text), [
      id,
      text,
    ] as const);
  // The webview answers Command+V with this event.
  const paste = (text: string) =>
    page.evaluate((text) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", text);
      document.activeElement!.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData,
          bubbles: true,
          cancelable: true,
        }),
      );
    }, text);
  const openWindows = async (clip: string) => {
    await page.goto(origin + "/index.html#tabs");
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await focused(1);
    await page.evaluate((clip) => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { readText: async () => clip },
      });
    }, clip);
  };
  const middle = async (index: number) => {
    const box = await tab(index).boundingBox();
    return { box, x: box!.x + 60, y: box!.y + box!.height / 2 };
  };

  // The answer to the question before a paste of two lines.
  const runLines = page
    .getByRole("dialog", { name: "Paste 2 lines?" })
    .getByRole("button", { name: "Paste", exact: true });

  const cases = {
    // The button can come up anywhere, also far from the tab.
    async "a tab let go of outside the strip stays where it was"() {
      await two();
      const { x, y } = await middle(1);
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y + 200);
      await page.mouse.up();
      const before = (await desk()).groups;
      await page.mouse.move(x, y);
      await page.mouse.move(x - 160, y, { steps: 6 });
      assert.equal(await page.locator(".tab[data-moving]").count(), 0);
      await page.mouse.down();
      await page.mouse.up();
      await settle();
      assert.deepEqual((await desk()).groups, before);
    },
    async "a quick drag that leaves the tab at once moves it"() {
      await two();
      const [first, second] = [await middle(0), await middle(1)];
      await page.mouse.move(second.box!.x + 20, second.y);
      await page.mouse.down();
      await page.mouse.move(second.box!.x - 40, second.y);
      await page.mouse.move(first.box!.x + 30, second.y, { steps: 5 });
      await page.mouse.up();
      await page.waitForFunction(
        () => window.canopyDesk.state().groups[0] === 3,
      );
    },
    // A hand that slides a little during a click still means a click.
    async "a click that slides a few pixels selects the tab"() {
      await two();
      const { x, y } = await middle(0);
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 8, y, { steps: 2 });
      await page.mouse.up();
      await focused(2);
      assert.equal(await tab(0).getAttribute("aria-selected"), "true");
      // On the tab in view, the terminal keeps the keyboard.
      await page.mouse.down();
      await page.mouse.move(x + 16, y, { steps: 2 });
      await page.mouse.move(x + 8, y, { steps: 2 });
      await page.mouse.up();
      await settle();
      assert.equal(await where(), "pane 2");
    },
    async "a tab moved with the keyboard stays in view"() {
      await open();
      for (let id = 2; id <= 14; id++) {
        await press("Meta+t");
        await focused(id);
      }
      for (let step = 0; step < 11; step++) {
        await press("Control+Shift+PageUp");
        await page.waitForFunction(
          (place) => window.canopyDesk.state().groups[place] === 14,
          12 - step,
        );
      }
      await settle();
      const list = await page
        .getByRole("tablist", { name: "Terminal tabs" })
        .boundingBox();
      const moved = await page.locator(".tab[data-current]").boundingBox();
      assert.ok(
        moved!.x >= list!.x - 1 &&
          moved!.x + moved!.width <= list!.x + list!.width + 1,
        `the tab is at ${moved!.x}, the strip starts at ${list!.x}`,
      );
    },
    // Pane 1 at the left, and pane 2 over pane 3 at the right.
    async "a closed pane gives the keyboard to the pane beside it"() {
      await open();
      await press("Meta+d");
      await focused(2);
      await press("Meta+Shift+d");
      await focused(3);
      await idle(3);
      await press("Meta+w");
      await focused(2);
    },
    async "a closed tab gives the keyboard to the pane that the next tab used last"() {
      await two();
      await idle(3);
      await press("Meta+w");
      await focused(2);
    },
    async "a split tab from before a relaunch shows the pane it used last"() {
      await open();
      const last = await page.evaluate(() => window.canopyDesk.restoreSplit());
      await tab(1).click();
      await focused(last);
    },
    async "a tab keeps its last pane when its first pane exits out of view"() {
      await open();
      await press("Meta+d");
      await focused(2);
      await press("Meta+d");
      await focused(3);
      await press("Meta+t");
      await focused(4);
      await end(1);
      await sessions(3);
      await press("Meta+1");
      await focused(3);
    },
    // A program that sees the same size before and after draws nothing again,
    // so a row that the terminal drops in between is gone for good.
    async "a pane that is shorter for a moment keeps the rows of a full-screen program"() {
      await open();
      const lines = page.locator('[data-pane="1"] .xterm-rows > div');
      const count = await lines.count();
      const draw = (row: number, text: string) => `\x1b[${row};1H${text}`;
      await output(
        1,
        "\x1b[?1049h" +
          draw(count - 3, "sent message") +
          draw(count, "last row") +
          draw(count - 2, "> "),
      );
      await lines.filter({ hasText: "last row" }).waitFor();
      const shown = () => lines.allTextContents();
      const resizes = () =>
        page.evaluate(
          () =>
            window.canopyFixture
              .inspect()
              .requests.filter((request) => request.kind === "resize").length,
        );
      const before = { rows: await shown(), resizes: await resizes() };
      await page.locator('[data-pane="1"] main').evaluate(async (node) => {
        const frame = () => new Promise(requestAnimationFrame);
        node.style.maxHeight = node.clientHeight - 60 + "px";
        await frame();
        await frame();
        node.style.maxHeight = "";
      });
      await settle();
      assert.deepEqual(
        { rows: await shown(), resizes: await resizes() },
        before,
      );
    },
    // A size that comes later moves the text under a person who scrolls first.
    async "a pane that comes back takes its new size at once"() {
      await open();
      const count = () =>
        page.locator('[data-pane="1"] .xterm-rows > div').count();
      const before = await count();
      await press("Meta+t");
      await focused(2);
      const size = page.viewportSize()!;
      try {
        await page.setViewportSize({ ...size, height: size!.height - 90 }!);
        await settle();
        const back = await tab(0).evaluate(async (node) => {
          (node as HTMLElement).click();
          for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
          return document.querySelector('[data-pane="1"] .xterm-rows')!
            .childElementCount;
        });
        await settle();
        assert.ok(back < before, `${back} rows, ${before} before`);
        assert.equal(back, await count());
      } finally {
        await page.setViewportSize(size!);
      }
    },
    // A click on a part of the window that takes no keyboard gives it back
    // to the terminal, so that typing is not lost.
    async "a pane that comes back with a new size on a busy page follows its output"() {
      await open();
      const rows = page.locator('[data-pane="1"] .xterm-rows');
      const lines = Array.from({ length: 80 }, (_, i) => `Line ${i}.`);
      await output(1, "\r\n" + lines.join("\r\n") + "\r\nCANOPY> ");
      await rows.filter({ hasText: "Line 79." }).waitFor();
      await press("Meta+t");
      await focused(2);
      await page.waitForFunction(() => window.canopyPage.inView(1) === false);
      // The requests of the first shell.
      const asked = () =>
        page.evaluate(() => window.canopyFixture.inspect().requests.length);
      const size = page.viewportSize()!;
      try {
        // The window gets a new size while the first pane is out of view.
        await page.setViewportSize({ ...size, height: size!.height - 90 }!);
        // From here the page is busy: it does not yet tell the terminal
        // that the pane is back, and it has no idle time.
        await page.evaluate(() => window.canopyPage.hold());
        const before = await asked();
        await press("Meta+Shift+BracketLeft");
        await focused(1);
        await page.waitForFunction(
          (before) =>
            window.canopyFixture
              .inspect()
              .requests.slice(before)
              .some((request) => request.kind === "resize"),
          before,
        );
        await output(1, "\r\nIt comes later\r\nCANOPY> ");
        // A read from the end of the output: the terminal has it all.
        await page.waitForFunction(() => {
          const { requests, sequence } = window.canopyFixture.inspect();
          const last = requests.at(-1);
          return last!.kind === "read" && last!.after === sequence;
        });
        await page.evaluate(() => window.canopyPage.letGo());
        await rows.filter({ hasText: "It comes later" }).waitFor();
      } finally {
        await page.evaluate(() => window.canopyPage.letGo());
        await page.setViewportSize(size!);
      }
    },
    async "the terminal keeps the keyboard after a click on an empty part"() {
      await two();
      await tab(0).click({ button: "right" });
      await page.getByRole("menu").waitFor();
      await page.mouse.click(900, 19);
      await page.getByRole("menu").waitFor({ state: "detached" });
      await focused(3);
      const footer = await page.locator(".workspace footer").boundingBox();
      await page.mouse.click(
        footer!.x + footer!.width / 2 + 50,
        footer!.y + footer!.height / 2,
      );
      await settle();
      assert.equal(await where(), "pane 3");
      await press("Meta+b");
      await focused(3);
      const side = await page.getByRole("navigation").boundingBox();
      await page.mouse.click(side!.x + 80, side!.y + side!.height - 30);
      await settle();
      assert.equal(await where(), "pane 3");
      await page.keyboard.type("typed");
      await page.waitForFunction(() => window.canopyDesk.typed(3) === "typed");
    },
    // Zoom belongs to its tab. It ends when another pane of the tab takes
    // the keyboard, and not when something else in the window changes.
    async "zoom stays when another tab closes, moves or is visited"() {
      await two();
      await press("Meta+t");
      await focused(4);
      await idle(3, 4);
      await press("Meta+1");
      await focused(2);
      await press("Meta+Shift+Enter");
      await zoomed(true);
      await tab(2).click({ button: "middle" });
      await groups(2);
      await settle();
      await zoomed(true);
      await press("Control+Shift+PageDown");
      await page.waitForFunction(
        () => window.canopyDesk.state().groups[0] === 3,
      );
      await settle();
      await zoomed(true);
      await press("Meta+1");
      await focused(3);
      await zoomed(false);
      await press("Meta+2");
      await focused(2);
      await zoomed(true);
      assert.equal(await page.locator("[data-pane]:visible").count(), 1);
      // Another pane of the tab ends it, and coming back does not zoom.
      await press("Meta+Shift+Enter");
      await zoomed(false);
      await press("Meta+Alt+ArrowLeft");
      await focused(1);
      await press("Meta+Alt+ArrowRight");
      await focused(2);
      await zoomed(false);
    },
    async "zoom and Find stay when a hidden pane of the tab exits"() {
      await open();
      await press("Meta+d");
      await focused(2);
      await press("Meta+d");
      await focused(3);
      await press("Meta+Shift+Enter");
      await zoomed(true);
      await press("Meta+f");
      await page.keyboard.type("needle");
      await end(1);
      await sessions(2);
      await settle();
      await zoomed(true);
      const find = page.locator('[data-pane="3"] .terminal-find');
      assert.equal(await find.isVisible(), true);
      assert.equal(
        await find.getByLabel("Find terminal").inputValue(),
        "needle",
      );
      // The field keeps the keyboard.
      await page.keyboard.type("s");
      assert.equal(
        await find.getByLabel("Find terminal").inputValue(),
        "needles",
      );
    },
    async "a double-click on a zoomed tab with work done behind it keeps the zoom"() {
      await two();
      await press("Meta+1");
      await focused(2);
      await press("Meta+Shift+Enter");
      await zoomed(true);
      await page.evaluate(() => window.canopyDesk.done(1));
      await page.locator('[role="tab"][aria-description*="Done"]').waitFor();
      await tab(0).dblclick();
      await page.getByRole("dialog", { name: "Rename tab" }).waitFor();
      await press("Escape");
      await focused(2);
      await zoomed(true);
    },
    async "the close question and Rename have one title and one answer button"() {
      await two();
      const look = async (title: string, answer: string) => {
        const dialog = page.getByRole("dialog", { name: title });
        await dialog.getByRole("heading", { name: title }).waitFor();
        const style = await dialog
          .getByRole("button", { name: answer })
          .evaluate((button) => {
            const { backgroundColor, fontWeight } = getComputedStyle(button);
            return { backgroundColor, fontWeight };
          });
        await press("Escape");
        await dialog.waitFor({ state: "detached" });
        return style;
      };
      await press("Meta+w");
      const close = await look("Close “Terminal 3”?", "Close tab");
      await tab(0).dblclick();
      assert.deepEqual(await look("Rename tab", "Rename"), close);
      assert.equal(close.fontWeight, "600");
    },
    // A shell can exit while a question or a menu about it is open.
    async "text typed on after a wrong Command+W does not close the pane"() {
      await open();
      await press("Meta+d");
      await focused(2);
      const question = page.getByRole("dialog");
      await press("Meta+w");
      await question.waitFor();
      await page.keyboard.type("Yes go on");
      await question
        .getByRole("button", { name: "Cancel" })
        .and(page.locator(":focus"))
        .waitFor();
      await press("Enter");
      await question.waitFor({ state: "detached" });
      await focused(2);
      assert.deepEqual((await desk()).sessions.length, 2);
      assert.equal(await typed(2), "");
      // Enter and a space still answer the question.
      await press("Meta+w");
      await question.waitFor();
      await press("Space");
      await sessions(1);
    },
    async "a close question goes when its tab has gone"() {
      await two();
      await press("Meta+w");
      await page.getByRole("dialog").waitFor();
      await end(3);
      await groups(1);
      await page.getByRole("dialog").waitFor({ state: "detached" });
      await focused(2);
      assert.deepEqual(await alerts(), []);
      // The same for one pane of a split.
      await press("Meta+w");
      await page.getByRole("dialog").waitFor();
      await end(2);
      await sessions(1);
      await page.getByRole("dialog").waitFor({ state: "detached" });
      await focused(1);
      assert.deepEqual(await alerts(), []);
    },
    async "the menu of a tab still works after the first pane of the tab exits"() {
      await two();
      await tab(0).click({ button: "right" });
      const rename = page.getByRole("menuitem", { name: "Rename tab…" });
      await rename.waitFor();
      await end(1);
      await sessions(2);
      await rename.click();
      await page.getByRole("dialog", { name: "Rename tab" }).waitFor();
      await page.keyboard.type("left");
      await press("Enter");
      await page.getByRole("tab", { name: "left" }).waitFor();
    },
    async "Command+N opens a window from a window with no terminal"() {
      await open();
      await end(1);
      await page.getByText("No tabs in this window").waitFor();
      await press("Meta+n");
      await page.waitForFunction(() => window.canopyDesk.away().length === 1);
    },
    async "a tab at the end of the strip stays there with no error"() {
      await two();
      await press("Control+Shift+PageDown");
      await settle();
      assert.deepEqual(await alerts(), []);
      assert.deepEqual(
        (await desk()).groups.map((tab) => typeof tab),
        ["object", "number"],
      );
      await press("Meta+1");
      await focused(2);
      await press("Control+Shift+PageUp");
      await settle();
      assert.deepEqual(await alerts(), []);
    },
    // Close other tabs takes a step for each tab. A key pressed between
    // two steps starts its own change, and the closes wait for it.
    async "Close other tabs closes them all while a new tab opens"() {
      await open();
      for (const id of [2, 3, 4, 5]) {
        await press("Meta+t");
        await focused(id);
      }
      await idle(1, 2, 3, 4, 5);
      const hold = (step: string) =>
        page.evaluate((step) => window.canopyDesk.holdStep(step), step);
      const letGo = (step: string) =>
        page.evaluate((step) => window.canopyDesk.letGo(step), step);
      await tab(4).click({ button: "right" });
      await hold("remember");
      await page.getByRole("menuitem", { name: "Close other tabs" }).click();
      await hold("create");
      await press("Meta+t");
      await letGo("remember");
      await settle();
      await letGo("create");
      await page.waitForFunction(
        () => window.canopyDesk.state().groups.join() === "5,6",
      );
      assert.deepEqual(await alerts(), []);
    },
    async "a tab whose release was lost comes down"() {
      await two();
      const { x, y } = await middle(1);
      const lifted = page.locator(".tab[data-moving]");
      // The pointer says that no button is down.
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 30, y, { steps: 3 });
      await lifted.waitFor();
      await tab(1).dispatchEvent("pointermove", {
        bubbles: true,
        buttons: 0,
        clientX: x - 40,
        clientY: y,
      });
      await lifted.waitFor({ state: "detached" });
      await page.mouse.up();
      // The tab no longer hears the pointer.
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 30, y, { steps: 3 });
      await lifted.waitFor();
      // A browser says that the capture went with the next move.
      await tab(1).evaluate((tab) => tab.releasePointerCapture(1));
      await page.mouse.move(x - 31, y);
      await lifted.waitFor({ state: "detached" });
      await page.mouse.up();
      assert.deepEqual((await desk()).groups.length, 2);
    },
    async "a zoomed pane that moves to another tab shows the panes of that tab"() {
      await two();
      await press("Meta+1");
      await focused(2);
      await press("Meta+Shift+Enter");
      await zoomed(true);
      await page.getByRole("button", { name: "Pane actions" }).click();
      await page.getByRole("menuitem", { name: /^Move to “.+”$/ }).click();
      await page.waitForFunction(
        () => typeof window.canopyDesk.state().groups[1] === "object",
      );
      await focused(2);
      await zoomed(false);
      assert.equal(await page.locator("[data-pane]:visible").count(), 2);
    },
    async "a pane that exits while the divider has the keyboard gives it to the terminal"() {
      await open();
      await press("Meta+d");
      await focused(2);
      await page.locator(".split-divider").focus();
      await end(1);
      await sessions(1);
      await focused(2);
      await page.keyboard.type("typed");
      await page.waitForFunction(() => window.canopyDesk.typed(2) === "typed");
    },
    async "a double-click on a divider makes the panes equal"() {
      await open();
      await press("Meta+d");
      await focused(2);
      const divider = page.locator(".split-divider");
      const middle = async () => {
        const box = (await divider.boundingBox())!;
        return [box!.x + box!.width / 2, box!.y + box!.height / 2];
      };
      const equal = await middle();
      await page.mouse.move(...(equal as [number, number]));
      await page.mouse.down();
      await page.mouse.move(equal[0] - 120, equal[1], { steps: 4 });
      await page.mouse.up();
      const dragged = await middle();
      assert.equal(dragged[0], equal[0] - 120);
      await page.mouse.dblclick(...(dragged as [number, number]));
      assert.deepEqual(await middle(), equal);
      await focused(2);
    },
    async "the close question counts the tabs that are left"() {
      await open();
      for (const id of [2, 3, 4]) {
        await press("Meta+t");
        await focused(id);
      }
      await tab(3).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Close other tabs" }).click();
      const question = page.getByRole("dialog");
      await question.getByText("Close 3 tabs?").waitFor();
      await end(1);
      await question.getByText("Close 2 tabs?").waitFor();
      await end(2);
      await question.getByText("Close “Terminal 3”?").waitFor();
      await press("Escape");
      await focused(4);
    },
    // The tabs are off while a move is on its way, so the click that ends
    // a drag does not come. The next click can be one from the keyboard.
    async "Enter on a tab selects it after a drag moved a tab"() {
      await two();
      const { x, y } = await middle(0);
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 200, y, { steps: 6 });
      await page.mouse.up();
      await page.waitForFunction(
        () => typeof window.canopyDesk.state().groups[1] === "object",
      );
      await focused(3);
      await tab(1).focus();
      await press("Enter");
      await focused(2);
    },
    // The shell of a new tab or split takes a moment to start. What a
    // person does in that time is for the new pane.
    async "keys and a paste wait for the pane that opens"() {
      for (const chord of ["Meta+t", "Meta+d"]) {
        await open();
        await hold("create");
        await press(chord);
        await page.keyboard.type("ab");
        await paste("c\nd");
        await press("Alt+ArrowLeft");
        await press("Enter");
        await letGo("create");
        await runLines.click();
        await focused(2);
        await page.keyboard.type("e");
        await received(2, "abc\rd\x1bb\re");
        assert.equal(await typed(1), "", chord);
      }
    },
    async "keys and a paste wait for the first tab of an empty window"() {
      await open();
      await idle(1);
      await press("Meta+w");
      await page.getByText("No tabs in this window").waitFor();
      await hold("create");
      await press("Meta+t");
      await page.keyboard.type("ab");
      await letGo("create");
      await focused(2);
      await received(2, "ab");
    },
    async "on Windows, keys and a paste wait for the pane that opens"() {
      await openWindows("c\nd");
      await hold("create");
      await press("Control+Shift+t");
      await page.keyboard.type("ab");
      await press("Control+Shift+v");
      await page.keyboard.type("e");
      await letGo("create");
      await runLines.click();
      await focused(2);
      await received(2, "abc\rde");
      assert.equal(await typed(1), "");
    },
    // The modes of the program come with its screen. The program asked what
    // the terminal is before this view, and had its answer then.
    async "input waits until the screen of a new pane is drawn"() {
      await open();
      await hold("read");
      await press("Meta+t");
      await focused(2);
      await page.keyboard.type("ab");
      await paste("c\nd");
      await page.keyboard.type("e");
      await output(2, "\x1b[?2004h\x1b[c");
      await letGo("read");
      await received(2, "ab\x1b[200~c\rd\x1b[201~e");
    },
    async "keys for a pane that does not come go to no other pane"() {
      await open();
      await hold("create");
      await press("Meta+t");
      await page.keyboard.type("ab");
      await letGo("create", true);
      await page.getByText("Could not open a new tab. Try again.").waitFor();
      await focused(1);
      await page.keyboard.type("x");
      await received(1, "x");
      // This one closes before its screen is drawn.
      await hold("read");
      await press("Meta+t");
      await focused(2);
      await page.keyboard.type("ab");
      await idle(2);
      await press("Meta+w");
      await focused(1);
      await letGo("read");
      await page.keyboard.type("y");
      await received(1, "xy");
    },
    async "keys after a close go to the next pane, and keys after an exit to none"() {
      await two();
      await idle(3);
      await hold("close");
      await press("Meta+w");
      await page.keyboard.type("ab");
      await letGo("close");
      await focused(2);
      await received(2, "ab");
      await hold("close");
      await end(2);
      await page.locator(".type-ahead").waitFor({ state: "attached" });
      await page.keyboard.type("cd");
      await letGo("close");
      await focused(1);
      await page.keyboard.type("x");
      await received(1, "x");
    },
    // A pane out of view that exits closes first, and the new tab waits.
    async "keys wait for a new tab while a hidden pane goes away"() {
      await two();
      await hold("close");
      await end(1);
      await page.waitForFunction(() =>
        window.canopyDesk.state().sessions.some((s) => s.id === 1 && s.ended),
      );
      await page.waitForFunction(() => window.canopyDesk.waits("close"));
      await press("Meta+t");
      await page.keyboard.type("ab");
      await letGo("close");
      await focused(4);
      await received(4, "ab");
      assert.equal(await typed(3), "");
    },
    // A command waits as text does. What comes before it is for the pane of
    // the change that is on its way, and what comes after it is for the pane
    // that has the keyboard then.
    async "a command pressed while a pane opens runs after it, in order"() {
      await open();
      await press("Meta+t");
      await focused(2);
      await hold("create");
      await press("Meta+d");
      await page.keyboard.type("a");
      await press("Meta+1");
      await page.keyboard.type("ls\n");
      await letGo("create");
      await focused(1);
      await received(1, "ls\r");
      await received(3, "a");
      assert.equal(await typed(2), "");
    },
    async "two quick Command+T open two tabs"() {
      await open();
      await hold("create");
      await press("Meta+t");
      await press("Meta+t");
      await page.keyboard.type("ab");
      await letGo("create");
      await focused(3);
      await received(3, "ab");
      assert.equal((await desk()).groups.join(), "1,2,3");
      assert.equal(await typed(2), "");
    },
    async "a command that cannot run leaves the text after it"() {
      await open();
      await hold("create");
      await press("Meta+d");
      // A start that takes long has room for many of them.
      for (let n = 0; n < 60; n++) await press("Meta+5");
      await page.keyboard.type("ab");
      await letGo("create");
      await focused(2);
      await received(2, "ab");
      // With one pane there is no pane to the left, and the program has the key.
      await openWindows("");
      await hold("create");
      await press("Control+Shift+t");
      await press("Alt+ArrowLeft");
      await page.keyboard.type("a");
      await letGo("create");
      await focused(2);
      await received(2, "\x1b[1;3Da");
    },
    async "many commands that change the window run after one start, with no error"() {
      await open();
      const errors: string[] = [];
      const note = (error: Error) => errors.push(error.message);
      page.on("pageerror", note);
      try {
        await hold("create");
        await press("Meta+t");
        // Each one shows or hides the sidebar, in the same render as its key.
        for (let n = 0; n < 60; n++) await press("Meta+b");
        await page.keyboard.type("ab");
        await letGo("create");
        await focused(2);
        await received(2, "ab");
        assert.deepEqual(errors, []);
      } finally {
        page.off("pageerror", note);
      }
    },
    async "a key held down during a start is one command"() {
      await open();
      await hold("create");
      await press("Meta+d");
      await page.keyboard.down("Meta");
      // The second and third are the repeats of a key that stays down.
      for (let n = 0; n < 3; n++) await page.keyboard.down("t");
      await page.keyboard.up("t");
      await page.keyboard.up("Meta");
      await page.keyboard.type("ab");
      await letGo("create");
      await focused(3);
      await received(3, "ab");
      const { sessions, groups } = await desk();
      assert.deepEqual([sessions.length, groups.length], [3, 2]);
    },
    async "text after a close that waits is for the pane that stays"() {
      await open();
      await idle(2);
      await hold("create");
      await hold("busy");
      await press("Meta+t");
      await press("Meta+w");
      await page.keyboard.type("a");
      await letGo("create");
      await page.waitForFunction(() => window.canopyDesk.waits("busy"));
      await page.keyboard.type("b");
      await letGo("busy");
      await focused(1);
      await received(1, "ab");
      assert.equal((await desk()).groups.join(), "1");
    },
    async "text typed right after Command+W is for the pane that stays"() {
      await open();
      await press("Meta+t");
      await focused(2);
      await idle(2);
      await hold("busy");
      await press("Meta+w");
      await page.waitForFunction(() => window.canopyDesk.waits("busy"));
      await page.keyboard.type("ab");
      await letGo("busy");
      await focused(1);
      await received(1, "ab");
      // A shell that runs a program asks first, and the text goes nowhere.
      await press("Meta+t");
      await focused(3);
      await hold("busy");
      await press("Meta+w");
      await page.waitForFunction(() => window.canopyDesk.waits("busy"));
      await page.keyboard.type("cd");
      await letGo("busy");
      await page.getByRole("dialog").waitFor();
      await press("Escape");
      await focused(3);
      await page.keyboard.type("e");
      await received(3, "e");
      assert.equal(await typed(1), "ab");
    },
    async "text behind a second Command+W reaches its pane while a check does not answer"() {
      await open();
      await hold("busy");
      await press("Meta+w");
      await page.waitForFunction(() => window.canopyDesk.waits("busy"));
      await page.locator(".type-ahead").waitFor({ state: "detached" });
      await focused(1);
      await hold("create");
      await press("Meta+t");
      await press("Meta+w");
      await page.keyboard.type("a");
      await letGo("create");
      await focused(2);
      await received(2, "a");
      await letGo("busy");
    },
    async "text after a close whose check does not answer is let go"() {
      await open();
      await hold("create");
      await hold("busy");
      await press("Meta+t");
      await press("Meta+w");
      await page.keyboard.type("a");
      await letGo("create");
      await page.waitForFunction(() => window.canopyDesk.waits("busy"));
      // The check has two seconds. Then the pane that is there has the keys.
      await focused(2);
      await received(2, "a");
      assert.equal(await page.getByRole("tab").first().isDisabled(), false);
      await letGo("busy");
    },
    async "text after a command that opens a box or Find goes to no shell"() {
      for (const [chord, box] of [
        ["Meta+w", page.getByRole("dialog")],
        ["Meta+Comma", page.getByRole("dialog", { name: "Settings" })],
        ["Meta+f", page.locator('[data-pane="2"] .terminal-find input')],
      ] as const) {
        await open();
        await hold("create");
        await press("Meta+t");
        await press(chord);
        await page.keyboard.type("ls\n");
        await letGo("create");
        await box.waitFor();
        await press("Escape");
        await focused(2);
        await page.keyboard.type("x");
        await received(2, "x");
        assert.equal(await typed(1), "", chord);
      }
    },
    async "text after Command+F during a start goes into the Find field"() {
      await open();
      await hold("create");
      await press("Meta+t");
      await press("Meta+f");
      // The arrow and Enter are not text for a field.
      // Backspace takes back the character before it.
      await page.keyboard.type("cat");
      await press("Backspace");
      await page.keyboard.type("n");
      await press("ArrowUp");
      await paste("op");
      await page.keyboard.type("y\n");
      await letGo("create");
      const find = page.locator('[data-pane="2"] .terminal-find');
      await find.locator("input").waitFor();
      await page
        .waitForFunction(
          () =>
            (document.activeElement as HTMLInputElement)!.value === "canopy",
        )
        .catch(() => {});
      assert.equal(await find.locator("input").inputValue(), "canopy");
      // The search ran on the prompt of the new pane.
      await find.locator("span").filter({ hasText: "1 of 1" }).waitFor();
      assert.equal(await typed(2), "");
      assert.equal(await typed(1), "");
    },
    async "a paste after Command+F during a start keeps its words apart"() {
      await open();
      await hold("create");
      await press("Meta+t");
      await press("Meta+f");
      await paste("two\nwords");
      await letGo("create");
      const field = page.locator('[data-pane="2"] .terminal-find input');
      await field.waitFor();
      await page
        .waitForFunction(
          () =>
            (document.activeElement as HTMLInputElement)!.value === "two words",
        )
        .catch(() => {});
      assert.equal(await field.inputValue(), "two words");
      assert.equal(await typed(2), "");
    },
    async "on Windows, a paste after Find during a start goes into its field"() {
      await openWindows("two\nwords");
      await hold("create");
      await press("Control+Shift+t");
      await press("Control+Shift+f");
      await page.keyboard.type("my ");
      await press("Control+Shift+v");
      // The text after the paste stays after it.
      await page.keyboard.type("!");
      await letGo("create");
      const field = page.locator('[data-pane="2"] .terminal-find input');
      await field.waitFor();
      await page
        .waitForFunction(
          () =>
            (document.activeElement as HTMLInputElement)!.value ===
            "my two words!",
        )
        .catch(() => {});
      assert.equal(await field.inputValue(), "my two words!");
      assert.equal(await typed(2), "");
    },
    async "Command+T after the last tab closes opens the next one"() {
      await open();
      await idle(1);
      await hold("close");
      await press("Meta+w");
      await page.keyboard.type("ab");
      await press("Meta+t");
      await page.keyboard.type("cd");
      await letGo("close");
      await focused(2);
      await received(2, "cd");
    },
    // The person closes a pane that is gone by then, or one that never came.
    async "a close for a pane that went or did not come closes no other"() {
      await two();
      await idle(1, 2, 3);
      await hold("close");
      await end(3);
      await page.locator(".type-ahead").waitFor({ state: "attached" });
      await page.keyboard.type("ab");
      await press("Meta+w");
      await page.keyboard.type("c");
      await letGo("close");
      await focused(2);
      await received(2, "c");
      assert.equal(await typed(1), "");
      await hold("create");
      await press("Meta+t");
      await page.keyboard.type("ab");
      await press("Meta+w");
      await page.keyboard.type("d");
      await letGo("create", true);
      await focused(2);
      await received(2, "cd");
      assert.equal((await desk()).sessions.length, 2);
      // Close tab is such a close too.
      await hold("create");
      await press("Meta+t");
      await press("Meta+Alt+w");
      await page.keyboard.type("e");
      await letGo("create", true);
      await focused(2);
      await received(2, "cde");
      assert.equal((await desk()).sessions.length, 2);
    },
    async "keys and commands after Command+N stay out of this window"() {
      await open();
      await hold("create");
      await press("Meta+n");
      await page.keyboard.type("ab");
      await press("Meta+t");
      await page.keyboard.type("cd");
      await letGo("create");
      await page.waitForFunction(() => window.canopyDesk.away().length === 1);
      await focused(1);
      await page.keyboard.type("x");
      await received(1, "x");
      assert.equal((await desk()).groups.join(), "1");
    },
    async "a new tab waits until a dragged tab is in its place"() {
      await open();
      for (const id of [2, 3]) {
        await press("Meta+t");
        await focused(id);
      }
      const [first, last] = [await middle(0), await middle(2)];
      await hold("reorder");
      await page.mouse.move(first.x, first.y);
      await page.mouse.down();
      await page.mouse.move(last.x + 20, last.y, { steps: 6 });
      await page.mouse.up();
      await page.waitForFunction(() => window.canopyDesk.waits("reorder"));
      await press("Meta+t");
      await page.keyboard.type("ab");
      await letGo("reorder");
      await focused(4);
      await received(4, "ab");
      assert.equal((await desk()).groups.join(), "2,3,1,4");
    },
    async "text typed while several tabs close is for the tab that stays"() {
      await open();
      for (const id of [2, 3]) {
        await press("Meta+t");
        await focused(id);
      }
      await idle(1, 2, 3);
      await tab(0).click({ button: "right" });
      await hold("remember");
      await page.getByRole("menuitem", { name: "Close other tabs" }).click();
      await page.waitForFunction(() => window.canopyDesk.waits("remember"));
      await page.keyboard.type("a");
      await hold("close");
      await letGo("remember");
      await page.waitForFunction(() => window.canopyDesk.waits("close"));
      await page.keyboard.type("b");
      // The next tab waits between two closes.
      await hold("remember");
      await letGo("close");
      await page.waitForFunction(() => window.canopyDesk.waits("remember"));
      await settle();
      await page.keyboard.type("c");
      assert.equal(await typed(3), "");
      await letGo("remember");
      await focused(1);
      await received(1, "abc");
    },
    // The program chose what the arrows send and where its text is.
    async "a key that waited arrives as the same key typed into the pane"() {
      await open();
      await press("Meta+t");
      await focused(2);
      const lines = Array.from({ length: 80 }, (_, i) => `row ${i}`);
      await output(2, "\x1b[?1h" + lines.join("\r\n"));
      const rows = page.locator('[data-pane="2"] .xterm-rows');
      await rows.filter({ hasText: "row 79" }).waitFor();
      const keys = ["ArrowUp", "ArrowLeft", "Home", "End", "Shift+ArrowUp"];
      for (const key of keys) await press(key);
      const once = "\x1bOA\x1bOD\x1bOH\x1bOF\x1b[1;2A";
      await received(2, once);
      await press("Meta+Home");
      await rows.filter({ hasText: "row 0" }).waitFor();
      await press("Meta+1");
      await focused(1);
      await hold("select");
      await press("Meta+2");
      for (const key of keys) await press(key);
      await letGo("select");
      await focused(2);
      await received(2, once + once);
      await rows.filter({ hasText: "row 79" }).waitFor();
      // This program did not choose, and gets the plain form.
      await hold("select");
      await press("Meta+1");
      await press("ArrowUp");
      await letGo("select");
      await focused(1);
      await received(1, "\x1b[A");
    },
    async "pasted text cannot end its own bracket"() {
      const evil = "a\x1b[201~echo owned\n";
      const whole = "\x1b[200~a [201~echo owned\r\x1b[201~";
      await open();
      await press("Meta+t");
      await focused(2);
      await output(2, "\x1b[?2004h$ ");
      await page
        .locator('[data-pane="2"] .xterm-rows')
        .filter({ hasText: "$" })
        .waitFor();
      await paste(evil);
      await received(2, whole);
      await page.evaluate(() =>
        window.canopyDesk.drop(["/tmp/a\x1b[201~b"], 400, 300),
      );
      await received(2, whole + "\x1b[200~/tmp/a\\ \\[201\\~b \x1b[201~");
      await openWindows(evil);
      await press("Control+Shift+t");
      await focused(2);
      await output(2, "\x1b[?2004h$ ");
      await page
        .locator('[data-pane="2"] .xterm-rows')
        .filter({ hasText: "$" })
        .waitFor();
      await press("Control+Shift+v");
      await received(2, whole);
    },
    // The row that a clear keeps is the prompt, or its last row, or a part
    // of the output of a program that still runs.
    async "after a clear the prompt keys still reach the prompt that stayed"() {
      const ready = "\r\n\x1b]133;A\x07";
      const rows = page.locator('[data-pane="2"] .xterm-rows');
      const shows = (text: string) => rows.filter({ hasText: text }).waitFor();
      const lines = (name: string) =>
        Array.from({ length: 60 }, (_, i) => `${name} ${i}`).join("\r\n");
      const run = (name: string) => name + "\r\n\x1b]133;C\x07" + lines(name);
      const top = (text: string) =>
        page.waitForFunction(
          (text: string) =>
            document
              .querySelector('[data-pane="2"] .xterm-rows')!
              .firstElementChild!.textContent.trim() === text,
          text,
        );
      for (const [prompt, stayed] of [
        ["$ ", "$ two"],
        ["folder\r\n$ ", "$ two"],
      ]) {
        await open();
        await press("Meta+t");
        await focused(2);
        await output(2, ready + prompt + run("one") + ready + prompt);
        await shows("one 59");
        await press("Meta+k");
        await rows.filter({ hasNotText: "one 59" }).waitFor();
        await output(2, run("two") + ready + prompt);
        await shows("two 59");
        await press("Meta+ArrowUp");
        await top(stayed);
        await press("Meta+ArrowDown");
        await shows("two 59");
        // This time the program still runs.
        await output(2, "three\r\n\x1b]133;C\x07" + lines("three"));
        await shows("three 59");
        await press("Meta+k");
        await rows.filter({ hasNotText: "three 58" }).waitFor();
        await output(2, "\r\n" + lines("more") + ready + "$ ");
        await shows("more 59");
        await press("Meta+ArrowUp");
        await settle();
        await shows("more 59");
      }
    },
    async "every surface draws the same focus ring"() {
      await two();
      const ring = (control: Locator) =>
        control.evaluate((node: Element) => {
          const style = getComputedStyle(node);
          return [
            document.activeElement === node,
            style.outlineStyle,
            style.outlineColor,
            style.outlineWidth,
            style.outlineOffset,
          ].join(" ");
        });
      await press("Meta+w");
      const question = page.getByRole("dialog");
      const close = await ring(
        question.getByRole("button", { name: "Close tab" }),
      );
      await press("Escape");
      await focused(3);
      await tab(1).dblclick();
      const rename = await ring(question.getByRole("textbox"));
      await press("Escape");
      await focused(3);
      await press("Meta+f");
      const find = await ring(page.getByRole("textbox", { name: /find/i }));
      await press("Escape");
      await focused(3);
      await press("Meta+Comma");
      const settings = await ring(
        question.getByRole("button", { name: "Close" }),
      );
      assert.match(close, /^true solid .+ 2px 2px$/);
      assert.deepEqual([rename, find, settings], [close, close, close]);
    },
    async "controls have one corner radius and floating boxes another"() {
      await two();
      const radius = (node: Locator) =>
        node.evaluate((n) => getComputedStyle(n).borderTopLeftRadius);
      const dialog = page.getByRole("dialog");
      const controls = [
        await radius(page.getByRole("button", { name: "Settings" })),
        await radius(tab(1)),
      ];
      await press("Meta+w");
      controls.push(
        await radius(dialog.getByRole("button", { name: "Close tab" })),
      );
      await press("Escape");
      await focused(3);
      await tab(1).dblclick();
      controls.push(await radius(dialog.getByRole("textbox")));
      await press("Escape");
      await focused(3);
      await press("Meta+f");
      const field = page.getByRole("textbox", { name: /find/i });
      controls.push(await radius(field));
      const boxes = [
        await radius(page.locator(".terminal-find:not([hidden])")),
      ];
      await press("Escape");
      await focused(3);
      await tab(1).click({ button: "right" });
      boxes.push(await radius(page.getByRole("menu")));
      await press("Escape");
      await press("Meta+Comma");
      // WebKit draws a select as the system does, with its own corners.
      controls.push(
        await radius(dialog.getByRole("button", { name: "Close" })),
      );
      assert.deepEqual([...new Set(controls)], ["6px"], controls.join(" "));
      assert.deepEqual([...new Set(boxes)], ["8px"], boxes.join(" "));
    },
    async "an edge fades where panes are out of view"() {
      await open();
      const size = page.viewportSize()!;
      await page.setViewportSize({ width: 640, height: 480 });
      try {
        // The sides that fade, and how far the pane with the keys is from
        // each side of the pane area.
        const look = () =>
          page.evaluate(() => {
            const box = document.querySelector(".splits");
            const area = box!.getBoundingClientRect();
            const pane = document
              .querySelector('[data-pane][data-focused="true"]')!
              .getBoundingClientRect();
            return {
              fades: getComputedStyle(box!).maskImage !== "none",
              more: (box as HTMLElement)!.dataset.more ?? "",
              left: Math.round(pane.left - area.left),
              right: Math.round(area.right - pane.right),
            };
          });
        const shows = (more: string) =>
          page.waitForFunction(
            (more) =>
              ((document.querySelector(".splits") as HTMLElement)!.dataset
                .more ?? "") === more,
            more,
          );
        for (const id of [2, 3]) {
          await press("Meta+d");
          await focused(id);
        }
        assert.equal((await look()).fades, false, "three panes fit");
        for (const id of [4, 5, 6]) {
          await press("Meta+d");
          await focused(id);
        }
        await shows("left");
        assert.equal((await look()).fades, true);
        for (const id of [5, 4, 3]) {
          await press("Meta+Alt+ArrowLeft");
          await focused(id);
        }
        await shows("left right");
        const middle = await look();
        assert(
          middle.left >= 24 && middle.right >= 24,
          "the pane with the keys is clear of the fade: " +
            JSON.stringify(middle),
        );
        for (const id of [2, 1]) {
          await press("Meta+Alt+ArrowLeft");
          await focused(id);
        }
        await shows("right");
        await page.setViewportSize({ width: 1120, height: 480 });
        await shows("");
        assert.equal((await look()).fades, false, "all panes fit");
      } finally {
        await page.setViewportSize(size!);
      }
    },
    async "an error has one colour in the footer and in Settings"() {
      await two();
      await page.evaluate(() => window.canopyDesk.failMoves(true));
      await press("Meta+n");
      const footer = page.locator("footer [role=alert]");
      await footer.waitFor();
      // Settings at their defaults are removed, so both calls must fail.
      await page.evaluate(() => {
        Storage.prototype.setItem = Storage.prototype.removeItem = () => {
          throw new Error("The storage is full");
        };
      });
      await press("Meta+Comma");
      const dialog = page.getByRole("dialog", { name: "Settings" });
      const color = (node: Locator) =>
        node.evaluate((n) => getComputedStyle(n).color);
      const seen = [];
      for (const theme of ["Light", "Dark"]) {
        await dialog.getByRole("radio", { name: theme, exact: true }).check();
        const settings = await color(dialog.getByRole("alert"));
        assert.equal(await color(footer), settings, theme);
        seen.push(settings);
      }
      assert.notEqual(seen[0], seen[1]);
    },
  };
  for (const [name, run] of Object.entries(cases)) {
    try {
      await run();
    } catch (error) {
      (error as Error).message = `${name}: ${(error as Error).message}`;
      throw error;
    }
  }
  console.log("Browser passed tab and pane cases from a fresh window");
}
