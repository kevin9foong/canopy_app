import assert from "node:assert/strict";

// Short cases for tabs and panes. Each one starts from a fresh window, so
// one case cannot hide behind the state that another left.
export async function panes(page, origin) {
  const press = (keys) => page.keyboard.press(keys);
  const desk = () => page.evaluate(() => window.canopyDesk.state());
  const focused = (id) =>
    page
      .locator(`[data-pane="${id}"][data-focused=true] textarea:focus`)
      .waitFor({ state: "attached" });
  const tab = (index) => page.getByRole("tab").nth(index);
  const settle = () => page.waitForTimeout(250);
  // The shell stops running a program, so its pane closes with no question.
  const idle = (...ids) =>
    page.evaluate(
      (ids) => ids.forEach((id) => window.canopyDesk.idle(id)),
      ids,
    );
  const end = (id) => page.evaluate((id) => window.canopyDesk.end(id), id);
  const sessions = (count) =>
    page.waitForFunction(
      (count) => window.canopyDesk.state().sessions.length === count,
      count,
    );
  const alerts = () => page.locator("footer [role=alert]").allTextContents();
  const groups = (count) =>
    page.waitForFunction(
      (count) => window.canopyDesk.state().groups.length === count,
      count,
    );
  // The footer has its lit button only while one pane hides the others.
  const zoomed = (on) =>
    page
      .locator("footer button.zoom")
      .waitFor({ state: on ? "visible" : "detached" });
  // The pane that has the keyboard, or the element that took it.
  const where = () =>
    page.evaluate(() => {
      const active = document.activeElement;
      const pane = active.closest("[data-pane]");
      return pane ? "pane " + pane.dataset.pane : active.tagName;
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
  const middle = async (index) => {
    const box = await tab(index).boundingBox();
    return { box, x: box.x + 60, y: box.y + box.height / 2 };
  };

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
      await page.mouse.move(second.box.x + 20, second.y);
      await page.mouse.down();
      await page.mouse.move(second.box.x - 40, second.y);
      await page.mouse.move(first.box.x + 30, second.y, { steps: 5 });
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
        moved.x >= list.x - 1 &&
          moved.x + moved.width <= list.x + list.width + 1,
        `the tab is at ${moved.x}, the strip starts at ${list.x}`,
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
    // A click on a part of the window that takes no keyboard gives it back
    // to the terminal, so that typing is not lost.
    async "the terminal keeps the keyboard after a click on an empty part"() {
      await two();
      await tab(0).click({ button: "right" });
      await page.getByRole("menu").waitFor();
      await page.mouse.click(900, 19);
      await page.getByRole("menu").waitFor({ state: "detached" });
      await focused(3);
      const footer = await page.locator(".workspace footer").boundingBox();
      await page.mouse.click(
        footer.x + footer.width / 2 + 50,
        footer.y + footer.height / 2,
      );
      await settle();
      assert.equal(await where(), "pane 3");
      await press("Meta+b");
      await focused(3);
      const side = await page.getByRole("navigation").boundingBox();
      await page.mouse.click(side.x + 80, side.y + side.height - 30);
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
    async "a double-click on a zoomed tab with new output behind it keeps the zoom"() {
      await two();
      await press("Meta+1");
      await focused(2);
      await press("Meta+Shift+Enter");
      await zoomed(true);
      await page.evaluate(() => window.canopyDesk.unread(1));
      await page
        .locator('[role="tab"][aria-description*="New output"]')
        .waitFor();
      await tab(0).dblclick();
      await page.getByRole("dialog", { name: "Rename tab" }).waitFor();
      await press("Escape");
      await focused(2);
      await zoomed(true);
    },
    async "the close question and Rename have one title and one answer button"() {
      await two();
      const look = async (title, answer) => {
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
      const close = await look("Close Terminal 3?", "End session");
      await tab(0).dblclick();
      assert.deepEqual(await look("Rename tab", "Rename"), close);
      assert.equal(close.fontWeight, "600");
    },
    // A shell can exit while a question or a menu about it is open.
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
      const hold = (step) =>
        page.evaluate((step) => window.canopyDesk.holdStep(step), step);
      const letGo = (step) =>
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
      await question.getByText("Close Terminal 3?").waitFor();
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
    async "every surface draws the same focus ring"() {
      await two();
      const ring = (control) =>
        control.evaluate((node) => {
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
        question.getByRole("button", { name: "End session" }),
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
      const radius = (node) =>
        node.evaluate((n) => getComputedStyle(n).borderTopLeftRadius);
      const dialog = page.getByRole("dialog");
      const controls = [
        await radius(page.getByRole("button", { name: "Settings" })),
        await radius(tab(1)),
      ];
      await press("Meta+w");
      controls.push(
        await radius(dialog.getByRole("button", { name: "End session" })),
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
      const color = (node) => node.evaluate((n) => getComputedStyle(n).color);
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
      error.message = `${name}: ${error.message}`;
      throw error;
    }
  }
  console.log("Browser passed tab and pane cases from a fresh window");
}
