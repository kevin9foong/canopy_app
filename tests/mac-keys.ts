import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// The fixture uses Windows keys unless its URL asks for macOS, so these
// steps press the same keys on every host.
export async function macKeys(page: Page, origin: string) {
  await page.goto(origin + "/index.html?platform=mac#splits");
  await page.evaluate(() => localStorage.removeItem("canopy.navigation.v1"));
  await page.reload();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const press = (keys: string) => page.keyboard.press(keys);
  const focused = (id: number) =>
    page
      .locator(`[data-pane="${id}"][data-focused=true] textarea:focus`)
      .waitFor({ state: "attached" });
  const current = (name: string) =>
    page.getByRole("tab", { name, exact: true, selected: true }).waitFor();

  // Split, then walk the panes in order and by direction.
  await focused(1);
  await press("Meta+d");
  await focused(2);
  await press("Meta+Shift+d");
  await focused(3);
  await press("Meta+BracketLeft");
  await focused(2);
  await press("Meta+BracketLeft");
  await focused(1);
  await press("Meta+BracketLeft");
  await focused(3);
  await press("Meta+BracketRight");
  await focused(1);
  await press("Meta+Alt+ArrowRight");
  await focused(2);
  await press("Meta+Alt+ArrowLeft");
  await focused(1);

  // Control+Command+Arrow moves the divider beside the pane.
  // Control+Command+= makes the panes equal again.
  const width = (id: number) =>
    page
      .locator(`[data-pane="${id}"]`)
      .evaluate((node) => node.getBoundingClientRect().width);
  const even = await width(1);
  await press("Control+Meta+ArrowRight");
  await page.waitForFunction(
    (was) =>
      document.querySelector('[data-pane="1"]')!.getBoundingClientRect().width >
      was + 10,
    even,
  );
  assert((await width(2)) < even - 10);
  // A held key keeps moving the divider, as it does in other terminals.
  const once = await width(1);
  await page.keyboard.down("Control");
  await page.keyboard.down("Meta");
  for (let n = 0; n < 3; n++) await page.keyboard.down("ArrowRight");
  await page.keyboard.up("ArrowRight");
  await page.keyboard.up("Meta");
  await page.keyboard.up("Control");
  await page.waitForFunction(
    (was) =>
      document.querySelector('[data-pane="1"]')!.getBoundingClientRect().width >
      was + 60,
    once,
  );
  // The divider stops where the pane beside it has its smallest width. One
  // press the other way moves it from there at once.
  for (let n = 0; n < 12; n++) await press("Control+Meta+ArrowRight");
  const least = await width(2);
  const most = await width(1);
  await press("Control+Meta+ArrowRight");
  assert.equal(await width(1), most);
  await press("Control+Meta+ArrowLeft");
  await page.waitForFunction(
    (was) =>
      document.querySelector('[data-pane="2"]')!.getBoundingClientRect().width >
      was + 10,
    least,
  );
  await press("Control+Meta+Equal");
  await page.waitForFunction(
    (was) =>
      Math.abs(
        document.querySelector('[data-pane="1"]')!.getBoundingClientRect()
          .width - was,
      ) < 2,
    even,
  );
  await focused(1);

  // Option+Arrow and the Cmd editing keys reach the shell.
  const inputs = () =>
    page.evaluate(() =>
      window.canopyFixture
        .inspect()
        .requests.filter((request) => request.kind === "input")
        .map((request) => request.data),
    );
  const sent = async (keys: string, expected: string) => {
    const before = (await inputs()).length;
    await press(keys);
    await page.waitForFunction(
      (count: number) =>
        window.canopyFixture
          .inspect()
          .requests.filter((request) => request.kind === "input").length >
        count,
      before,
    );
    const data = (await inputs()).slice(before).join("");
    if (expected !== undefined) assert.equal(data, expected, keys);
    await focused(1);
  };
  await sent("Alt+ArrowLeft", "\x1bb");
  await sent("Alt+ArrowRight", "\x1bf");
  await sent("Alt+Backspace", "\x1b\x7f");
  await sent("Alt+Delete", "\x1bd");
  await sent("Shift+Enter", "\n");
  await sent("Meta+ArrowLeft", "\x01");
  await sent("Meta+ArrowRight", "\x05");
  await sent("Meta+Backspace", "\x15");

  // The footer is icons only, and no label gives the number of the pane.
  // The pane menu and the key zoom a pane. While one pane hides the others,
  // a lit button says so and brings them back.
  const footer = page.locator(".workspace footer");
  const pressed = (name: string) => button(name).getAttribute("aria-pressed");
  assert.equal(await page.locator("footer button.zoom").count(), 0);
  assert.doesNotMatch(await footer.innerText(), /Zoom|Pane \d/);
  const shown = await page.locator(".xterm").count();
  assert.ok(shown > 1);
  await press("Meta+Shift+Enter");
  await button("Restore panes").waitFor();
  assert.equal(await pressed("Restore panes"), "true");
  assert.doesNotMatch(await footer.innerText(), /Restore|Pane \d/);
  assert.equal(await page.locator(".xterm").count(), 1);
  await button("Restore panes").click();
  await button("Restore panes").waitFor({ state: "detached" });
  assert.equal(await page.locator(".xterm").count(), shown);

  // A live terminal has no label on macOS. Assistive technology reads it.
  const status = footer.getByRole("status");
  assert.equal(await status.textContent(), "Live");
  assert.ok((await status.boundingBox())!.width <= 1);

  // Groups: new, by number, last and neighbours.
  await press("Meta+t");
  await focused(4);
  await current("Terminal 4");
  await press("Meta+1");
  await current("Terminal 1");
  await press("Meta+9");
  await current("Terminal 4");
  await press("Meta+Shift+BracketLeft");
  await current("Terminal 1");
  await press("Meta+Shift+BracketRight");
  await current("Terminal 4");
  await press("Meta+2");
  await current("Terminal 4");
  await focused(4);

  // macOS shows tabs first. Cmd+B swaps them for the sidebar and back.
  const sidebar = page.getByRole("navigation");
  const strip = page.getByRole("tablist");
  assert.equal(await sidebar.count(), 0);
  await press("Meta+b");
  await sidebar.waitFor();
  await strip.waitFor({ state: "detached" });
  await press("Meta+b");
  await sidebar.waitFor({ state: "detached" });
  await strip.waitFor();

  // Terminal keys act on the focused pane.
  await press("Meta+1");
  await focused(1);
  const rows = page.locator('[data-pane="1"] .xterm-rows');
  const fontSize = () =>
    rows.evaluate((element) => getComputedStyle(element).fontSize);
  assert.equal(await fontSize(), "14px");
  await press("Meta+Equal");
  assert.equal(await fontSize(), "15px");
  await press("Meta+Minus");
  await press("Meta+Minus");
  assert.equal(await fontSize(), "13px");
  await press("Meta+0");
  assert.equal(await fontSize(), "14px");

  // More rows than the old 1,000-row scrollback, so the first one must
  // still be there after scrolling to the top.
  const lines = Array.from({ length: 3000 }, (_, i) => `row-${i}-end`);
  await page.evaluate(
    (text: string) => window.canopyFixture.output(text),
    "\r\n" + lines.join("\r\n") + "\r\n",
  );
  await page.evaluate(() => window.canopyFixture.advance(25));
  await rows.filter({ hasText: "row-2999-end" }).waitFor();
  assert.equal(await rows.filter({ hasText: "row-0-end" }).count(), 0);
  await press("Meta+Home");
  await rows.filter({ hasText: "row-0-end" }).waitFor();
  await press("Meta+End");
  await rows.filter({ hasText: "row-2999-end" }).waitFor();
  await press("Meta+k");
  await rows.filter({ hasText: "row-2999-end" }).waitFor({ state: "hidden" });
  await press("Meta+Home");
  assert.equal(await rows.filter({ hasText: "row-0-end" }).count(), 0);

  await press("Meta+f");
  const find = page.locator('[data-pane="1"]').getByLabel("Find terminal");
  await find.waitFor();
  assert(await find.evaluate((field) => field === document.activeElement));
  await press("Escape");
  await focused(1);

  // Command+G and Shift+Command+G walk the matches, as Enter does.
  await page.evaluate(() => {
    window.canopyFixture.output("needle 1\r\nneedle 2\r\nneedle 3\r\n");
    window.canopyFixture.advance(25);
  });
  await rows.filter({ hasText: "needle 3" }).waitFor();
  await press("Meta+f");
  await page.keyboard.type("needle");
  const count = page.locator('[data-pane="1"] .terminal-find span');
  await count.filter({ hasText: "of 3" }).waitFor();
  const first = (await count.textContent())!;
  await press("Meta+g");
  await count.filter({ hasNotText: first }).waitFor();
  const second = (await count.textContent())!;
  assert.match(second!, /^\d of 3$/);
  await press("Meta+Shift+g");
  await count.filter({ hasText: first }).waitFor();
  await press("Escape");
  await focused(1);

  // A search with no capital letter ignores case. A capital letter asks
  // for the exact case.
  await page.evaluate(() => {
    window.canopyFixture.output("Needle 4\r\n");
    window.canopyFixture.advance(25);
  });
  await rows.filter({ hasText: "Needle 4" }).waitFor();
  await press("Meta+f");
  await find.fill("Needle");
  await count.filter({ hasText: "1 of 1" }).waitFor();
  await find.fill("NEEDLE");
  await count.filter({ hasText: "No matches" }).waitFor();
  await find.fill("needle");
  await count.filter({ hasText: "of 4" }).waitFor();
  assert.equal(await find.getAttribute("placeholder"), "Find");
  await press("Escape");
  await focused(1);

  // The last search stays in the field, selected. The buttons of the bar
  // walk the matches too, and the field keeps the keys.
  await press("Meta+f");
  assert.equal(await find.inputValue(), "needle");
  assert.equal(
    await find.evaluate(
      (field) =>
        (field as HTMLInputElement).selectionEnd! -
        (field as HTMLInputElement).selectionStart!,
    ),
    6,
  );
  const bar = page.locator('[data-pane="1"] .terminal-find');
  const control = (name: string) =>
    bar.getByRole("button", { name, exact: true });
  await control("Next match").click();
  await count.filter({ hasText: "of 4" }).waitFor();
  const at = (await count.textContent())!;
  await control("Next match").click();
  await count.filter({ hasNotText: at }).waitFor();
  await control("Previous match").click();
  await count.filter({ hasText: at }).waitFor();
  assert(await find.evaluate((field) => field === document.activeElement));
  assert.equal(
    await control("Next match").getAttribute("title"),
    "Next match (⌘G)",
  );
  await control("Close find").click();
  await find.waitFor({ state: "hidden" });
  await focused(1);

  // Hints show the macOS chords, and the Windows letter pickers are gone.
  await button("Pane actions").click();
  const menu = page.getByRole("menu", { name: "Pane actions" });
  const item = (name: string) =>
    menu.getByRole("menuitem", { name, exact: true });
  // The menu opens above its button, not over it: a second click on the
  // button must not land on an item of the menu.
  const [over, under] = [
    await menu.boundingBox(),
    await button("Pane actions").boundingBox(),
  ];
  assert(over!.y + over!.height <= under!.y, JSON.stringify([over, under]));
  // One item is lit: the one under the pointer takes the keys.
  await item("Split down").hover();
  assert(
    await item("Split down").evaluate(
      (node) => node === document.activeElement,
    ),
  );
  assert.equal(await item("Split right").locator("kbd").textContent(), "⌘D");
  assert.equal(await item("Split down").locator("kbd").textContent(), "⇧⌘D");
  assert.equal(
    await item("Split right").getAttribute("aria-keyshortcuts"),
    "Meta+D",
  );
  await press("Escape");
  await focused(1);
  await press("Meta+Slash");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await help.waitFor();
  const text = await help.innerText();
  for (const chord of ["⌘T", "⇧⌘D", "⌘W", "⌘K", "⌥⌘Arrow", "⌘1 – ⌘8"])
    assert(text.includes(chord), "Shortcut list shows " + chord);
  // The list names a command as its menu item, tooltip and dialog do.
  const names = text.split("\n");
  for (const name of ["Preview output or reply", "Keyboard shortcuts", "Find"])
    assert(names.includes(name), "Shortcut list names " + name);
  assert.equal(await help.getByRole("combobox").count(), 0);
  assert.equal(
    await help.getByRole("button", { name: "Reset shortcuts" }).count(),
    0,
  );
  await press("Escape");
  await focused(1);
  await page.evaluate(() => localStorage.removeItem("canopy.navigation.v1"));
  console.log(
    "Browser passed macOS pane, group, terminal and editing shortcuts",
  );
}
