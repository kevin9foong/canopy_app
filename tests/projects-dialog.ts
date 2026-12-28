import { deskDriver } from "./desk-driver.ts";
import type { Locator, Page } from "playwright-core";
import assert from "node:assert/strict";

// A person can edit a project and delete it, and can choose its folders in
// the folder picker.
export async function projectsDialog(page: Page, origin: string) {
  const key = "canopy.navigation.v1";
  const press = (keys: string) => page.keyboard.press(keys);
  const sidebar = page.getByRole("navigation", { name: "Terminals" });
  const heading = (name: string) =>
    sidebar.getByRole("heading", { name, exact: true });
  const headings = () => sidebar.getByRole("heading").allTextContents();
  // The terminals that the sidebar lists under a heading.
  const under = (name: string) =>
    sidebar
      .locator(".project-section")
      .filter({ has: page.getByRole("heading", { name, exact: true }) })
      .getByRole("button", { name: /^Terminal \d+$/ })
      .evaluateAll((rows) => rows.map((row) => row.getAttribute("aria-label")));
  const focused = (id: number) =>
    page
      .locator(`[data-pane="${id}"][data-focused=true] textarea:focus`)
      .waitFor({ state: "attached" });
  const desk = deskDriver(page);
  const dialog = page.getByRole("dialog");
  const named = dialog.getByLabel("Name", { exact: true });
  const field = dialog.getByRole("combobox", { name: "Folders" });
  // The folders that the dialog lists, by their full path.
  const listed = () =>
    dialog
      .getByRole("listitem")
      .evaluateAll((rows) => rows.map((row) => (row as HTMLElement).title));
  const remove = (path: string) => button("Remove " + path).click();
  const type = async (path: string) => {
    await field.fill(path);
    await press("Enter");
  };
  const button = (name: string) =>
    dialog.getByRole("button", { name, exact: true });
  const edit = (name: string) =>
    sidebar.getByRole("button", { name: "Edit project " + name, exact: true });
  const alert = (text: string) =>
    dialog.getByRole("alert").filter({ hasText: text });
  const closed = () => dialog.waitFor({ state: "detached" });
  const onNow = async (control: Locator) =>
    assert.ok(
      await control.evaluate(
        (node: Element) => node === document.activeElement,
      ),
    );
  const fieldFocused = () =>
    page.waitForFunction(
      () => document.activeElement?.id === "project-folders",
    );

  await page.goto(origin + "/index.html?platform=mac&projects#tabs");
  await page.reload();
  await page.evaluate((key) => localStorage.removeItem(key), key);
  await page.reload();
  await focused(1);

  // The first screen has a button that says Projects, and it leads to them.
  const footer = page.getByRole("button", { name: "Projects", exact: true });
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 1120, height: 720 });
  assert.equal(await footer.innerText(), "Projects");
  // A small window leaves the room for the name of a tab that waits. The
  // button keeps its name.
  await page.setViewportSize({ width: 640, height: 480 });
  assert.equal(await footer.innerText(), "");
  await page.setViewportSize(size!);
  await footer.click();

  // A new project takes folders from the picker and typed lines.
  await sidebar.getByRole("button", { name: "New project…" }).click();
  await dialog.getByRole("heading", { name: "New project" }).waitFor();
  assert.equal(await button("Delete project…").count(), 0);
  await named.fill("Atlas");
  await desk("picks", ["/code/atlas-web"]);
  await button("Choose folders…").click();
  await fieldFocused();
  assert.deepEqual(await listed(), ["/code/atlas-web"]);
  // A path that is still in the field goes in with the project.
  await page.keyboard.type(" /code/atlas-api ");
  await button("Create").click();
  await closed();
  await focused(1);
  await desk("addProject", "Borealis", []);
  await heading("Borealis").waitFor();
  // Tabs with no project have nothing to edit.
  assert.equal(await sidebar.locator(".edit-project").count(), 2);
  await sidebar.getByRole("button", { name: "New tab in atlas-web" }).click();
  await focused(2);
  assert.deepEqual(await under("Atlas"), ["Terminal 2"]);

  // The fields hold the project, and what the person types stays while the
  // list refreshes.
  await edit("Atlas").click();
  await dialog.getByRole("heading", { name: "Edit project" }).waitFor();
  assert.equal(await named.inputValue(), "Atlas");
  assert.deepEqual(await listed(), ["/code/atlas-web", "/code/atlas-api"]);
  await type("/code/typed");
  assert.equal(await field.inputValue(), "");
  await desk("renameProject", "Borealis", "Bravo");
  await heading("Bravo").waitFor();
  const typed = ["/code/atlas-web", "/code/atlas-api", "/code/typed"];
  assert.deepEqual(await listed(), typed);
  assert.equal(await named.inputValue(), "Atlas");

  // The picker adds what is not listed, and nothing when the person cancels.
  await desk("picks", ["/code/atlas-web", "/code/atlas-docs"]);
  await button("Choose folders…").click();
  await fieldFocused();
  const chosen = [...typed, "/code/atlas-docs"];
  assert.deepEqual(await listed(), chosen);
  await desk("picks", []);
  await button("Choose folders…").click();
  await fieldFocused();
  assert.deepEqual(await listed(), chosen);
  assert.equal(await dialog.getByRole("alert").count(), 0);
  await desk("picks", "The folder picker did not open");
  await button("Choose folders…").click();
  await alert("The folder picker did not open").waitFor();
  assert.deepEqual(await listed(), chosen);

  // The dialog waits while the picker is open.
  await desk("picks", []);
  await desk("holdStep", "choose");
  await button("Choose folders…").click();
  await page.waitForFunction(() => window.canopyDesk.waits("choose"));
  for (const name of [
    "Choose folders…",
    "Delete project…",
    "Cancel",
    "Save",
    "Remove /code/typed",
  ])
    assert.equal(await button(name).isDisabled(), true, name);
  for (let i = 0; i < 6; i++) await press("Escape");
  assert.equal(await dialog.count(), 1);
  await desk("letGo", "choose");
  await dialog.locator('button[type="submit"]:enabled').waitFor();
  await fieldFocused();

  // A save that fails keeps the dialog and what is in it.
  await named.fill("bravo");
  await button("Save").click();
  await alert(
    "A project named “bravo” already exists. Choose another name.",
  ).waitFor();
  // The button that had the keyboard was off while the save ran. The name
  // takes the keyboard, so that the person can type another one.
  await onNow(named);
  assert.equal(await named.inputValue(), "bravo");
  assert.deepEqual(await listed(), chosen);
  // The message is about the old name, so it goes with the next letter.
  await press("End");
  await press("x");
  assert.equal(await dialog.getByRole("alert").count(), 0);
  await press("Backspace");

  // A folder that is gone says what to do, and the place to do it has the
  // keyboard: after a press on Save, and after Enter in the name.
  await desk("loseFolder", "/code/gone");
  const gone = alert(
    "Could not find /code/gone. Check the path, or choose the folder again",
  );
  await field.fill("/code/gone");
  await button("Save").click();
  await gone.waitFor();
  await onNow(field);
  assert.equal(await field.inputValue(), "/code/gone");
  await named.fill("Cedar");
  await press("Enter");
  await gone.waitFor();
  await onNow(field);
  await field.fill("");

  // A saved project keeps its place, and the terminal its folder.
  await named.fill("Cedar");
  // A folder that is removed and added again is the same folder.
  for (const path of chosen) await remove(path);
  await fieldFocused();
  assert.deepEqual(await listed(), []);
  // Several lines that are pasted are several folders, each one time.
  await field.evaluate((node) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData(
      "text/plain",
      "/code/atlas-docs\r\n\n/code/atlas-web\n/code/atlas-docs\n",
    );
    node.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  assert.deepEqual(await listed(), ["/code/atlas-docs", "/code/atlas-web"]);
  await button("Save").click();
  await closed();
  await focused(2);
  await heading("Cedar").waitFor();
  assert.deepEqual(await headings(), ["No project", "Cedar", "Bravo"]);
  assert.deepEqual(await under("Cedar"), ["Terminal 2"]);

  // A long list scrolls to the folder that was added, inside the dialog.
  await edit("Cedar").click();
  for (let i = 0; i < 8; i++) await type("/code/service-" + i);
  assert.ok(
    await dialog
      .getByRole("listitem")
      .last()
      .evaluate((row) => {
        const box = row.getBoundingClientRect();
        const list = row.parentElement;
        const seen = list!.getBoundingClientRect();
        return (
          list!.scrollHeight > list!.clientHeight &&
          box.bottom <= seen.bottom + 1 &&
          box.top >= seen.top
        );
      }),
  );
  // Only the answer has the look of the answer.
  for (const palette of ["dark", "light"]) {
    await page.evaluate((palette) => {
      if (palette === "light")
        document.documentElement.dataset.palette = palette;
    }, palette);
    const fills = await dialog.getByRole("button").evaluateAll((nodes) => {
      const fill = (node: Element) => getComputedStyle(node).backgroundColor;
      return nodes.filter((node) => fill(node) === fill(nodes.at(-1)!)).length;
    });
    assert.equal(fills, 1, palette);
  }
  await page.evaluate(() => delete document.documentElement.dataset.palette);
  await button("Cancel").click();
  await closed();

  // Delete asks first. Escape keeps the project, and what was typed.
  await edit("Cedar").click();
  await named.fill("Cypress");
  await type("/code/cypress");
  await field.fill("/code/half");
  const folders = await listed();
  await button("Delete project…").click();
  const question = page.getByRole("dialog", { name: "Delete “Cedar”?" });
  await question.waitFor();
  await question
    .getByText(
      "Its terminals keep running, with no project. " +
        "The folders and their files stay on your computer.",
    )
    .waitFor();
  assert.deepEqual(await question.getByRole("button").allTextContents(), [
    "Cancel",
    "Delete project",
  ]);
  await press("Escape");
  await question.waitFor({ state: "detached" });
  assert.equal(await named.inputValue(), "Cypress");
  assert.equal(await field.inputValue(), "/code/half");
  assert.deepEqual(await listed(), folders);
  await press("Escape");
  await closed();
  await focused(2);
  assert.deepEqual(await headings(), ["No project", "Cedar", "Bravo"]);

  // A delete that fails says so, and the answer keeps the keyboard.
  await edit("Cedar").click();
  await button("Delete project…").click();
  await desk("holdStep", "delete");
  await button("Delete project").click();
  await page.waitForFunction(() => window.canopyDesk.waits("delete"));
  assert.equal(await button("Delete project").isDisabled(), true);
  await desk("letGo", "delete", true);
  await alert("Could not delete the project. Try again.").waitFor();
  await onNow(button("Delete project"));

  // The terminal of a deleted project runs on with no project.
  await button("Delete project").click();
  await closed();
  await focused(2);
  assert.deepEqual(await headings(), ["No project", "Bravo"]);
  assert.deepEqual(await under("No project"), ["Terminal 1", "Terminal 2"]);
  await page.keyboard.type("still here");
  await page.waitForFunction(() => window.canopyDesk.typed(2) === "still here");

  // A project with no folder asks for one, by pointer and by keyboard, and
  // the field for the folder has the keyboard then.
  const ask = sidebar.getByRole("button", { name: "Add a folder to Bravo" });
  assert.equal(await ask.innerText(), "Add a folder…");
  await press("Meta+Shift+s");
  await press("End");
  await press("ArrowUp");
  await onNow(ask);
  await press("Enter");
  await dialog.getByRole("heading", { name: "Edit project" }).waitFor();
  await fieldFocused();
  await type("/code/bravo");
  await press("Enter");
  await closed();
  await sidebar.getByRole("button", { name: "New tab in bravo" }).waitFor();
  assert.equal(await ask.count(), 0);

  // The first folder names a project that has no name: one from the picker,
  // and one that is still in its field. A name that is there stays.
  await sidebar.getByRole("button", { name: "New project…" }).click();
  await desk("picks", ["/code/delta", "/code/echo"]);
  await button("Choose folders…").click();
  await fieldFocused();
  assert.equal(await named.inputValue(), "delta");
  await type("/code/foxtrot");
  assert.equal(await named.inputValue(), "delta");
  await button("Create").click();
  await closed();
  await heading("delta").waitFor();
  await sidebar.getByRole("button", { name: "New project…" }).click();
  await field.fill("/code/golf/");
  await button("Create").click();
  await closed();
  await heading("golf").waitFor();
  await sidebar.getByRole("button", { name: "New tab in golf" }).waitFor();
  // A name that the person takes out is the name of the folder again.
  await edit("golf").click();
  await named.fill("Hotel");
  await named.fill(" ");
  await button("Save").click();
  await closed();
  await heading("golf").waitFor();
  // With no name and no folder there is nothing to make. The dialog says
  // what it needs until the person types.
  await sidebar.getByRole("button", { name: "New project…" }).click();
  await button("Create").click();
  await alert("Type a name or add a folder.").waitFor();
  await onNow(named);
  await press("I");
  assert.equal(await dialog.getByRole("alert").count(), 0);
  await button("Cancel").click();
  await closed();

  // A whole path in the name of a project with no folder is its folder. When
  // Canopy refuses it, the path is where the person can put it right.
  await press("Meta+Shift+o");
  await named.fill("/code/gone");
  await press("Enter");
  await gone.waitFor();
  await onNow(field);
  assert.equal(await field.inputValue(), "/code/gone");
  assert.equal(await named.inputValue(), "gone");
  await field.fill("");
  await named.fill("~/work/november/");
  await press("Enter");
  await closed();
  await heading("november").waitFor();
  await sidebar.getByRole("button", { name: "New tab in november" }).waitFor();
  // Beside a folder it is a name, as any other text.
  await press("Meta+Shift+o");
  await type("/code/oscar");
  await named.fill("/oscar");
  await press("Enter");
  await closed();
  await heading("/oscar").waitFor();

  // A path that is not whole does not go in the list: typed, pasted among
  // others, or still in the field. The dialog names it, and the text stays.
  await sidebar.getByRole("button", { name: "New project…" }).click();
  const refused = (path: string) =>
    alert(`Use the full path of “${path}”, such as ~/code/app.`).waitFor();
  await type("not/a/path");
  await refused("not/a/path");
  assert.equal(await field.inputValue(), "not/a/path");
  await press("Home");
  await page.keyboard.type("/");
  assert.equal(await dialog.getByRole("alert").count(), 0);
  await press("Enter");
  await field.evaluate((node) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "~/code/kilo\nlima/api\n");
    node.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await refused("lima/api");
  await field.fill("mike");
  await button("Create").click();
  await refused("mike");
  await onNow(field);
  await type("C:\\code\\mike");
  await type("~");
  assert.deepEqual(await listed(), ["/not/a/path", "C:\\code\\mike", "~"]);
  await button("Cancel").click();
  await closed();

  // Escape keeps what was typed for the next time, and says that it is not
  // saved. Cancel drops it. The key opens the dialog, with no sidebar too.
  const unsaved = dialog.getByText("Not saved yet.");
  await press("Meta+b");
  await sidebar.waitFor({ state: "detached" });
  await press("Meta+Shift+o");
  assert.equal(await named.inputValue(), "");
  assert.equal(await unsaved.count(), 0);
  await named.fill("India");
  await type("/code/india");
  await field.fill("/code/ha");
  await press("Escape");
  await press("Escape");
  await closed();
  await focused(2);
  await press("Meta+Shift+o");
  await unsaved.waitFor();
  assert.equal(await named.inputValue(), "India");
  assert.equal(await field.inputValue(), "/code/ha");
  assert.deepEqual(await listed(), ["/code/india"]);
  await button("Cancel").click();
  await closed();
  await press("Meta+Shift+o");
  assert.equal(await named.inputValue(), "");
  assert.deepEqual(await listed(), []);
  assert.equal(await unsaved.count(), 0);
  // Making the project opens the sidebar on it. The next one starts empty.
  await press("Tab");
  await type("/code/india");
  await press("Enter");
  await closed();
  await heading("india").waitFor();
  await press("Meta+Shift+o");
  assert.equal(await named.inputValue(), "");
  await press("Escape");
  await closed();
  // A change to a project is kept for that project only.
  await edit("golf").click();
  await named.fill("Juliet");
  await press("Escape");
  await closed();
  await edit("india").click();
  assert.equal(await named.inputValue(), "india");
  await press("Escape");
  await edit("golf").click();
  await unsaved.waitFor();
  assert.equal(await named.inputValue(), "Juliet");
  await button("Save").click();
  await closed();
  await heading("Juliet").waitFor();
  await edit("Juliet").click();
  assert.equal(await unsaved.count(), 0);
  await press("Escape");
  await closed();

  // A new project shows in a long list too, with its folder. The tab in use
  // is at the other end.
  const shown = (locator: Locator) =>
    locator.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const list = node.closest("nav")!.getBoundingClientRect();
      return box.top >= list.top && box.bottom <= list.bottom;
    });
  for (let n = 1; n <= 9; n++) {
    await press("Meta+Shift+o");
    await press("Tab");
    await type("/code/repo" + n);
    await press("Enter");
    await closed();
    await focused(2);
    assert.ok(await shown(heading("repo" + n)), "repo" + n);
    assert.ok(
      await shown(sidebar.getByRole("button", { name: "New tab in repo" + n })),
    );
  }

  // A long name wraps beside its button.
  const long = "Public-services-and-infrastructure-development-workspace";
  await desk("renameProject", "Bravo", long);
  await heading(long).waitFor();
  assert(
    await sidebar.evaluate((node) => node.scrollWidth <= node.clientWidth),
  );
  const [name, pencil] = [
    await heading(long).boundingBox(),
    await edit(long).boundingBox(),
  ];
  assert(name!.x + name!.width <= pencil!.x, JSON.stringify([name, pencil]));
  await page.evaluate((key) => localStorage.removeItem(key), key);
  console.log("Browser passed project edit, delete and the folder picker");
}
