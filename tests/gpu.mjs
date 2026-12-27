import assert from "node:assert/strict";

// The renderer that macOS uses. It draws on a canvas, so its text is not in
// the page: the DOM renderer has it in rows.
export async function gpu(page, origin) {
  const canvas = (id) =>
    page.locator(`[data-pane="${id}"] .xterm-screen > canvas:not([class])`);
  const rows = (id) => page.locator(`[data-pane="${id}"] .xterm-rows`);
  const focused = (id) =>
    page
      .locator(`[data-pane="${id}"][data-focused=true] textarea:focus`)
      .waitFor({ state: "attached" });
  const press = (keys) => page.keyboard.press(keys);
  const picture = (id) =>
    page.locator(`[data-pane="${id}"] .xterm-screen`).screenshot();
  // The picture of a pane once it no longer changes.
  const still = async (id, before) => {
    let last = await picture(id);
    for (let tries = 0; tries < 50; tries++) {
      await page.waitForTimeout(100);
      const next = await picture(id);
      if (next.equals(last) && !before?.equals(next)) return next;
      last = next;
    }
    assert.fail("Pane " + id + " did not settle");
  };
  const same = async (id, expected) => {
    for (let tries = 0; tries < 50; tries++) {
      if (expected.equals(await picture(id))) return;
      await page.waitForTimeout(100);
    }
    assert.fail("Pane " + id + " changed");
  };
  const open = async (query) => {
    await page.goto(origin + "/index.html?" + query + "#tabs");
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await focused(1);
  };
  const lose = (id) =>
    canvas(id).evaluate((node) =>
      node
        .getContext("webgl2")
        .getExtension("WEBGL_lose_context")
        .loseContext(),
    );

  // The contexts that the page holds, also for panes that are out of it.
  await page.addInitScript(() => {
    const all = [];
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, ...options) {
      const context = get.call(this, kind, ...options);
      if (kind === "webgl2" && context && !all.includes(context))
        all.push(context);
      return context;
    };
    const live = () => all.filter((context) => !context.isContextLost());
    window.liveContexts = () => live().length;
    window.fullCanvases = () =>
      live().filter((context) => context.canvas.width > 1).length;
  });
  const contexts = () => page.evaluate(() => window.liveContexts());

  // Other platforms keep the DOM renderer, also with the setting on.
  await open("gpu");
  await rows(1).filter({ hasText: "CANOPY>" }).waitFor();
  assert.equal(await canvas(1).count(), 0);

  await open("platform=mac&gpu");
  await canvas(1).waitFor();
  assert.equal(await rows(1).count(), 0);
  // The cells fill the pane, and each is a whole number of device pixels.
  const fits = (id) =>
    page.locator(`[data-pane="${id}"] main`).evaluate((main) => {
      const area = main.querySelector("textarea");
      const screen = main.querySelector(".xterm-screen");
      const width = parseFloat(area.style.width);
      const height = parseFloat(area.style.height);
      return {
        whole: Number.isInteger(width * devicePixelRatio),
        right: (main.clientWidth - 14 - screen.clientWidth) / width,
        below: (main.clientHeight - screen.clientHeight) / height,
      };
    });
  const full = async (id) => {
    const { whole, right, below } = await fits(id);
    assert(whole && right >= -0.1 && right < 1 && below >= -0.1 && below < 1);
  };

  // Text that arrives shows.
  await page.waitForTimeout(200);
  const before = await picture(1);
  await page.keyboard.type("drawn");
  await page.waitForTimeout(200);
  assert(!before.equals(await picture(1)), "The canvas did not draw the text");
  // xterm gives its text area the size of a cell when the cursor moves.
  await full(1);
  await press("Meta+=");
  await page.keyboard.type("!");
  await page.waitForTimeout(100);
  await full(1);
  await press("Meta+0");

  // The system takes the context away. The pane gets another one at once,
  // and the DOM draws it when that goes on.
  await lose(1);
  await page.waitForTimeout(100);
  assert.equal(await canvas(1).count(), 1);
  await lose(1);
  await page.waitForTimeout(100);
  await lose(1);
  await rows(1).filter({ hasText: "CANOPY> drawn!" }).waitFor();
  assert.equal(await canvas(1).count(), 0);

  // More tabs than the page may have contexts. The one in view has one.
  const pictures = {};
  for (let id = 2; id <= 15; id++) {
    await press("Meta+t");
    await focused(id);
    await canvas(id).waitFor();
    const empty = await still(id);
    await page.keyboard.type("tab " + id);
    pictures[id] = await still(id, empty);
  }
  assert.equal(await contexts(), 12);
  // A pane that gave its context away and one that kept it both show their
  // text again, with no new output. They do not wait until the page tells
  // xterm that they are in view, which a busy page does late.
  for (const id of [2, 14]) {
    await page.evaluate(() => window.canopyPage.hold());
    await page
      .getByRole("tab")
      .nth(id - 1)
      .click();
    await focused(id);
    await canvas(id).waitFor();
    await same(id, pictures[id]);
    await page.evaluate(() => window.canopyPage.letGo());
    await full(id);
  }
  assert.equal(await contexts(), 12);

  // Only the pane in view has pictures of its full size, also after a new
  // font size.
  const oneFull = () =>
    page.waitForFunction(() => window.fullCanvases() === 1, null, {
      timeout: 5000,
    });
  await oneFull();
  await page.evaluate(() => {
    const key = "canopy.settings.v1";
    const settings = JSON.parse(localStorage.getItem(key) ?? "{}");
    localStorage.setItem(key, JSON.stringify({ ...settings, fontSize: 16 }));
    window.dispatchEvent(new StorageEvent("storage", { key }));
  });
  await page.waitForTimeout(500);
  await oneFull();
  // The size of the text area follows with the next move of the cursor.
  await page.keyboard.type("!");
  await page.waitForTimeout(200);
  await full(14);

  // The setting changes the panes that are open.
  await press("Meta+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  const toggle = dialog.getByRole("switch", {
    name: "Draw terminals with the GPU",
  });
  await toggle.uncheck();
  await rows(14).filter({ hasText: "CANOPY>" }).waitFor();
  assert.equal(await contexts(), 0);
  await toggle.check();
  await canvas(14).waitFor();
  assert.equal(await rows(14).count(), 0);
  await press("Escape");
  await focused(14);
  await page.evaluate(() => localStorage.clear());
  console.log(
    "GPU renderer drew, came back after a loss, shared its contexts and turned off",
  );
}
