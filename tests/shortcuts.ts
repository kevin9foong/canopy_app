import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// A person sees every shortcut at once, and gets to them and to Settings from
// a window with no tab too.
export async function shortcuts(page: Page, origin: string) {
  const press = (keys: string) => page.keyboard.press(keys);
  const focused = (id: number) =>
    page
      .locator(`[data-pane="${id}"][data-focused=true] textarea:focus`)
      .waitFor({ state: "attached" });
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  const settings = page.getByRole("dialog", { name: "Settings" });
  // The groups with their rows, and how many of those are in view.
  const groups = () =>
    help.getByRole("region", { name: "Shortcut list" }).evaluate((list) => {
      const box = list.getBoundingClientRect();
      return {
        wide: list.scrollWidth > list.clientWidth,
        groups: [...list.querySelectorAll("section")].map((section) => {
          const rows = [...section.querySelectorAll("dl > div")].map((row) =>
            row.getBoundingClientRect(),
          );
          return {
            columns: new Set(rows.map((row) => row.left)).size,
            rows: rows.length,
            hidden: rows.filter((r) => r.top < box.top || r.bottom > box.bottom)
              .length,
          };
        }),
      };
    });

  const size = page.viewportSize()!;
  for (const [platform, key] of [
    ["mac", "Meta+Slash"],
    ["other", "Control+Shift+Slash"],
  ]) {
    await page.setViewportSize({ width: 1120, height: 720 });
    await page.goto(origin + `/index.html?platform=${platform}&projects#tabs`);
    await page.reload();
    await focused(1);
    await press(key);
    await help.waitFor();
    // The rows have the words of the window and the menu bar.
    for (const row of platform === "mac"
      ? ["Previous prompt", "Next prompt", "Open a link or a file", "⌘-click"]
      : ["Previous prompt", "Next prompt", "Go to Quit", "Ctrl+click"])
      await help.getByText(row, { exact: true }).waitFor();
    // The width of a new window, and the one of the other scenarios.
    for (const [width, height] of [
      [900, 800],
      [1120, 720],
    ]) {
      await page.setViewportSize({ width, height });
      const seen = await groups();
      const where = `${platform} ${width} ${JSON.stringify(seen)}`;
      assert.ok(seen.groups.length >= 3, where);
      for (const { hidden, columns } of seen.groups) {
        // The lines of the Windows font are taller, and the longer list of
        // macOS does not fit with it. No person sees those two together.
        if (platform === "other" || process.platform === "darwin")
          assert.equal(hidden, 0, where);
        assert.equal(columns, 1, where);
      }
    }
    // A small window has fewer columns. It scrolls down, and never sideways.
    for (const [width, height] of [
      [640, 480],
      [450, 320],
    ]) {
      await page.setViewportSize({ width, height });
      const small = await groups();
      assert.equal(small.wide, false, `${platform} ${width}`);
      for (const { columns } of small.groups) assert.equal(columns, 1);
      await help.locator("dl > div").last().scrollIntoViewIfNeeded();
      assert.ok(await help.locator("dl > div").last().isVisible());
    }
    // The keyboard starts in the field, which leaves only the rows that have
    // the typed words. The dialog does not change its size.
    await page.setViewportSize({ width: 640, height: 480 });
    const tall = async () => Math.round((await help.boundingBox())!.height);
    const full = await tall();
    await page.keyboard.type("Split pane");
    assert.deepEqual(await help.locator("dt").allInnerTexts(), [
      "Split right",
      "Split down",
    ]);
    assert.equal(await tall(), full);
    // Words that people use for a command find it too, and do not show.
    const find = help.getByRole("textbox", { name: "Find a shortcut" });
    for (const [typed, row] of [
      ["switch tab", /^Next tab$/],
      ["maximize", /^Zoom or restore$/],
      ["theme", /^Settings$/],
      ["search", /^Find$/],
      ["image", /^Open a link or a file$/],
      // It has no key. The row says how to do it.
      ["rename", /^Rename tab$/],
      ...(platform === "mac" ? [["sidebar", /^Show or hide /]] : []),
    ] as [string, RegExp][]) {
      await find.fill(typed);
      const names = await help.locator("dt").allInnerTexts();
      assert.ok(
        names.some((name: string) => row.test(name)),
        `${typed}: ${names}`,
      );
    }
    await find.fill("Split pane");
    await page.keyboard.type("x");
    // With none, the list names the other places to look.
    const opens = platform === "mac" ? "⌘," : "Ctrl+,";
    await help
      .getByText(
        `No shortcut has “Split panex”. Settings (${opens}) has the theme and the font. For more actions, right-click a tab or a pane. The guide has the rest.`,
        { exact: true },
      )
      .waitFor();
    assert.equal(await help.locator("dt").count(), 0);
    // Windows has no Help menu, so the way to the guide is here.
    await help.getByRole("button", { name: "Canopy Guide" }).click();
    assert.deepEqual(await page.evaluate(() => window.canopyDesk.opened()), [
      "https://github.com/kevin9foong/canopy_app/blob/main/GUIDE.md",
    ]);
    await press("Escape");
    await focused(1);
  }

  // A window with no tab has the keys and the buttons for Settings and for
  // this list. When they close, New tab has the keyboard, or the button that
  // the person pressed.
  await page.setViewportSize({ width: 1120, height: 720 });
  await page.goto(origin + "/index.html?platform=mac&projects#tabs");
  await page.reload();
  await focused(1);
  await page.evaluate(() => window.canopyDesk.idle(1));
  await press("Meta+w");
  await page.getByText("No tabs in this window").waitFor();
  const create = page.getByRole("button", { name: "New tab ⌘T" });
  const waiting = () =>
    page.waitForFunction(() =>
      document.activeElement!.textContent.startsWith("New tab"),
    );
  await waiting();
  for (const [key, dialog] of [
    ["Meta+Comma", settings],
    ["Meta+Slash", help],
  ] as const)
    for (const shut of ["Escape", "Meta+w"]) {
      await press(key);
      await dialog.waitFor();
      // The dialog has the keys. No tab opens behind it.
      await press("Meta+t");
      assert.equal(
        await page.evaluate(() => window.canopyDesk.state().groups.length),
        0,
      );
      await press(shut);
      await dialog.waitFor({ state: "detached" });
      await waiting();
    }
  const footer = page.locator("footer");
  for (const [name, dialog] of [
    ["Settings", settings],
    ["Keyboard shortcuts", help],
  ] as const) {
    const button = footer.getByRole("button", { name });
    await button.click();
    await dialog.waitFor();
    await press("Escape");
    await dialog.waitFor({ state: "detached" });
    await button.and(page.locator(":focus")).waitFor();
  }
  // A press on the empty part takes the keyboard from the button.
  await page.mouse.click(1000, 600);
  await press("Meta+Comma");
  await settings.waitFor();
  await press("Escape");
  await settings.waitFor({ state: "detached" });
  await waiting();
  assert.ok(await create.isVisible());
  await press("Enter");
  await focused(2);
  assert.equal(await page.getByRole("dialog").count(), 0);

  // The page of tasks has keys of its own. The list opens over it, and leaves
  // what the person typed as it is.
  await page.goto(origin + "/index.html?platform=mac#overnight");
  await page.reload();
  await page.getByRole("button", { name: /^Tasks/ }).click();
  const tasks = page.getByRole("dialog", { name: "Tasks" });
  await tasks.getByRole("button", { name: "New task", exact: true }).click();
  const prompt = tasks.locator('textarea[name="instruction"]');
  await prompt.fill("Half a thought");
  for (const shut of ["Escape", "Meta+w"]) {
    await press("Meta+Slash");
    await help.waitFor();
    await press(shut);
    await help.waitFor({ state: "detached" });
    await prompt.and(page.locator(":focus")).waitFor();
    assert.equal(await prompt.inputValue(), "Half a thought");
  }

  // The list opens over Preview too, with the shortcuts about Preview. What
  // the person types takes the place of that word.
  await page.goto(origin + "/index.html?platform=mac&projects#tabs");
  await page.reload();
  await focused(1);
  await page.evaluate(() => window.canopyDesk.output(1, "\r\nSome output\r\n"));
  await page
    .locator('[data-pane="1"] .xterm-rows')
    .filter({ hasText: "Some output" })
    .waitFor();
  await press("Meta+Shift+r");
  const preview = page.getByRole("dialog", { name: "Preview" });
  const text = preview.getByRole("region", { name: "Preview content" });
  await text.waitFor();
  for (const shut of ["Escape", "Meta+w"]) {
    await press("Meta+Slash");
    await help.waitFor();
    const names = await help.locator("dt").allInnerTexts();
    assert.ok(names.includes("Find"), `about Preview: ${names}`);
    assert.ok(!names.includes("New tab"), `about Preview: ${names}`);
    await page.keyboard.type("new tab");
    await help.getByText("New tab", { exact: true }).waitFor();
    await press(shut);
    await help.waitFor({ state: "detached" });
    // The keyboard is back in the document, which is still open.
    await text.and(page.locator(":focus")).waitFor();
  }
  await press("Escape");
  await preview.waitFor({ state: "detached" });
  await focused(1);
  await press("Meta+Slash");
  await help.waitFor();
  assert.equal(await help.getByLabel("Find a shortcut").inputValue(), "");
  await press("Escape");
  await help.waitFor({ state: "detached" });
  await page.setViewportSize(size!);
  console.log(
    "Browser passed all shortcuts in view, in an empty window, over the tasks and over Preview",
  );
}
