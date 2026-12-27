import assert from "node:assert/strict";

// A person can edit a project and delete it, and can choose its folders in
// the folder picker.
export async function projectsDialog(page, origin) {
  const key = "canopy.navigation.v1";
  const press = (keys) => page.keyboard.press(keys);
  const sidebar = page.getByRole("navigation", { name: "Terminals" });
  const heading = (name) => sidebar.getByRole("heading", { name, exact: true });
  const headings = () => sidebar.getByRole("heading").allTextContents();
  // The terminals that the sidebar lists under a heading.
  const under = (name) =>
    sidebar
      .locator(".project-section")
      .filter({ has: page.getByRole("heading", { name, exact: true }) })
      .getByRole("button", { name: /^Terminal \d+$/ })
      .evaluateAll((rows) => rows.map((row) => row.getAttribute("aria-label")));
  const focused = (id) =>
    page
      .locator(`[data-pane="${id}"][data-focused=true] textarea:focus`)
      .waitFor({ state: "attached" });
  const desk = (name, ...args) =>
    page.evaluate(
      ([name, args]) => window.canopyDesk[name](...args),
      [name, args],
    );
  const dialog = page.getByRole("dialog");
  const named = dialog.getByLabel("Project name");
  const folders = dialog.getByRole("textbox", { name: "Repository folders" });
  const button = (name) => dialog.getByRole("button", { name, exact: true });
  const edit = (name) =>
    sidebar.getByRole("button", { name: "Edit project " + name, exact: true });
  const alert = (text) => dialog.getByRole("alert").filter({ hasText: text });
  const closed = () => dialog.waitFor({ state: "detached" });
  const fieldFocused = () =>
    page.waitForFunction(
      () => document.activeElement?.id === "project-folders",
    );

  await page.goto(origin + "/index.html?platform=mac&projects#tabs");
  await page.reload();
  await page.evaluate((key) => localStorage.removeItem(key), key);
  await page.reload();
  await focused(1);
  await press("Meta+b");

  // A new project takes folders from the picker and typed lines.
  await sidebar.getByRole("button", { name: "New project…" }).click();
  await dialog.getByRole("heading", { name: "New project" }).waitFor();
  await dialog
    .getByText("Choose folders, or enter one full path per line.")
    .waitFor();
  assert.equal(await button("Delete project…").count(), 0);
  await named.fill("Atlas");
  await desk("picks", ["/code/atlas-web"]);
  await button("Choose folders…").click();
  await fieldFocused();
  assert.equal(await folders.inputValue(), "/code/atlas-web");
  await press("End");
  await page.keyboard.type("\n/code/atlas-api");
  await button("Create project").click();
  await closed();
  await focused(1);
  await desk("addProject", "Borealis", []);
  await heading("Borealis").waitFor();
  // Scratch has nothing to edit.
  assert.equal(await sidebar.locator(".edit-project").count(), 2);
  await sidebar.getByRole("button", { name: "Open atlas-web" }).click();
  await focused(2);
  assert.deepEqual(await under("Atlas"), ["Terminal 2"]);

  // The fields hold the project, and what the person types stays while the
  // list refreshes.
  await edit("Atlas").click();
  await dialog.getByRole("heading", { name: "Edit project" }).waitFor();
  assert.equal(await named.inputValue(), "Atlas");
  assert.equal(await folders.inputValue(), "/code/atlas-web\n/code/atlas-api");
  await folders.fill("/code/atlas-web\n/code/atlas-api\n/code/typed");
  await desk("renameProject", "Borealis", "Bravo");
  await heading("Bravo").waitFor();
  const typed = "/code/atlas-web\n/code/atlas-api\n/code/typed";
  assert.equal(await folders.inputValue(), typed);
  assert.equal(await named.inputValue(), "Atlas");

  // The picker adds what is not listed, and nothing when the person cancels.
  await desk("picks", ["/code/atlas-web", "/code/atlas-docs"]);
  await button("Choose folders…").click();
  await fieldFocused();
  const chosen = typed + "\n/code/atlas-docs";
  assert.equal(await folders.inputValue(), chosen);
  await desk("picks", []);
  await button("Choose folders…").click();
  await fieldFocused();
  assert.equal(await folders.inputValue(), chosen);
  assert.equal(await dialog.getByRole("alert").count(), 0);
  await desk("picks", "The folder picker did not open");
  await button("Choose folders…").click();
  await alert("The folder picker did not open").waitFor();
  assert.equal(await folders.inputValue(), chosen);

  // The dialog waits while the picker is open.
  await desk("picks", []);
  await desk("holdStep", "choose");
  await button("Choose folders…").click();
  await page.waitForFunction(() => window.canopyDesk.waits("choose"));
  for (const name of [
    "Choose folders…",
    "Delete project…",
    "Cancel",
    "Save project",
  ])
    assert.equal(await button(name).isDisabled(), true, name);
  await press("Escape");
  assert.equal(await dialog.count(), 1);
  await desk("letGo", "choose");
  await dialog.locator('button[type="submit"]:enabled').waitFor();
  await fieldFocused();

  // A save that fails keeps the dialog and what is in it.
  await named.fill("bravo");
  await button("Save project").click();
  await alert("project name already exists").waitFor();
  assert.equal(await named.inputValue(), "bravo");
  assert.equal(await folders.inputValue(), chosen);

  // A saved project keeps its place, and the terminal its folder.
  await named.fill("Cedar");
  await folders.fill("/code/atlas-docs\n/code/atlas-web");
  await button("Save project").click();
  await closed();
  await focused(2);
  await heading("Cedar").waitFor();
  assert.deepEqual(await headings(), ["Scratch", "Cedar", "Bravo"]);
  assert.deepEqual(await under("Cedar"), ["Terminal 2"]);

  // Delete asks first, and Escape keeps the project.
  await edit("Cedar").click();
  await button("Delete project…").click();
  const question = page.getByRole("dialog", { name: "Delete “Cedar”?" });
  await question.waitFor();
  await question
    .getByText(
      "Its terminals keep running and move to Scratch. " +
        "The folders and their files stay on your computer.",
    )
    .waitFor();
  assert.deepEqual(await question.getByRole("button").allTextContents(), [
    "Cancel",
    "Delete project",
  ]);
  await press("Escape");
  await closed();
  await focused(2);
  assert.deepEqual(await headings(), ["Scratch", "Cedar", "Bravo"]);

  // The terminal of a deleted project runs on under Scratch.
  await edit("Cedar").click();
  await button("Delete project…").click();
  await button("Delete project").click();
  await closed();
  await focused(2);
  assert.deepEqual(await headings(), ["Scratch", "Bravo"]);
  assert.deepEqual(await under("Scratch"), ["Terminal 1", "Terminal 2"]);
  await page.keyboard.type("still here");
  await page.waitForFunction(() => window.canopyDesk.typed(2) === "still here");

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
  assert(name.x + name.width <= pencil.x, JSON.stringify([name, pencil]));
  await page.evaluate((key) => localStorage.removeItem(key), key);
  console.log("Browser passed project edit, delete and the folder picker");
}
