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
