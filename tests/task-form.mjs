import assert from "node:assert/strict";

// A person writes a task for an agent on macOS: they paste images into the
// prompt and choose the folder from the project or with the system picker.
export async function taskForm(page, origin, capture) {
  await page.setViewportSize({ width: 1120, height: 860 });
  await page.goto(origin + "/index.html?platform=mac#overnight");
  await page.reload();
  const tasks = page.getByRole("dialog", { name: "Tasks" });
  const panel = (name) => tasks.getByRole("complementary", { name });
  const button = (name, inside = tasks) =>
    inside.getByRole("button", { name, exact: true });
  await page.getByRole("button", { name: /^Tasks/ }).click();
  await tasks.locator('[data-task="1"]').waitFor();

  // The form of the next task shows what it starts after, also in a low
  // window. The other tasks are in view under it.
  const form = panel("New task");
  await page.setViewportSize({ width: 1120, height: 720 });
  await tasks.locator('[data-task="5"]').hover();
  await button("Add a task after Run the linter").click();
  const after = form.getByRole("group", { name: "Start after" });
  const before = after.getByRole("checkbox");
  assert.equal(await before.count(), 5);
  assert(await before.first().isChecked());
  await after.getByText("Run the linter").waitFor();
  const [box, last] = await Promise.all([
    after.boundingBox(),
    before.last().boundingBox(),
  ]);
  assert(last.y + last.height <= box.y + box.height, "Show each task");
  // The others are chain by chain, under the first task of the chain. It is
  // there once, also when it is the one that the form opened with.
  const group = after.getByRole("group", { name: "Chain of 4 tasks" });
  const inChain = () => group.getByRole("checkbox").count();
  assert.equal(await inChain(), 4);
  await capture("task-start-after");
  await button("Cancel", form).click();
  await tasks.locator('[data-task="1"]').hover();
  await button("Add a task after Research the schema").click();
  assert(await before.first().isChecked());
  assert.equal(await inChain(), 4);
  assert(await group.getByLabel("Research the schema").isChecked());
  assert.equal(await after.getByText("Research the schema").count(), 1);
  // A task that is chosen stays at its place in the chain.
  await button("Cancel", form).click();
  await tasks.locator('[data-task="4"]').hover();
  await button("Add a task after Review both").click();
  assert.equal(await inChain(), 4);
  assert(await group.getByRole("checkbox").last().isChecked());
  assert(await group.getByLabel("Review both").isChecked());
  // The next check starts with a form of its own, so nothing is changed here.
  assert.equal(await group.getByLabel("Review both").count(), 1);
  await button("Cancel", form).click();
  await page.setViewportSize({ width: 1120, height: 860 });
  await button("New task").click();

  const prompt = form.locator("textarea");
  const folder = form.getByLabel("Folder");
  // A paste of `draw`, a picture of this size, beside these texts. Resolves
  // to true when the page left the paste to the browser.
  const paste = (width, height, type = "image/png", texts = {}) =>
    prompt.evaluate(
      async (node, { width, height, type, texts }) => {
        const canvas = document.createElement("canvas");
        Object.assign(canvas, { width, height });
        const context = canvas.getContext("2d");
        context.fillStyle = "#ff8c00";
        context.fillRect(0, 0, width, height / 2);
        context.fillStyle = "#00a0a0";
        context.fillRect(0, height / 2, width, height / 2);
        const blob = await new Promise((done) => canvas.toBlob(done));
        const data = new DataTransfer();
        data.items.add(new File([blob], "image", { type }));
        for (const [kind, text] of Object.entries(texts))
          data.setData(kind, text);
        return node.dispatchEvent(
          new ClipboardEvent("paste", {
            clipboardData: data,
            bubbles: true,
            cancelable: true,
          }),
        );
      },
      { width, height, type, texts },
    );
  const drawn = (count) =>
    page.waitForFunction((count) => {
      const images = [...document.querySelectorAll(".side .task-images img")];
      return images.length === count && images.every((i) => i.naturalWidth);
    }, count);

  // The folder of the terminal in use comes first, not the first folder.
  assert.equal(await folder.inputValue(), "/work/site");
  const text = () => prompt.inputValue();
  const cursor = (at) =>
    prompt.evaluate((node, at) => node.setSelectionRange(at, at), at);

  // An image leaves a marker at the cursor, also in the middle of the text.
  // A large image gets smaller, and one of a type that no agent takes
  // becomes a PNG.
  await prompt.fill("Turn this, into this");
  await cursor("Turn this".length);
  assert.equal(await paste(300, 200), false);
  await drawn(1);
  assert.equal(await text(), "Turn this [Image #1], into this");
  await cursor((await text()).length);
  await paste(4000, 1000);
  await page.keyboard.type("or ");
  await paste(40, 40, "image/bmp");
  await drawn(3);
  const all = "Turn this [Image #1], into this [Image #2] or [Image #3] ";
  assert.equal(await text(), all);
  // Undo takes the marker back, as it does for typed text.
  await page.evaluate(() => document.execCommand("undo"));
  assert.equal(await text(), all.replace("[Image #3] ", ""));
  await page.evaluate(() => document.execCommand("redo"));
  assert.equal(await text(), all);
  // Formatted text comes with a picture of it. The text is what counts.
  const formatted = { "text/plain": "a", "text/html": "<b>a</b>" };
  assert.equal(await paste(9, 9, "image/png", formatted), true);
  await capture("task-form");

  // An image that goes takes its markers with it. The others keep their
  // numbers, and a number does not come back while the text can name it.
  await button("Remove image 1", form).click();
  await drawn(2);
  const kept = "Turn this, into this [Image #2] or [Image #3] ";
  assert.equal(await text(), kept);
  await prompt.evaluate((node) => {
    const data = new DataTransfer();
    data.items.add(new File(["damaged"], "image", { type: "image/png" }));
    node.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true }),
    );
  });
  await form.getByText("Could not read the pasted image.").waitFor();
  assert.equal((await text()).trim(), kept.trim());
  await drawn(2);

  // The list and the picker fill the field, and a path can still be typed.
  await form.getByLabel("From this project").selectOption("/work/canopy");
  assert.equal(await folder.inputValue(), "/work/canopy");
  await button("Choose…", form).click();
  assert.equal(await folder.inputValue(), "/work/canopy");
  await page.evaluate(() => (window.agents.picks = ["/work/other"]));
  await button("Choose…", form).click();
  await page.waitForFunction(
    () => document.querySelector("#task-cwd").value === "/work/other",
  );

  // A command gets the path of each image as one word, and an agent gets the
  // marker back. Removing the image takes its path out as well.
  const file = (n) => `/profile/task\\ images/${n}`;
  const mode = (name) => form.getByText(name, { exact: true }).click();
  await mode("Command");
  await drawn(2);
  // The small image can be ready before the large one, so the paths can have
  // either order. Each marker gives its place to the path of its own image.
  const command = await form
    .getByLabel("Which command should run?")
    .inputValue();
  const paths = command.match(/\/profile\/task\\ images\/\d+/g);
  assert.equal(
    command,
    kept.replace("[Image #2]", paths[0]).replace("[Image #3]", paths[1]),
  );
  assert.deepEqual(
    await page.evaluate(
      (paths) => Promise.all(paths.map((path) => window.agents.image(path))),
      paths.map((path) => path.replace("\\ ", " ")),
    ),
    ["image/png 2000x500", "image/png 40x40"],
  );
  assert.equal(
    await form
      .getByRole("radio", { name: "Command" })
      .evaluate((node) => node === document.activeElement),
    true,
  );
  await paste(20, 20);
  await drawn(3);
  await page.waitForFunction(
    (path) => document.querySelector(".side textarea").value.includes(path),
    file(4),
  );
  await button("Remove image 4", form).click();
  await drawn(2);
  await mode("Codex");
  assert.equal((await text()).trim(), kept.trim());
  await button("Save task", form).click();

  // The saved task shows its images, and editing keeps them.
  await panel(kept.trim()).waitFor();
  await drawn(2);
  const saved = await page.evaluate(async () => {
    const { images, cwd, instruction } = window.agents.saved(7);
    return {
      cwd,
      instruction: instruction.trim(),
      numbers: images.map((image) => image.number),
      images: await Promise.all(
        images.map((image) => window.agents.image(image.path)),
      ),
    };
  });
  assert.deepEqual(saved, {
    cwd: "/work/other",
    instruction: kept.trim(),
    numbers: [2, 3],
    images: ["image/png 2000x500", "image/png 40x40"],
  });
  await button("Edit", panel(kept.trim())).click();
  await drawn(2);
  await button("Save task", panel("Edit task")).click();
  await panel(kept.trim()).waitFor();
  await drawn(2);

  // The prompt completes as the tool that runs it does: skills and files as
  // the person types for an agent, and Tab for a command.
  await button("New task").click();
  const list = form.getByRole("listbox", { name: "Suggestions" });
  const chosen = () => list.getByRole("option", { selected: true }).innerText();
  const gone = () => list.waitFor({ state: "detached" });
  await form.getByText("Claude Code", { exact: true }).click();
  await prompt.fill("");
  await prompt.pressSequentially("/re");
  await list.waitFor();
  assert.match(await chosen(), /^\/review\s+Review a pull request$/);
  await capture("task-suggestions");
  await page.keyboard.press("ArrowDown");
  assert.match(await chosen(), /^\/release/);
  await page.keyboard.press("Enter");
  await gone();
  assert.equal(await text(), "/release ");
  await prompt.pressSequentially("of @src");
  await list.getByRole("option").click();
  assert.equal(await text(), "/release of @src/board.tsx ");
  // Escape closes only the list.
  await prompt.pressSequentially("@s");
  await list.waitFor();
  await page.keyboard.press("Escape");
  await gone();
  assert.equal(await text(), "/release of @src/board.tsx @s");
  await mode("Codex");
  await prompt.fill("");
  await prompt.pressSequentially("Use $r");
  await list.waitFor();
  await page.keyboard.press("Tab");
  assert.equal(await text(), "Use $review ");

  await mode("Command");
  await prompt.fill("");
  await prompt.pressSequentially("git c");
  assert.equal(await list.count(), 0);
  await page.keyboard.press("Tab");
  await list.waitFor();
  assert.equal(await text(), "git che");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Tab");
  assert.equal(await text(), "git cherry-pick ");
  await prompt.pressSequentially("s");
  await page.keyboard.press("Tab");
  await page.waitForFunction(() =>
    document.querySelector(".side textarea").value.endsWith(" src/"),
  );
  // With nothing to complete, the next Tab leaves the field.
  const focused = () =>
    prompt.evaluate((node) => node === document.activeElement);
  await prompt.pressSequentially("zz");
  await page.keyboard.press("Tab");
  await form.getByText("No completions.").waitFor();
  assert.equal(await focused(), true);
  await page.keyboard.press("Tab");
  assert.equal(await focused(), false);

  // A folder that is gone is marked at its own field when the person leaves
  // it. The prompt completes all the same.
  const problem = form.locator(".task-folder").getByRole("alert");
  await prompt.fill("git ch");
  await folder.fill("/work/gone");
  assert.equal(await problem.count(), 0);
  await prompt.focus();
  await problem.waitFor();
  assert.equal(await folder.getAttribute("aria-invalid"), "true");
  assert.equal(
    await folder.getAttribute("aria-describedby"),
    await problem.getAttribute("id"),
  );
  await page.keyboard.press("Tab");
  await list.waitFor();
  assert.equal(await problem.count(), 1);
  await capture("task-folder-gone");
  await page.keyboard.press("Escape");
  await form.getByLabel("From this project").selectOption("/work/canopy");
  await problem.waitFor({ state: "detached" });
  assert.equal(await folder.getAttribute("aria-invalid"), "false");

  // The task can be saved, because an earlier task can make the folder. The
  // form says so again when it opens.
  await folder.fill("/work/gone");
  await button("Save task", form).click();
  await button("Edit", panel("git che")).click();
  await panel("Edit task").locator(".task-folder").getByRole("alert").waitFor();
  await button("Cancel", panel("Edit task")).click();

  // Names that begin alike are whole in the list, so a person can choose one.
  const long = "Write the tests of the import for a team with several owners";
  for (const part of ["part 1 of the plan", "part 2 of the plan"]) {
    await button("New task").click();
    await prompt.fill("git status");
    await form.getByLabel("Name").fill(`${long} and more rules, ${part}`);
    await button("Save task", form).click();
    await form.waitFor({ state: "detached" });
  }
  await page.setViewportSize({ width: 1120, height: 720 });
  await tasks.locator('[data-task="2"] .step-card').click();
  await button("Edit", panel("Build the client")).click();
  const edit = panel("Edit task");
  const names = edit.locator(".after label span", { hasText: long });
  assert.equal(await names.count(), 2);
  assert.deepEqual(
    await names.evaluateAll((nodes) =>
      nodes.map((n) => [
        n.scrollWidth > n.clientWidth,
        n.scrollHeight > n.clientHeight + 1,
      ]),
    ),
    [
      [false, false],
      [false, false],
    ],
    "The end of each name is in the list",
  );
  // The form says why the task after this one is not there.
  assert.equal(await edit.getByLabel("Review both").count(), 0);
  await edit.getByText("Tasks that wait for this one are not in").waitFor();
  await names.first().scrollIntoViewIfNeeded();
  await capture("task-start-after-long");
  await button("Cancel", edit).click();
  await tasks.locator('[data-task="5"] .step-card').click();
  await button("Edit", panel("Run the linter")).click();
  await edit.getByLabel("Review both").waitFor();
  assert.equal(await edit.getByText("Tasks that wait for this").count(), 0);
  await button("Cancel", edit).click();

  // The list opens at the task that the new one follows, also when that is the
  // last one of a long chain.
  for (let at = 1, last = "Run the linter"; at < 8; at++, last = `Step ${at}`) {
    await tasks.locator(".step", { hasText: last }).last().hover();
    await button("Add a task after " + last).click();
    const [list, row] = await Promise.all([
      after.boundingBox(),
      after.locator("label", { has: page.locator(":checked") }).boundingBox(),
    ]);
    assert(row.y >= list.y && row.y + row.height <= list.y + list.height);
    if (at < 7) await prompt.fill(`Step ${at + 1}`);
    await button(at < 7 ? "Save task" : "Cancel", form).click();
    await form.waitFor({ state: "detached" });
  }

  // With no terminal and no folder in the project, a task starts at home.
  await tasks.getByLabel("Project").selectOption("Notes");
  await button("New task").click();
  assert.equal(await folder.inputValue(), "~");
  await capture("task-folder-home");
  await button("Cancel", form).click();
  console.log("Browser passed the task form: images, the folder, suggestions");
}
