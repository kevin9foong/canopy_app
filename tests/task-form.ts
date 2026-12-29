import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// A person writes a task for an agent on macOS: they paste images into the
// prompt and choose the folder from the project or with the system picker.
export async function taskForm(
  page: Page,
  origin: string,
  capture: (name: string) => Promise<unknown>,
) {
  await page.setViewportSize({ width: 1120, height: 860 });
  await page.goto(origin + "/index.html?platform=mac#overnight");
  await page.reload();
  const tasks = page.getByRole("dialog", { name: "Tasks" });
  const panel = (name: string) => tasks.getByRole("complementary", { name });
  const button = (name: string, inside = tasks) =>
    inside.getByRole("button", { name, exact: true });
  // The key that opens the page closes it.
  await page.getByRole("button", { name: /^Tasks/ }).waitFor();
  await page.keyboard.press("Meta+Shift+b");
  await tasks.locator('[data-task="1"]').waitFor();
  await page.keyboard.press("Meta+Shift+b");
  await tasks.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: /^Tasks/ }).click();
  await tasks.locator('[data-task="1"]').waitFor();

  // The form of the next task shows what it starts after, also in a low
  // window. The other tasks are in view under it.
  const form = panel("New task");
  await page.setViewportSize({ width: 1120, height: 720 });
  await tasks.locator('[data-task="5"]').hover();
  await button("Add a task after Run the linter").click();
  const after = form.getByRole("group", { name: "Start after" });
  const before = after.locator(".after-task label:first-child input");
  // The five tasks, and the open terminal.
  assert.equal(await before.count(), 6);
  assert(await before.first().isChecked());
  await after.getByText("Run the linter").waitFor();
  const [box, last] = await Promise.all([
    after.boundingBox(),
    before.last().boundingBox(),
  ]);
  assert(last!.y + last!.height <= box!.y + box!.height, "Show each task");
  // The others are chain by chain, under the first task of the chain. It is
  // there once, also when it is the one that the form opened with.
  const group = after.getByRole("group", { name: "Chain of 4 tasks" });
  const inChain = () => group.locator(".after-task").count();
  assert.equal(await inChain(), 4);
  await capture("task-start-after");
  // The new task can wait for one task without its result, and use the result
  // of another. Another choice for what runs it keeps that, and only an agent
  // has something to choose here.
  const uses = after.getByLabel("Use result", { exact: true });
  const passes = form.getByLabel("What should the next task know?");
  assert.equal(await uses.count(), 1);
  assert(await uses.isChecked());
  await before.nth(1).check();
  assert.equal(await uses.count(), 2);
  await uses.first().uncheck();
  assert(await uses.last().isChecked());
  await passes.fill("The rules that still fail");
  await uses.first().scrollIntoViewIfNeeded();
  await capture("task-use-result");
  await form.getByText("Command", { exact: true }).click();
  await uses.first().waitFor({ state: "detached" });
  await passes.waitFor({ state: "hidden" });
  await form.getByText("Claude Code", { exact: true }).click();
  assert(!(await uses.first().isChecked()));
  assert(await uses.last().isChecked());
  assert.equal(await passes.inputValue(), "The rules that still fail");
  // A first task has no result to use.
  await before.nth(1).uncheck();
  await before.first().uncheck();
  assert.equal(await uses.count(), 0);
  assert(await passes.isVisible());
  await before.first().check();
  assert(!(await uses.isChecked()));
  await button("Cancel", form).click();
  await button("Discard", form).click();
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
  assert(
    await group
      .locator(".after-task label:first-child input")
      .last()
      .isChecked(),
  );
  assert(await group.getByLabel("Review both").isChecked());
  // The next check starts with a form of its own, so nothing is changed here.
  assert.equal(await group.getByLabel("Review both").count(), 1);
  await button("Cancel", form).click();
  await page.setViewportSize({ width: 1120, height: 860 });
  // The first task of a chain.
  await button("New task").click();
  assert.equal(await uses.count(), 0);
  await capture("task-first");
  {
    // The agent says which models it has, and which efforts each of them has.
    const model = form.getByLabel("Model", { exact: true });
    const effort = form.getByLabel("Effort", { exact: true });
    const names = (list: typeof model) =>
      list.locator("option:not(:disabled)").allTextContents();
    const shows = async (...both: string[]) => {
      // The agent answers again for another folder or model.
      await form
        .locator(".task-model option", { hasText: "Loading…" })
        .first()
        .waitFor({ state: "detached" });
      assert.deepEqual(
        [await model.inputValue(), await effort.inputValue()],
        both,
      );
    };
    // A new task shows what the agent uses in its folder, by name.
    const place = form.getByLabel("Folder", { exact: true });
    const at = await place.inputValue();
    await place.fill("/work/site");
    await place.blur();
    await model.locator('option[value="haiku"]:checked').waitFor({
      state: "attached",
    });
    await shows("haiku", "low");
    await place.fill("/work/canopy");
    await place.blur();
    await model.locator('option[value="opus"]:checked').waitFor({
      state: "attached",
    });
    await shows("opus", "low");
    assert(!(await names(model)).includes("Default"));
    assert(!(await names(effort)).includes("Default"));
    await capture("task-model-own");
    await place.fill(at);
    await place.blur();
    // Another model comes with its own effort, until the person chooses one.
    await model.selectOption("Fable 5.2");
    await shows("fable", "high");
    assert.deepEqual(await model.locator("optgroup option").allTextContents(), [
      "Opus 5.5",
      "Haiku 4.5",
    ]);
    await model.selectOption("Sonnet 5.6");
    await effort.selectOption("Extra high");
    await capture("task-model");
    // Each agent keeps its own choice, and a command has none.
    await form.getByText("Codex", { exact: true }).click();
    await model.getByText("GPT-6.2-Sol").waitFor({ state: "attached" });
    await shows("gpt-6.2-sol", "medium");
    await effort.selectOption("Ultra");
    // The other model does not have this effort.
    await model.selectOption("GPT-6-Luna");
    await shows("gpt-6-luna", "medium");
    assert(!(await names(effort)).includes("Ultra"));
    await form.getByText("Command", { exact: true }).click();
    await model.waitFor({ state: "detached" });
    await form.getByText("Claude Code", { exact: true }).click();
    assert.deepEqual(
      [await model.inputValue(), await effort.inputValue()],
      ["sonnet", "xhigh"],
    );
    await form.locator('textarea[name="instruction"]').fill("Sort the icons");
    await button("Save task", form).click();
    await form.waitFor({ state: "detached" });
    const saved = await page.evaluate(() =>
      window.agents.saved(window.agents.newest()),
    );
    assert.deepEqual([saved.model, saved.effort], ["sonnet", "xhigh"]);
    const task = panel("Sort the icons");
    await task.getByText("Extra high").waitFor();
    await capture("task-model-panel");
    // The task keeps its choice when the agent does not say what it has.
    await page.evaluate(() => void (window.agents.modelless = true));
    await button("Edit", task).click();
    const edit = panel("Edit task");
    const kept = edit.getByLabel("Model", { exact: true });
    await edit
      .getByText("Could not load the models. Claude Code is not installed.")
      .waitFor();
    await capture("task-model-error");
    assert.equal(await kept.inputValue(), "sonnet");
    assert.equal(
      await edit.getByLabel("Effort", { exact: true }).inputValue(),
      "xhigh",
    );
    await page.evaluate(() => void (window.agents.modelless = false));
    await button("Cancel", edit).click();
    await button("Edit", task).click();
    await kept.getByText("Haiku 4.5").waitFor({ state: "attached" });
    // An older model has no efforts at all.
    await kept.selectOption("Haiku 4.5");
    assert(await edit.getByLabel("Effort", { exact: true }).isDisabled());
    await capture("task-model-none");
    await button("Cancel", edit).click();
    await button("Discard", edit).click();
    await button("Remove", task).click();
    // A person who chooses nothing gets a task with what the form showed.
    await button("New task").click();
    await shows("haiku", "low");
    await form.locator('textarea[name="instruction"]').fill("Sort the names");
    await button("Save task", form).click();
    await form.waitFor({ state: "detached" });
    const both = () =>
      page.evaluate(() => {
        const { model, effort } = window.agents.saved(window.agents.newest());
        return [model, effort];
      });
    assert.deepEqual(await both(), ["haiku", "low"]);
    // A task that was saved without a model stays without one when the person
    // changes something else.
    const older = panel("Sort the names");
    await page.evaluate(() => {
      const draft = window.agents.saved(window.agents.newest());
      delete draft.model;
      delete draft.effort;
    });
    await button("Edit", older).click();
    await edit.locator('.task-model option[value="haiku"]:checked').waitFor({
      state: "attached",
    });
    await edit.locator('textarea[name="instruction"]').fill("Sort the names!");
    await button("Save task", edit).click();
    await edit.waitFor({ state: "detached" });
    assert.deepEqual(await both(), [undefined, undefined]);
    await button("Remove", panel("Sort the names!")).click();
    await page.reload();
    await page.getByRole("button", { name: /^Tasks/ }).click();
    await button("New task").click();
  }

  const prompt = form.locator('textarea[name="instruction"]');
  const folder = form.getByLabel("Folder");
  // A paste of `draw`, a picture of this size, beside these texts. Resolves
  // to true when the page left the paste to the browser.
  const paste = (
    width: number,
    height: number,
    type = "image/png",
    texts: Record<string, string> = {},
  ) =>
    prompt.evaluate(
      async (node, { width, height, type, texts }) => {
        const canvas = document.createElement("canvas");
        Object.assign(canvas, { width, height });
        const context = canvas.getContext("2d");
        context!.fillStyle = "#ff8c00";
        context!.fillRect(0, 0, width, height / 2);
        context!.fillStyle = "#00a0a0";
        context!.fillRect(0, height / 2, width, height / 2);
        const blob = await new Promise<Blob | null>((done) =>
          canvas.toBlob(done),
        );
        const data = new DataTransfer();
        data.items.add(new File([blob!], "image", { type }));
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
  const drawn = (count: number) =>
    page.waitForFunction((count: number) => {
      const images = [...document.querySelectorAll(".side .task-images img")];
      return (
        images.length === count &&
        images.every((i) => (i as HTMLImageElement).naturalWidth)
      );
    }, count);

  // The folder of the terminal in use comes first, not the first folder.
  assert.equal(await folder.inputValue(), "/work/site");
  const text = () => prompt.inputValue();
  const cursor = (at: number) =>
    prompt.evaluate(
      (node, at) => (node as HTMLInputElement).setSelectionRange(at, at),
      at,
    );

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
    () =>
      (document.querySelector("#task-cwd") as HTMLInputElement)!.value ===
      "/work/other",
  );

  // A command gets the path of each image as one word, and an agent gets the
  // marker back. Removing the image takes its path out as well.
  const file = (n: number) => `/profile/task\\ images/${n}`;
  const mode = (name: string) => form.getByText(name, { exact: true }).click();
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
    kept.replace("[Image #2]", paths![0]).replace("[Image #3]", paths![1]),
  );
  assert.deepEqual(
    await page.evaluate(
      (paths) =>
        Promise.all(paths.map((path: string) => window.agents.image(path))),
      paths!.map((path: string) => path.replace("\\ ", " ")),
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
    (path: string) =>
      (document.querySelector(
        ".side textarea[name=instruction]",
      ) as HTMLInputElement)!.value.includes(path),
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
      numbers: images!.map((image) => image.number),
      images: await Promise.all(
        images!.map((image) => window.agents.image(image.path)),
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
    (document.querySelector(
      ".side textarea[name=instruction]",
    ) as HTMLInputElement)!.value.endsWith(" src/"),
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

  // No task can be saved there, also not one that starts after another. The
  // queue would refuse the whole chain.
  await folder.fill("/work/gone");
  await button("Save task", form).click();
  await problem.waitFor();
  await form.getByRole("checkbox").first().check();
  await button("Save task", form).click();
  await folder.and(page.locator(":focus")).waitFor();
  assert.equal(await panel("git che").count(), 0);
  await folder.fill("/work/canopy");
  await button("Save task", form).click();
  await panel("git che").waitFor();
  // A folder that has gone since is marked as soon as the form opens.
  await page.evaluate(() => (window.agents.gone = "/work/canopy"));
  await button("Edit", panel("git che")).click();
  await panel("Edit task").locator(".task-folder").getByRole("alert").waitFor();
  await page.evaluate(() => (window.agents.gone = undefined));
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
    await tasks.locator(".step", { hasText: last! }).last().hover();
    await button("Add a task after " + last).click();
    const [list, row] = await Promise.all([
      after.boundingBox(),
      after
        .locator(".after-task", { has: page.locator(":checked") })
        .boundingBox(),
    ]);
    assert(row!.y >= list!.y && row!.y + row!.height <= list!.y + list!.height);
    if (at < 7) await prompt.fill(`Step ${at + 1}`);
    await button(at < 7 ? "Save task" : "Cancel", form).click();
    await form.waitFor({ state: "detached" });
  }

  // With no terminal and no folder in the project, a task starts at home. The
  // form says what that means for an agent.
  await tasks.getByLabel("Project").selectOption("Notes");
  await button("New task").click();
  assert.equal(await folder.inputValue(), "~");
  const whole = form.getByText("This is your whole home folder.");
  await whole.waitFor();
  await capture("task-folder-home");
  await folder.fill("~/notes");
  await whole.waitFor({ state: "detached" });
  await folder.fill("~/");
  await whole.waitFor();
  // In a small window, Tab shows the note with the field.
  await page.setViewportSize({ width: 640, height: 480 });
  await form.locator('textarea[name="instruction"]').first().focus();
  while (!(await folder.evaluate((node) => node.matches(":focus"))))
    await page.keyboard.press("Tab");
  const [note, bar] = await Promise.all(
    [whole, form.locator(".editor-bar")].map((node) => node.boundingBox()),
  );
  assert(note!.y + note!.height <= bar!.y, "The note is above the buttons");
  await page.setViewportSize({ width: 1120, height: 860 });
  await mode("Command");
  await whole.waitFor({ state: "detached" });
  await button("Cancel", form).click();

  // A person writes a chain without a pointer. Each new form starts after the
  // task before it, with the same agent and folder, and that task is in view.
  await page.setViewportSize({ width: 1120, height: 720 });
  const goals = ["Read", "Plan", "Build", "Test", "Review"].map(
    (verb) => verb + " the notes of the last meeting",
  );
  const inView = (name: string) =>
    page.waitForFunction((name: string) => {
      const node = document.querySelector(`[aria-label="${name}"]`);
      const { x, y, width, height } = node!.getBoundingClientRect();
      const shown = document.elementFromPoint(x + width / 2, y + height / 2);
      return node!.contains(shown);
    }, name);
  const empty = () =>
    page.waitForFunction(() => {
      const node = document.activeElement;
      return (
        node!.matches(".side textarea") &&
        (node as HTMLInputElement)!.value === ""
      );
    });
  const hint = tasks.getByText("Choose + beside a task");
  assert.equal(await hint.count(), 0);
  await page.keyboard.press("n");
  await form.getByText("Codex", { exact: true }).click();
  await folder.fill("/work/notes");
  await prompt.focus();
  for (const goal of goals.slice(0, -1)) {
    await page.keyboard.type(goal);
    await page.keyboard.press("Meta+Shift+Enter");
    await inView(goal + ", not started");
    await inView("Add a task after " + goal);
    await empty();
    // One task alone says how to make a chain. A chain shows it by itself.
    if (goal === goals[0]) await hint.waitFor();
    else assert.equal(await hint.count(), 0);
  }
  await capture("task-form-next");
  await page.keyboard.type(goals.at(-1)!);
  await page.keyboard.press("Meta+Enter");
  await panel(goals.at(-1)!).waitFor();
  const lastCard = button(goals.at(-1) + ", not started");
  await lastCard.and(page.locator(":focus")).waitFor();
  await inView("Add a task after " + goals.at(-1));
  const chain = () =>
    page.evaluate(() =>
      window.agents
        .tasks()
        .map((id) => ({ id, ...window.agents.saved(id) }))
        .filter((task) => task.project === "Notes")
        .map(({ id, title, dependencies, provider, cwd }) =>
          [id, title, dependencies, provider, cwd].join(" | "),
        ),
    );
  const [first] = (await chain())[0].split(" | ").map(Number);
  assert.deepEqual(
    await chain(),
    goals.map((goal, index) =>
      [
        first + index,
        goal,
        index ? first + index - 1 : "",
        "codex",
        "/work/notes",
      ].join(" | "),
    ),
  );

  // Edit goes on at the end of the prompt, and the task has the keyboard again.
  // The key works also after a click beside the fields.
  await button("Edit", panel(goals.at(-1)!)).click();
  await page.keyboard.press("Enter");
  await page.keyboard.type("Keep it short");
  await panel("Edit task").getByRole("heading", { name: "Edit task" }).click();
  await page.keyboard.press("Meta+Enter");
  await panel("Edit task").waitFor({ state: "detached" });
  await lastCard.and(page.locator(":focus")).waitFor();
  assert.equal(
    await page.evaluate((id) => window.agents.saved(id).instruction, first + 4),
    goals.at(-1) + "\nKeep it short",
  );

  // The buttons do the same, and say so when the task joins a run.
  await button("Run 5 tasks", tasks.locator(".board-tools")).click();
  await button("Add a task after " + goals.at(-1)).click();
  await button("Add to run", form).waitFor();
  const row = await form
    .locator(".editor-bar button")
    .evaluateAll((all) => all.map((b) => b.getBoundingClientRect().top));
  assert.equal(new Set(row).size, 1, "The buttons are in one row");
  await prompt.fill("Send the notes");
  await button("Save and add next", form).click();
  await button("Send the notes, up next").waitFor();
  await empty();
  await page.keyboard.press("Escape");
  await panel("Send the notes").waitFor();

  // A command is mostly a check between the work of agents. So the task after
  // it starts with the agent before it, and not with a command.
  await button("Add a task after Send the notes").click();
  await form.getByText("Command", { exact: true }).click();
  await prompt.fill("git status");
  await button("Save and add next", form).click();
  await button("git status, up next").waitFor();
  await empty();
  assert(await form.getByRole("radio", { name: "Codex" }).isChecked());

  {
    // Nobody asks what the next task should know when that task does not use it.
    await page.reload();
    await page.getByRole("button", { name: /^Tasks/ }).click();
    await tasks.locator('[data-task="4"]').hover();
    await button("Add a task after Review both").click();
    await prompt.fill("Tidy up");
    await uses.uncheck();
    await button("Save task", form).click();
    await tasks.locator('[data-task="4"]').click();
    await button("Edit").click();
    const saved = panel("Edit task");
    const asks = saved.getByLabel("What should the next task know?");
    await saved.waitFor();
    await asks.waitFor({ state: "hidden" });
    await button("Cancel", saved).click();
    await tasks.locator('[data-task="1"]').click();
    await button("Edit").click();
    await asks.waitFor();
    await button("Cancel", saved).click();
    // Undo gives the task its place back, and the choice about its result.
    await tasks.locator('[data-task="4"]').click();
    await button("Remove", panel("Review both")).click();
    await tasks.getByText("Removed “Review both”").waitFor();
    await button("Undo").click();
    await button("Undo").waitFor({ state: "detached" });
    await tasks.locator(".step-card", { hasText: "Tidy up" }).click();
    await button("Edit", panel("Tidy up")).click();
    await saved.waitFor();
    assert(await saved.getByLabel("Review both", { exact: true }).isChecked());
    const kept = saved.getByLabel("Use result", { exact: true });
    assert.equal(await kept.count(), 1);
    assert(!(await kept.isChecked()));
    // So does a task that goes between the two.
    await button("Cancel", saved).click();
    await button("Add a task between “Review both” and “Tidy up”").focus();
    await page.keyboard.press("Enter");
    await prompt.fill("Check the links");
    await button("Save task", form).click();
    await form.waitFor({ state: "detached" });
    await tasks.locator(".step-card", { hasText: "Tidy up" }).click();
    await button("Edit", panel("Tidy up")).click();
    await saved.waitFor();
    assert(await saved.getByLabel("Check the links").isChecked());
    assert.equal(await kept.count(), 1);
    assert(!(await kept.isChecked()));
  }
  console.log("Browser passed the task form: images, the folder, suggestions");
}
