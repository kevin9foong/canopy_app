import type { Locator, Page } from "playwright-core";
import assert from "node:assert/strict";

// A folder field completes a path as `cd` does in a terminal, with the keys
// and the separator of each system.
export async function folderComplete(
  page: Page,
  origin: string,
  capture: (name: string) => Promise<unknown>,
) {
  const size = page.viewportSize()!;
  const press = (key: string) => page.keyboard.press(key);
  const type = (text: string) => page.keyboard.type(text);
  const disk = (name: string) =>
    page.evaluate((name) => window.canopyFolders[name](), name);
  const list = page.getByRole("listbox", { name: "Suggestions" });
  const note = page.getByText("No matching folder.");
  const options = async (...names: string[]) => {
    await page.waitForFunction(
      (names) =>
        JSON.stringify(
          [...document.querySelectorAll(".folder-suggestions li")].map(
            (node) => node.textContent,
          ),
        ) === JSON.stringify(names),
      names,
    );
  };
  const holds = (id: string, value: string) =>
    page.waitForFunction(
      ([id, value]) =>
        (document.getElementById(id) as HTMLInputElement).value === value,
      [id, value],
    );
  const focused = (id: string) =>
    page.evaluate((id) => document.activeElement?.id === id, id);
  // The whole list is in the window and next to its field.
  const placed = async (field: Locator) => {
    const [box, at, size] = [
      await list.boundingBox(),
      await field.boundingBox(),
      page.viewportSize(),
    ];
    const gap = Math.max(
      box!.y - (at!.y + at!.height),
      at!.y - box!.y - box!.height,
    );
    assert.ok(gap >= 0 && gap <= 6, JSON.stringify([box, at]));
    assert.ok(
      box!.y >= 0 && box!.y + box!.height <= size!.height,
      String(box!.y),
    );
    assert.ok(
      Math.abs(box!.x - at!.x) < 1 && Math.abs(box!.width - at!.width) < 1,
    );
    // Nothing cuts it off or covers it.
    assert.ok(
      await list.evaluate((node) => {
        const { left, right, bottom, top } = node.getBoundingClientRect();
        return [top + 8, bottom - 8].every((y) =>
          node.contains(document.elementFromPoint((left + right) / 2, y)),
        );
      }),
    );
  };

  for (const [platform, root, s] of [
    ["mac", "/", "/"],
    ["other", "C:\\", "\\"],
  ]) {
    await page.setViewportSize(size!);
    await page.goto(
      origin + `/index.html?platform=${platform}&projects&${platform}#tabs`,
    );
    const work = root + "work" + s;
    const dialog = page.getByRole("dialog");
    const sidebar = page.getByRole("navigation", { name: "Terminals" });
    await page
      .locator("[data-pane] textarea:focus")
      .waitFor({ state: "attached" });
    if (!(await sidebar.isVisible()))
      await page.getByRole("button", { name: "Projects", exact: true }).click();
    await sidebar.getByRole("button", { name: "New project…" }).click();
    const id = "project-folders";
    const field = dialog.getByRole("combobox", { name: "Folders" });
    const listed = () =>
      dialog
        .getByRole("listitem")
        .evaluateAll((rows) => rows.map((row) => (row as HTMLElement).title));

    // Nothing opens before the person types, and Tab goes on as usual.
    await field.focus();
    await press("Tab");
    assert.equal(await focused(id), false);
    assert.deepEqual(await disk("asked"), []);

    // The list opens while the person types. Tab types what is common, then
    // chooses the first name, then takes it and goes into it.
    await field.focus();
    await type(root + "w");
    await options("work");
    await press("Tab");
    await holds(id, work);
    await options(
      "canopy",
      "canopy-docs",
      "My Notes",
      ...(platform === "mac" ? ["other"] : []),
      "site",
    );
    await placed(field);
    await capture("folder-complete-project-" + platform);
    // A press beside the names, as on the scrollbar, keeps the list.
    await list.click({ position: { x: 2, y: 2 } });
    assert.equal(await focused(id), true);
    assert.equal(await list.count(), 1);
    await type("C");
    await options("canopy", "canopy-docs");
    await press("Backspace");
    await type("c");
    await options("canopy", "canopy-docs");
    await press("Tab");
    await holds(id, work + "canopy");
    await options("canopy", "canopy-docs");
    await press("Tab");
    assert.equal(
      await list.getByRole("option", { selected: true }).innerText(),
      "canopy",
    );
    await press("ArrowDown");
    await press("Enter");
    await holds(id, work + "canopy-docs" + s);
    // One folder is read one time.
    assert.deepEqual(await disk("asked"), [
      root,
      work,
      work + "canopy-docs" + s,
    ]);
    // Enter adds the path, without the separator at its end.
    await press("Enter");
    assert.deepEqual(await listed(), [work + "canopy-docs"]);
    await holds(id, "");

    // Enter takes a path that is whole, also with the list open.
    await type(work + "site");
    await options("site");
    await press("Enter");
    assert.deepEqual(await listed(), [work + "canopy-docs", work + "site"]);
    assert.equal(await list.count(), 0);

    // A name with a space, by its start in small letters, with a click.
    await type(work + "my");
    await list.getByRole("option", { name: "My Notes" }).click();
    await holds(id, work + "My Notes" + s);
    assert.equal(await focused(id), true);

    // A Tab that comes before the answer waits for it.
    await field.fill("");
    await field.blur();
    await field.focus();
    await disk("hold");
    await type(work + "si");
    await press("Tab");
    assert.equal(await focused(id), true);
    await disk("release");
    await holds(id, work + "site" + s);

    // Tab says that nothing matches. The next one leaves the field.
    await field.fill(work + "nowhere");
    await press("Tab");
    await note.waitFor();
    assert.equal(await focused(id), true);
    await press("Tab");
    assert.equal(await focused(id), false);
    assert.equal(await note.count(), 0);

    // Escape closes only the list. Home is `~`, and hidden folders need the
    // start of their name.
    await field.fill("~");
    await options("~");
    await press("Tab");
    await holds(id, "~" + s);
    await options("Desktop", "Documents", ...(s === "/" ? ["work"] : []));
    await type(s === "/" ? "." : "app");
    await options(s === "/" ? ".config" : "AppData");
    await press("Escape");
    await list.waitFor({ state: "detached" });
    assert.equal(await dialog.count(), 1);

    // A drive has a separator after it, and a network path is not read.
    if (platform === "other") {
      await field.fill("c:");
      await options("c:");
      await disk("asked");
      for (const path of ["\\\\server\\share\\", "//server/share/"]) {
        await field.fill(path);
        assert.equal(await list.count(), 0);
      }
      assert.deepEqual(await disk("asked"), []);
      await field.fill("C:/work/ca");
      await options("canopy", "canopy-docs");
      await press("ArrowUp");
      await press("Tab");
      await holds(id, "C:/work/canopy-docs/");
    }

    // In a small window the list goes where it has room.
    await page.setViewportSize({ width: 450, height: 340 });
    await field.fill(work);
    await list.waitFor();
    await placed(field);
    await press("Escape");
    await press("Escape");
    await dialog.waitFor({ state: "detached" });
  }

  // The folder of a task completes in the same way.
  await page.setViewportSize({ width: 1120, height: 860 });
  await page.goto(origin + "/index.html?platform=mac&task#overnight");
  const tasks = page.getByRole("dialog", { name: "Tasks" });
  await page.getByRole("button", { name: /^Tasks/ }).click();
  await tasks.locator('[data-task="1"]').waitFor();
  await tasks.getByRole("button", { name: "New task", exact: true }).click();
  const form = tasks.getByRole("complementary", { name: "New task" });
  const folder = form.getByLabel("Folder");
  await form.locator('textarea[name="instruction"]').fill("Fix it");
  await folder.fill("/work/can");
  await options("canopy", "canopy-docs");
  await placed(folder);
  await capture("folder-complete-task");
  await press("ArrowDown");
  await press("Enter");
  await holds("task-cwd", "/work/canopy/");
  await options("src", "tests");
  await form.getByRole("button", { name: "Save task", exact: true }).click();
  await tasks.getByRole("complementary", { name: "Fix it" }).waitFor();
  assert.equal(
    await page.evaluate(() => window.agents.saved(7).cwd),
    "/work/canopy/",
  );
  await page.setViewportSize(size!);
  console.log("Browser passed folder completion on macOS and Windows keys");
}
