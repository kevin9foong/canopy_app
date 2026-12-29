import type { Locator, Page } from "playwright-core";
import assert from "node:assert/strict";

/** The contrast between the edge of a control and what is around it. */
export const edge = (control: Locator, around: string) =>
  control.evaluate((node: Element, around) => {
    const pixel = document
      .createElement("canvas")
      .getContext("2d", { willReadFrequently: true });
    const light = (colour: string) => {
      pixel!.fillStyle = colour;
      pixel!.fillRect(0, 0, 1, 1);
      const [r, g, b] = [...pixel!.getImageData(0, 0, 1, 1).data].map(
        (part) => {
          const value = Number(part) / 255;
          return value <= 0.04045
            ? value / 12.92
            : ((value + 0.055) / 1.055) ** 2.4;
        },
      );
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const [high, low] = [
      light(getComputedStyle(node).borderTopColor),
      light(getComputedStyle(node.closest(around)!).backgroundColor),
    ].sort((a, b) => b - a);
    return (high + 0.05) / (low + 0.05);
  }, around);

// Settings apply at once to every open terminal and stay after a relaunch.
export async function settings(
  page: Page,
  origin: string,
  capture: (name: string) => Promise<unknown>,
) {
  const key = "canopy.settings.v1";
  const press = (keys: string) => page.keyboard.press(keys);
  const dialog = page.getByRole("dialog", { name: "Settings" });
  const rows = (id: number) => page.locator(`[data-pane="${id}"] .xterm-rows`);
  const style = (id: number, name: string) =>
    rows(id).evaluate(
      (node, name: string) =>
        getComputedStyle(node)[name as keyof CSSStyleDeclaration] as string,
      name,
    );
  const palette = () =>
    page.evaluate(() => document.documentElement.dataset.palette ?? "dark");
  const stored = () =>
    page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), key);
  const focused = (id: number) =>
    page
      .locator(`[data-pane="${id}"][data-focused=true] textarea:focus`)
      .waitFor({ state: "attached" });
  const size = dialog.getByRole("group", { name: "Font size" });
  const theme = (name: string) =>
    dialog.getByRole("radio", { name, exact: true });

  await page.goto(origin + "/index.html?platform=mac#tabs");
  await page.reload();
  await page.evaluate((key) => localStorage.removeItem(key), key);
  await page.reload();
  await focused(1);
  assert.equal(await style(1, "fontSize"), "14px");
  // WebKit gives the name without its quotes.
  assert.match(await style(1, "fontFamily"), /^"?JetBrains Mono"?,/);
  assert.equal(await palette(), "dark");

  // Command+comma opens Settings, as in other macOS apps.
  await press("Meta+Comma");
  await dialog.waitFor();
  assert.equal(await size.locator("output").innerText(), "14");
  assert.equal(
    await dialog
      .getByRole("button", { name: "Reset to defaults" })
      .isDisabled(),
    true,
  );

  const awake = dialog.getByRole("switch", { name: "Keep Mac awake" });
  assert.equal(await awake.isChecked(), true);
  await awake.uncheck();
  assert.equal((await stored()).keepAwake, false);
  await page.reload();
  await focused(1);
  await press("Meta+Comma");
  assert.equal(await awake.isChecked(), false);
  await dialog.getByRole("button", { name: "Reset to defaults" }).click();
  assert.equal(await awake.isChecked(), true);
  assert.equal(await stored(), null);

  // Each change shows in the terminal behind the dialog.
  await theme("Light").check();
  assert.equal(await palette(), "light");
  await size.getByRole("button", { name: "Larger font" }).click();
  await size.getByRole("button", { name: "Larger font" }).click();
  assert.equal(await size.locator("output").innerText(), "16");
  assert.equal(await style(1, "fontSize"), "16px");
  await dialog.getByLabel("Font", { exact: true }).fill("Menlo");
  assert.match(await style(1, "fontFamily"), /^"?Menlo"?, "?JetBrains Mono"?,/);
  await dialog.getByRole("radio", { name: "Bar" }).check();
  await dialog.getByLabel("Use Option as Meta").check();
  assert.deepEqual(await stored(), {
    theme: "light",
    darkColours: "",
    lightColours: "",
    font: "Menlo",
    fontSize: 16,
    cursor: "bar",
    cursorBlink: false,
    keepAwake: true,
    optionIsMeta: true,
    screenReader: false,
  });
  if (capture) await capture("settings");

  // Escape returns to the terminal, which now has the bar cursor.
  await press("Escape");
  await dialog.waitFor({ state: "detached" });
  await focused(1);
  await page.locator('[data-pane="1"] .xterm-cursor-bar').waitFor();

  // Zoom is for one pane. Another setting keeps it, a new size in Settings
  // replaces it, and reset returns to the size from Settings.
  await press("Meta+Equal");
  assert.equal(await style(1, "fontSize"), "17px");
  await press("Meta+Comma");
  await dialog.getByLabel("Blink the cursor").check();
  assert.equal(await style(1, "fontSize"), "17px");
  // An option that is on or off is a switch, since it applies at once. It
  // sits at the right like each other control, and its name takes a press.
  const blink = dialog.getByRole("switch", { name: "Blink the cursor" });
  assert.equal(await blink.isChecked(), true);
  assert.equal(await dialog.getByRole("checkbox").count(), 0);
  assert.equal(await dialog.getByRole("switch").count(), 4);
  const rights = await dialog.evaluate((node) =>
    [
      ...node.querySelectorAll('[role="switch"], .settings-stepper, select'),
    ].map((control) => Math.round(control.getBoundingClientRect().right)),
  );
  assert.equal(new Set(rights).size, 1, "right edges " + rights);
  // The list of colours is as tall as the field for the font. The Mac app
  // draws its own short list otherwise.
  const heights = await dialog.evaluate((node) =>
    [...node.querySelectorAll('select, input[type="text"]')].map(
      (field) => field.getBoundingClientRect().height,
    ),
  );
  assert.equal(new Set(heights).size, 1, "heights " + heights);
  // It draws its own arrow, and the longest name stays clear of it.
  const list = await dialog
    .locator("select")
    .first()
    .evaluate((node) => ({
      arrow: getComputedStyle(node).backgroundImage.includes("gradient"),
      room: parseFloat(getComputedStyle(node).paddingRight),
    }));
  assert.deepEqual(list, { arrow: true, room: 26 });
  // A contrast theme of Windows draws no such arrow, so the list keeps the
  // arrow of the system there.
  await page.emulateMedia({ forcedColors: "active" });
  assert.equal(
    await dialog
      .locator("select")
      .first()
      .evaluate((node) => getComputedStyle(node).appearance),
    "auto",
  );
  await page.emulateMedia({ forcedColors: "none" });
  // The colours change at once for a person who asked for less motion.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await dialog.getByText("Blink the cursor").click();
  assert.equal(await blink.isChecked(), false);
  // Off, the track still stands out from the box, at 3 to 1 or more, in a
  // dark window and in a light one.
  for (const name of ["Dark", "Light"]) {
    await theme(name).check();
    const apart = await blink.evaluate((node) => {
      const light = (colour: string) => {
        const [r, g, b] = colour
          .match(/[\d.]+/g)!
          .slice(0, 3)
          .map((part) => {
            const value = Number(part) / 255;
            return value <= 0.03928
              ? value / 12.92
              : ((value + 0.055) / 1.055) ** 2.4;
          });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const [high, low] = [
        light(getComputedStyle(node).backgroundColor),
        light(getComputedStyle(node.closest("dialog")!).backgroundColor),
      ].sort((a, b) => b - a);
      return (high + 0.05) / (low + 0.05);
    });
    assert.ok(apart >= 3, `${name}: the off track is ${apart.toFixed(2)} to 1`);
  }
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await blink.focus();
  await press("Space");
  assert.equal(await blink.isChecked(), true);
  await size.getByRole("button", { name: "Smaller font" }).click();
  assert.equal(await style(1, "fontSize"), "15px");
  await size.getByRole("button", { name: "Larger font" }).click();
  await dialog.getByLabel("Blink the cursor").uncheck();
  await press("Escape");
  await focused(1);
  await press("Meta+Equal");
  assert.equal(await style(1, "fontSize"), "17px");
  await press("Meta+0");
  assert.equal(await style(1, "fontSize"), "16px");

  // A second window of the app has the same settings. A change in one
  // shows in the other, and neither writes over what the other set.
  const blinks = (window: Page, wanted: boolean) =>
    window.waitForFunction(
      (wanted: boolean) =>
        [...document.querySelectorAll("dialog[open] label")]
          .find((label) => label.textContent.includes("Blink the cursor"))!
          .querySelector("input")!.checked === wanted,
      wanted,
    );
  const other = await page.context().newPage();
  await other.goto(origin + "/index.html?platform=mac#tabs");
  await other
    .locator('[data-pane="1"][data-focused=true] textarea:focus')
    .waitFor({ state: "attached" });
  const far = other.getByRole("dialog", { name: "Settings" });
  await other.keyboard.press("Meta+Comma");
  await far.getByRole("radio", { name: "Dark", exact: true }).check();
  await far.getByRole("button", { name: "Larger font" }).click();
  const farPower = far.getByRole("switch", { name: "Keep Mac awake" });
  await farPower.uncheck();
  await page.waitForFunction(
    () => document.documentElement.dataset.palette === undefined,
  );
  await page.bringToFront();
  await press("Meta+Comma");
  await dialog
    .locator('[aria-describedby="settings-power"]:not(:checked)')
    .waitFor();
  assert.equal(await style(1, "fontSize"), "17px");
  await awake.check();
  await dialog.getByLabel("Blink the cursor").check();
  assert.deepEqual(
    (({ theme, fontSize, cursorBlink }) => [theme, fontSize, cursorBlink])(
      await stored(),
    ),
    ["dark", 17, true],
  );
  await blinks(other, true);
  await other.bringToFront();
  await far.getByRole("radio", { name: "Light", exact: true }).check();
  await far.getByRole("button", { name: "Smaller font" }).click();
  await far.getByLabel("Blink the cursor").uncheck();
  await other.close();
  await page.waitForFunction(
    () => document.documentElement.dataset.palette === "light",
  );
  await page.bringToFront();
  await blinks(page, false);
  await press("Escape");
  await focused(1);
  assert.equal(await style(1, "fontSize"), "16px");
  // A new pane starts with the settings.
  await press("Meta+d");
  await focused(2);
  assert.equal(await style(2, "fontSize"), "16px");

  // The settings are still there after a relaunch.
  await page.reload();
  await focused(1);
  assert.equal(await style(1, "fontSize"), "16px");
  assert.equal(await palette(), "light");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await dialog.waitFor();
  assert.equal(await theme("Light").isChecked(), true);
  assert.equal(
    await dialog.getByLabel("Font", { exact: true }).inputValue(),
    "Menlo",
  );

  // The list offers only fonts that this computer has. A name that it does
  // not have gets a note, and the note goes when the name does.
  const note = dialog.getByText("is not installed. Canopy uses the built-in");
  assert.equal(await note.count(), 0);
  await dialog.getByLabel("Font", { exact: true }).fill("No Such Font 123");
  await note.waitFor();
  assert.match(await note.innerText(), /^“No Such Font 123” is not installed/);
  assert.equal(
    await dialog
      .locator('#settings-fonts option[value="No Such Font 123"]')
      .count(),
    0,
  );
  // Windows and macOS both have this one.
  await dialog.getByLabel("Font", { exact: true }).fill("Courier New");
  // It does not stay for the time that a new name gets.
  await note.waitFor({ state: "detached", timeout: 300 });

  // Match system follows the appearance of the computer while it changes.
  await page.emulateMedia({ colorScheme: "dark" });
  await theme("Match system").check();
  assert.equal(await palette(), "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForFunction(
    () => document.documentElement.dataset.palette === "light",
  );
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(
    () => document.documentElement.dataset.palette === undefined,
  );

  // Reset puts every setting back and removes the stored copy. Its button
  // keeps the keyboard, and takes the reset back.
  const mine = await stored();
  const family = await dialog.getByLabel("Font", { exact: true }).inputValue();
  assert.ok(mine && family);
  const reset = dialog.getByRole("button", { name: "Reset to defaults" });
  const undo = dialog.getByRole("button", { name: "Undo reset" });
  await reset.focus();
  await press("Enter");
  await undo.and(page.locator(":focus")).waitFor();
  assert.equal(await stored(), null);
  await press("Enter");
  await reset.and(page.locator(":focus")).waitFor();
  assert.deepEqual(await stored(), mine);
  assert.equal(
    await dialog.getByLabel("Font", { exact: true }).inputValue(),
    family,
  );
  await press("Enter");
  await undo.waitFor();
  assert.equal(await style(1, "fontSize"), "14px");
  assert.equal(await palette(), "dark");
  assert.equal(await stored(), null);
  assert.equal(
    await dialog.getByLabel("Font", { exact: true }).inputValue(),
    "",
  );
  assert.equal(
    await dialog.getByRole("radio", { name: "Block" }).isChecked(),
    true,
  );
  assert.equal(await theme("Dark").isChecked(), true);

  // A terminal in a tab that is out of view keeps the colours of Canopy
  // when a setting changes.
  await press("Escape");
  await focused(1);
  const ink = await style(1, "color");
  assert.equal(ink, "rgb(229, 233, 240)");
  await press("Meta+t");
  await focused(2);
  await press("Meta+Comma");
  await dialog.waitFor();
  await size.getByRole("button", { name: "Larger font" }).click();
  await size.getByRole("button", { name: "Smaller font" }).click();
  await press("Escape");
  await focused(2);
  await page.evaluate(() => window.canopyDesk.idle(2));
  await press("Meta+w");
  await focused(1);
  assert.equal(await style(1, "color"), ink);
  await press("Meta+Comma");
  await dialog.waitFor();

  // Named colours change the terminal and the window around it. A dark
  // window and a light window each keep their own.
  const colours = dialog.getByLabel("Colours", { exact: true });
  const shown = () =>
    page.evaluate(() => ({
      name: document.documentElement.dataset.colours ?? "",
      window: getComputedStyle(document.body).backgroundColor,
      strip: getComputedStyle(document.querySelector("footer")!)
        .backgroundColor,
    }));
  const canopy = await shown();
  assert.deepEqual(
    { name: canopy.name, window: canopy.window },
    { name: "", window: "rgb(22, 24, 29)" },
  );
  const text = await style(1, "color");
  const names = () => colours.locator("option").allInnerTexts();
  assert.equal((await names())[0], "Canopy");
  assert((await names()).includes("Dracula"));
  assert(!(await names()).includes("Gruvbox Light"));
  // Tokyo Night has a bright black that is faint on its background, at a
  // contrast of 1.9 to 1. The terminal raises it to 3 to 1.
  await page.evaluate(() => {
    window.canopyFixture.reset("\x1b[90mfaint\x1b[0m plain");
    window.canopyFixture.advance(50);
  });
  await rows(1)
    .locator("span", { hasText: /^faint$/ })
    .waitFor();
  // The terminal draws its rows again for new colours, so each look finds
  // the text again.
  const readable = () =>
    page.waitForFunction(() => {
      const node = [
        ...document.querySelectorAll('[data-pane="1"] .xterm-rows span'),
      ].find((span) => span.textContent === "faint");
      const parts = (colour: string) => colour.match(/[\d.]+/g)?.slice(0, 3);
      const text = node && parts(getComputedStyle(node).color);
      const back = parts(getComputedStyle(document.body).backgroundColor);
      if (!text || !back) return false;
      const light = (colour: string[]) => {
        const [r, g, b] = colour.map((part) => {
          const value = Number(part) / 255;
          return value <= 0.03928
            ? value / 12.92
            : ((value + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const [high, low] = [light(text), light(back)].sort((a, b) => b - a);
      return (high + 0.05) / (low + 0.05) >= 2.95;
    });
  await colours.selectOption({ label: "Tokyo Night" });
  assert.equal((await shown()).window, "rgb(26, 27, 38)");
  await readable();
  await colours.selectOption({ label: "Dracula" });
  let now = await shown();
  assert.deepEqual(
    { name: now.name, window: now.window },
    { name: "dracula", window: "rgb(40, 42, 54)" },
  );
  // The footer takes its shade from the new background.
  assert.notEqual(now.strip, canopy.strip);
  assert.equal(await style(1, "color"), "rgb(248, 248, 242)");
  assert.equal((await stored()).darkColours, "dracula");
  await theme("Light").check();
  assert.equal(await colours.inputValue(), "");
  assert.equal((await shown()).window, "rgb(250, 251, 253)");
  assert((await names()).includes("Gruvbox Light"));
  assert(!(await names()).includes("Dracula"));
  await colours.selectOption({ label: "Gruvbox Light" });
  assert.equal((await shown()).window, "rgb(251, 241, 199)");
  await theme("Dark").check();
  assert.equal(await colours.inputValue(), "dracula");
  assert.equal((await shown()).window, "rgb(40, 42, 54)");
  assert.deepEqual(
    [(await stored()).darkColours, (await stored()).lightColours],
    ["dracula", "gruvbox-light"],
  );
  // A window that follows the computer shows both, so that a person sets
  // the colours for the night in the day.
  await theme("Match system").check();
  assert.equal(await colours.count(), 0);
  const day = dialog.getByLabel("Light mode colours");
  const night = dialog.getByLabel("Dark mode colours");
  assert.deepEqual(
    [await day.inputValue(), await night.inputValue()],
    ["gruvbox-light", "dracula"],
  );
  const listed = (select: Locator) => select.locator("option").allInnerTexts();
  assert((await listed(day)).includes("Gruvbox Light"));
  assert(!(await listed(day)).includes("Dracula"));
  assert((await listed(night)).includes("Dracula"));
  assert(!(await listed(night)).includes("Gruvbox Light"));
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForFunction(
    () =>
      getComputedStyle(document.body).backgroundColor === "rgb(251, 241, 199)",
  );
  // The colours for the dark window change while the window is light.
  await night.selectOption({ label: "Tokyo Night" });
  assert.equal((await stored()).darkColours, "tokyo-night");
  assert.equal((await shown()).window, "rgb(251, 241, 199)");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(
    () => getComputedStyle(document.body).backgroundColor === "rgb(26, 27, 38)",
  );
  await night.selectOption({ label: "Dracula" });
  await theme("Dark").check();
  assert.equal(await colours.inputValue(), "dracula");
  // The colours are there after a relaunch, before Settings opens.
  await page.reload();
  await focused(1);
  assert.equal((await shown()).window, "rgb(40, 42, 54)");
  assert.equal(await style(1, "color"), "rgb(248, 248, 242)");
  // A dialog keeps the colours of Canopy.
  await press("Meta+Comma");
  await dialog.waitFor();
  assert.equal(
    await dialog
      .getByLabel("Font", { exact: true })
      .evaluate((node) => getComputedStyle(node).backgroundColor),
    "rgb(22, 24, 29)",
  );
  await dialog.getByRole("button", { name: "Reset to defaults" }).click();
  assert.deepEqual(await shown(), canopy);
  assert.equal(await style(1, "color"), text);
  assert.equal(await stored(), null);
  await press("Escape");
  await focused(1);
  await page.locator('[data-pane="1"] .xterm-cursor-block').waitFor();

  // Screen reader mode is a setting on macOS: it stays after a relaunch,
  // and Keyboard shortcuts no longer has a copy of it.
  const tree = page.locator('[data-pane="1"] .xterm-accessibility-tree');
  const reader = dialog.getByLabel("Screen reader mode");
  assert.equal(await tree.count(), 0);
  await press("Meta+Comma");
  await reader.check();
  await press("Escape");
  await focused(1);
  await tree.waitFor({ state: "attached" });
  await page.reload();
  await focused(1);
  await tree.waitFor({ state: "attached" });
  await page.getByRole("button", { name: "Keyboard shortcuts" }).click();
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await help.waitFor();
  assert.equal(await help.getByRole("checkbox").count(), 0);
  await press("Escape");
  await focused(1);
  await press("Meta+Comma");
  assert.ok(await reader.isChecked());
  await reader.uncheck();
  assert.equal(await stored(), null);
  await press("Escape");
  await focused(1);
  await tree.waitFor({ state: "detached" });

  // Windows opens it with Control+comma, and has no Option key setting.
  await page.goto(origin + "/index.html#tabs");
  await page.reload();
  await focused(1);
  await press("Control+Comma");
  await dialog.waitFor();
  assert.equal(await dialog.getByLabel("Use Option as Meta").count(), 0);
  assert.equal(await awake.count(), 0);
  // Windows has each setting in Settings only, as macOS has. Keyboard
  // shortcuts keeps the one button that is about the keys.
  await reader.check();
  await press("Escape");
  await focused(1);
  await press("Control+Shift+Slash");
  const keysHelp = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await keysHelp.waitFor();
  assert.equal(await keysHelp.getByRole("checkbox").count(), 0);
  assert.equal(await keysHelp.getByRole("switch").count(), 0);
  // Its button is at the end of the list, after the way to the guide.
  const ends = await keysHelp.evaluate((node) => {
    const list = node.querySelector('[role="region"]');
    return list!.lastElementChild!.lastElementChild!.textContent.trim();
  });
  assert.equal(ends, "Reset shortcuts");
  await press("Escape");
  await focused(1);
  const open = async (keys: string, what: Locator) => {
    await press(keys);
    await what.waitFor();
  };
  const leave = async () => {
    await press("Escape");
    await focused(1);
  };
  await open("Control+Comma", dialog);
  assert.ok(await reader.isChecked());
  await reader.uncheck();
  assert.equal(await stored(), null);
  await leave();
  // The theme shows in the window and in Settings, and a relaunch keeps it.
  const agree = async (name: string, wanted: string) => {
    for (const relaunch of [false, true]) {
      if (relaunch) await page.reload();
      await focused(1);
      assert.equal(await palette(), wanted);
      await open("Control+Comma", dialog);
      assert.ok(await theme(name).isChecked(), name + " in Settings");
      await leave();
    }
  };
  await open("Control+Comma", dialog);
  await theme("Light").check();
  await leave();
  await agree("Light", "light");
  await open("Control+Comma", dialog);
  await theme("Dark").click();
  await leave();
  await agree("Dark", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await open("Control+Comma", dialog);
  await theme("Match system").check();
  await leave();
  await agree("Match system", "light");
  // The window follows the computer.
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(
    () => (document.documentElement.dataset.palette ?? "dark") === "dark",
  );
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForFunction(
    () => document.documentElement.dataset.palette === "light",
  );
  await open("Control+Comma", dialog);
  await theme("Dark").check();
  await leave();
  await agree("Dark", "dark");
  assert.equal(await stored(), null);

  // A theme that an older build stored is still the theme.
  await page.evaluate(
    (key: string) => localStorage.setItem(key, '{"theme":"light"}'),
    key,
  );
  await page.reload();
  await agree("Light", "light");

  // Damaged values start the app with the defaults and with its keys.
  await page.evaluate((key) => {
    localStorage.setItem(key, '{"fontSize":null,"theme":[],"font":{}}');
    localStorage.setItem("canopy.shortcuts.v1", '{"right":null}');
    localStorage.setItem("canopy.navigation.v1", "{");
    localStorage.setItem("canopy.update.skipped.v1", "[]");
  }, key);
  await page.reload();
  await focused(1);
  assert.equal(await style(1, "fontSize"), "14px");
  assert.equal(await palette(), "dark");
  await press("Control+Shift+d");
  await focused(2);
  await page.evaluate(() => localStorage.clear());

  // The edge of a button and of a field shows against what is around it, in
  // both themes and with each of the named colours.
  await page.goto(origin + "/index.html?platform=other#tabs");
  await page.reload();
  await focused(1);
  await press("Control+Comma");
  await dialog.waitFor();
  for (const mode of ["Dark", "Light"]) {
    await theme(mode).check();
    for (const name of await names()) {
      await colours.selectOption({ label: name });
      for (const [control, around] of [
        [page.locator("footer .quit"), "footer"],
        [dialog.getByLabel("Font", { exact: true }), "dialog"],
      ] as const) {
        const ratio = await edge(control, around);
        assert.ok(ratio >= 3, `${name}, ${mode}, ${around}: ${ratio}`);
      }
    }
  }
  await dialog.getByRole("button", { name: "Reset to defaults" }).click();
  await press("Escape");
  await focused(1);
  console.log(
    "Browser passed settings for theme, colours, font, cursor, Option key and screen reader",
  );
}
