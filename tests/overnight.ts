import type { ElementHandle, Locator, Page } from "playwright-core";
import assert from "node:assert/strict";
import { edge } from "./settings.ts";

// A person builds a flow of agents, runs it, leaves, and comes back to what
// needs them. The agents of this page are simulated.
export async function overnight(
  page: Page,
  capture: (name: string) => Promise<unknown>,
) {
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.evaluate(() => {
    localStorage.removeItem("canopy.tasks.seen");
    localStorage.removeItem("canopy.tasks.turns");
  });
  // Changing just the hash keeps the previous fixture's Workspace mounted.
  await page.reload();
  const terminal = page.locator(
    '[data-pane="1"][data-focused=true] textarea:focus',
  );
  const tasks = page.getByRole("dialog", { name: "Tasks" });
  const step = (id: number) => tasks.locator(`[data-task="${id}"]`);
  const open = (id: number) => step(id).locator(".step-card").click();
  const panel = (name: string) => tasks.getByRole("complementary", { name });
  const button = (name: string, inside = tasks) =>
    inside.getByRole("button", { name, exact: true });
  const finish = (...end: Parameters<Window["agents"]["finish"]>) =>
    page.evaluate((end) => window.agents.finish(...end), end);
  const phase = (id: number, name: string) =>
    tasks.locator(`[data-task="${id}"][data-phase="${name}"]`).waitFor();
  const footer = page.getByRole("button", { name: /^Tasks/ });

  // The page is about one project, that of the terminal or the first one.
  await terminal.waitFor({ state: "attached" });
  await footer.click();
  await step(5).waitFor();
  assert.equal(await tasks.locator("[data-task]").count(), 5);
  // No button looks chosen before a person moves. Tab starts at the first one.
  const focused = (locator: Locator) =>
    locator.evaluate((el) => el === document.activeElement);
  assert(await focused(tasks), "Focus the page, not its first button");
  await page.keyboard.press("Tab");
  assert(await focused(button("Terminal")), "Start Tab at the first button");
  await tasks.getByLabel("Project").selectOption("FormSG");
  await step(6).waitFor();
  assert.equal(await tasks.locator("[data-task]").count(), 1);
  // What waits for a person in another project is one press away, from the
  // page and from the terminal.
  const drafted = panel("Draft the form");
  await button("Run 1 task").click();
  await phase(6, "running");
  await tasks.getByLabel("Project").selectOption("Canopy");
  await finish(6, "done", "The form is ready.");
  await button("FormSG has a new result").waitFor();
  await page.keyboard.press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });
  await footer.getByText("1 new").click();
  await button("Run again", drafted).click();
  await phase(6, "running");
  await tasks.getByLabel("Project").selectOption("Canopy");
  await finish(6, "failed", "No such form");
  await button("FormSG needs you").click();
  await button("Mark as done", drafted).click();
  await phase(6, "done");
  // It keeps its place until the person comes back to this project.
  const settled = tasks.getByRole("region", { name: "Done", exact: true });
  assert.equal(await settled.count(), 0);
  await tasks.getByLabel("Project").selectOption("Canopy");
  await step(5).waitFor();
  await tasks.getByLabel("Project").selectOption("FormSG");
  await settled.getByText("Done (1)", { exact: true }).waitFor();
  // With nothing left to run, the page does not say how to make a chain.
  assert.equal(await tasks.getByText("Choose + beside a task").count(), 0);
  await tasks.getByLabel("Project").selectOption("Canopy");
  await step(5).waitFor();

  // Tasks after the same task are in one column. The chart reads across.
  const place = async (id: number) => {
    const { x, y } = (await step(id).boundingBox())!;
    return { x, y };
  };
  const [one, two, three, four] = await Promise.all([1, 2, 3, 4].map(place));
  assert.equal(two.x, three.x);
  assert(one.x < two.x && two.x < four.x);
  assert.notEqual(two.y, three.y);

  // Run in the panel also runs what comes before the task, and says so.
  await open(2);
  await button("Run to here (2)", panel("Build the client")).waitFor();
  await open(4);
  await button("Run 4 tasks", panel("Review both")).waitFor();
  await open(1);
  await button("Run this task", panel("Research the schema")).waitFor();
  await button("Close task").click();
  // The edge of a task and of its + shows in both themes.
  for (const theme of ["dark", "light"]) {
    await page.evaluate((theme) => {
      document.documentElement.dataset.palette = theme;
    }, theme);
    for (const part of [".step-card", ".step-add"]) {
      const control = step(4).locator(part);
      // The colour of an edge changes in a moment.
      await page.waitForTimeout(200);
      const ratio = await edge(control, ".task-board");
      assert.ok(ratio >= 3, `${part}, ${theme}: ${ratio}`);
    }
  }
  await page.evaluate(() => delete document.documentElement.dataset.palette);

  // One button runs everything. A task starts when those before it are done.
  await button("Run 5 tasks").click();
  await phase(1, "running");
  await phase(5, "running");
  for (const id of [2, 3, 4]) await phase(id, "next");
  await finish(1, "done", "## Schema\n\n- `forms`\n- `responses`");
  await phase(2, "running");
  await phase(3, "running");
  await capture("tasks-running");

  // The form of a task that runs says that this run does not change.
  const form = panel("Edit task");
  const note = "This run does not get your change.";
  await open(2);
  await button("Edit", panel("Build the client")).click();
  await form.getByText(note).waitFor();
  await form.getByText("If you save before this run ends").waitFor();
  assert.equal(await button("Save and run", form).count(), 0);
  await capture("tasks-edit-running");
  // The panel says the same beside the new prompt, also to a person who comes
  // back later. The agent beside it has its prompt as it is.
  await form
    .locator('textarea[name="instruction"]')
    .fill("Build the client in TypeScript.");
  await button("Save for next run", form).click();
  const before = "This run started before the last change.";
  await panel("Build the client").getByText(before).waitFor();
  await capture("tasks-old-prompt");
  await open(3);
  await panel("Build the page").getByText("Started").waitFor();
  assert.equal(await panel("Build the page").getByText(before).count(), 0);

  // A task added after one that runs joins the run.
  await step(5).hover();
  await button("Add a task after Run the linter").click();
  const editor = panel("New task");
  const prompt = tasks.getByLabel("What should the agent do?");
  const command = tasks.getByLabel("Which command should run?");
  await prompt.or(command).fill("Fix what the linter found\nKeep it small");
  // A half-written task stays until the person decides.
  await open(1);
  await tasks.getByText("Save or cancel this task first.").waitFor();
  // The browser shuts a dialog that refuses Escape a few times in a row.
  for (let i = 0; i < 6; i++) await page.keyboard.press("Escape");
  // Nor does a new task from the terminal take its place.
  await button("Terminal").click();
  await terminal.waitFor({ state: "attached" });
  await page.keyboard.press("Control+Shift+n");
  await tasks.waitFor();
  await tasks.getByText("Save or cancel this task first.").waitFor();
  assert(await focused(prompt.or(command)), "The person goes on typing");
  assert.equal(
    await prompt.or(command).inputValue(),
    "Fix what the linter found\nKeep it small",
  );
  await button("Add to run", editor).click();
  await phase(7, "next");
  await panel("Fix what the linter found").waitFor();

  // The page closes, the work goes on, and the footer says what waits.
  await page.keyboard.press("Escape");
  await open(3);
  await panel("Build the page").waitFor();
  await page.keyboard.press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });
  await terminal.waitFor({ state: "attached" });
  await footer
    .getByText("2 running")
    .or(footer.getByText("3 running"))
    .waitFor();
  await finish(2, "interrupted", "Running npm test");
  await finish(3, "done", "The page is ready.");
  await footer.getByText("1 needs you · 2 new · 1 running").waitFor();

  // The footer goes to the task that needs a person. A result is new until
  // they open it. To leave the page is not enough, also from the task that
  // was open.
  const stuck = panel("Build the client");
  await footer.click();
  await stuck.waitFor();
  await button("Build the page, done, new").waitFor();
  await button("Research the schema, done, new").waitFor();
  await step(1).getByText("New", { exact: true }).waitFor();
  await step(4).getByText("Waits for “Build the client”").waitFor();
  await button("1 needs you").click();
  await stuck.getByText("Not allowed · Running npm test").waitFor();
  await capture("tasks-needs-you");
  await button("Mark as done", stuck).click();
  await phase(4, "running");
  await button("Build the client, done").waitFor();
  await button("2 new results").waitFor();

  // A result reads as a document.
  await open(1);
  const result = panel("Research the schema");
  await result.getByRole("heading", { name: "Schema", exact: true }).waitFor();
  assert.equal(await result.getByRole("listitem").count(), 2);
  await button("Research the schema, done").waitFor();
  await button("1 new result").waitFor();

  // Stop one, then everything that is left.
  await open(4);
  await button("Stop", panel("Review both")).click();
  await step(4).getByText("Stopped").waitFor();
  await button("Review both, stopped").waitFor();
  await button("Stop all").click();
  await button("Stop 1, don’t run 1").click();
  await button("Run 3 tasks").waitFor();

  // A start time is the next one that the clock shows. Escape closes only the
  // box, and its button has the keyboard again.
  const clock = button("Run later");
  await clock.click();
  await tasks.getByLabel("Start at").waitFor();
  await page.keyboard.press("Escape");
  await tasks.getByLabel("Start at").waitFor({ state: "detached" });
  assert(await focused(clock), "The clock button has the keyboard");
  await page.keyboard.press("n");
  await button("Cancel", editor).click();
  await panel("New task").waitFor({ state: "detached" });
  await clock.click();
  await tasks.getByLabel("Start at").fill("00:00");
  await tasks.getByText("Tomorrow").waitFor();
  // The box stays in the window, and its button in the box.
  for (const width of [640, 1440]) {
    await page.setViewportSize({ width, height: 960 });
    const schedule = button("Schedule");
    const [box, end] = await Promise.all([
      tasks.locator(".run-later form").boundingBox(),
      schedule.boundingBox(),
    ]);
    assert(box!.x >= 0 && end!.x + end!.width < box!.x + box!.width);
    assert(await schedule.evaluate((el) => el.scrollWidth <= el.clientWidth));
  }
  // The box goes when the keyboard leaves it, and keeps the time.
  await button("Schedule").focus();
  await page.keyboard.press("Tab");
  await button("Schedule").waitFor({ state: "detached" });
  await button("Run later").click();
  assert.equal(await tasks.getByLabel("Start at").inputValue(), "00:00");
  await button("Schedule").click();
  await step(5)
    .getByText(/^(Starts|Tomorrow) at /)
    .waitFor();
  // Nothing runs yet, so there is nothing to stop.
  assert.equal(await button("Stop all").count(), 0);
  await button("Don’t run any").click();
  await button("Don’t run 3 tasks").click();

  // The line to a later task goes behind the card that it passes.
  await step(7).hover();
  await button("Add a task after Fix what the linter found").click();
  await prompt.or(command).fill("Report it");
  await editor.getByLabel("Run the linter").check();
  await button("Save task", editor).click();
  await panel("Report it").waitFor();
  await page.mouse.move(0, 0);
  // The lines get a colour that nothing else has. Then it is not on the card.
  const paint = (colour: string) =>
    tasks
      .locator(".flow-lines path")
      .evaluateAll(
        (paths, colour: string) =>
          paths.forEach((path) => ((path as SVGElement).style.stroke = colour)),
        colour,
      );
  await paint("#f0f");
  const card = await step(7)
    .locator(".step-card")
    .screenshot({ animations: "disabled" });
  await paint("");
  const crossed = await page.evaluate(
    async (bytes) => {
      const image = await createImageBitmap(new Blob([new Uint8Array(bytes)]));
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext("2d");
      context!.drawImage(image, 0, 0);
      // Without the border, where a line can end.
      const [width, height] = [image.width - 8, image.height - 8];
      const { data } = context!.getImageData(4, 4, width, height);
      let found = 0;
      for (let at = 0; at < data.length; at += 4)
        if (data[at] - data[at + 1] > 60 && data[at + 2] - data[at + 1] > 60)
          found++;
      return found;
    },
    [...card],
  );
  // Letters that are smoothed for an LCD have a few pixels of this colour. A
  // line has hundreds.
  assert(crossed < 40, `A line runs through a card: ${crossed} pixels`);
  await button("Remove", panel("Report it")).click();

  // Editing keeps the task, and removing takes it out.
  await open(5);
  await button("Edit", panel("Run the linter")).click();
  await panel("Edit task").getByLabel("Name").fill("Lint");
  await button("Save task", panel("Edit task")).click();
  await button("Remove", panel("Lint")).click();
  await button("Remove for good", panel("Lint")).click();
  await step(5).waitFor({ state: "detached" });

  // A card has no room for every long name, so the pointer shows it whole. Tasks
  // that all use one folder do not say so.
  const told = (id: number) =>
    step(id).locator(".step-card").getAttribute("title");
  assert.equal(
    await told(4),
    "Review both\nStopped",
    "The tooltip has the name and the state",
  );
  assert.equal(await tasks.getByText("canopy", { exact: true }).count(), 0);
  // A task that failed runs with its new prompt after one press. A note
  // stays when the run ends in the meantime.
  const linted = panel("Fix what the linter found");
  await open(7);
  await button("Run", linted).click();
  await phase(7, "running");
  await button("Edit", linted).click();
  await form.getByText(note).waitFor();
  assert.equal(await form.getByText("If you save before").count(), 0);
  await finish(7, "failed", "No linter here");
  await button("Save and run", form).waitFor();
  await form.getByText("This run ended without your change.").waitFor();
  await capture("tasks-save-and-run");
  await prompt.or(command).fill("Install the linter first");
  await button("Save and run", form).click();
  await phase(7, "running");
  assert.equal(
    await page.evaluate(() => window.agents.saved(7).instruction),
    "Install the linter first",
  );
  // To save alone stays possible. The name follows the prompt.
  const installed = panel("Install the linter first");
  await finish(7, "failed", "No linter here");
  await button("Edit", installed).click();
  await button("Save task", form).click();
  await phase(7, "needs");
  await button("Run again", installed).click();
  await button("Stop", installed).click();
  await phase(7, "idle");
  // A name from the prompt follows the prompt. One that a person typed stays.
  const edited = panel("Edit task");
  const change = async (
    from: string,
    prompt: string,
    name: string | undefined,
    title: string,
  ) => {
    await button("Edit", panel(from)).click();
    if (name !== undefined) await edited.getByLabel("Name").fill(name);
    await edited.locator('textarea[name="instruction"]').fill(prompt);
    await button("Save task", edited).click();
    await panel(title).waitFor();
  };
  await change(
    "Install the linter first",
    "Format the code",
    undefined,
    "Format the code",
  );
  await change("Format the code", "Sort the imports", "Tidy up", "Tidy up");
  await change("Tidy up", "Remove dead code", undefined, "Tidy up");
  await change(
    "Tidy up",
    "Fix what the linter found",
    "",
    "Fix what the linter found",
  );

  // Tasks that wait for nothing are one below the other, however wide the
  // window is. The task that followed the linter is now alone, as this one is.
  await button("New task").click();
  await prompt.or(command).fill("Update the changelog");
  await button("Save task", editor).click();
  await panel("Update the changelog").waitFor();
  // A press on the card of the panel that is open does not close it.
  await open(9);
  await button("Close task", panel("Update the changelog")).click();
  await panel("Update the changelog").waitFor({ state: "detached" });
  const [first, second] = await Promise.all([7, 9].map(place));
  assert.equal(first.x, second.x);
  assert(first.y < second.y);
  // The new task uses the folder of the terminal, and now each task names its
  // own.
  await step(9).getByText("site", { exact: true }).waitFor();
  await step(7).getByText("canopy", { exact: true }).waitFor();
  assert.equal(
    await told(9),
    "Update the changelog\nNot started\n/work/site",
    "The tooltip has the whole path",
  );
  await capture("tasks-alone");

  // In a narrow window the chart is a list that says what follows what.
  await page.setViewportSize({ width: 400, height: 670 });
  await step(4)
    .getByText("After Build the client and Build the page")
    .waitFor();
  assert.equal((await place(1)).x, (await place(4)).x);
  assert(
    await tasks
      .locator(".board-body")
      .evaluate((node) => node.scrollWidth <= node.clientWidth),
  );
  await page.evaluate(
    () => (document.documentElement.dataset.palette = "light"),
  );
  await capture("tasks-narrow");
  await page.evaluate(() => delete document.documentElement.dataset.palette);
  await page.setViewportSize({ width: 1440, height: 960 });

  // N opens a task. An untouched one closes at once.
  await step(1).locator(".step-card").focus();
  await page.keyboard.press("n");
  await panel("New task").waitFor();
  await page.keyboard.press("Escape");
  await panel("New task").waitFor({ state: "detached" });
  // Cancel asks before it drops what a person typed. Going on takes it back.
  await page.keyboard.press("n");
  await page.keyboard.type("Read the notes");
  await button("Cancel", editor).click();
  await button("Discard", editor).waitFor();
  await capture("tasks-discard");
  await prompt.or(command).focus();
  assert.equal(await prompt.or(command).inputValue(), "Read the notes");
  await button("Cancel", editor).click();
  await button("Discard", editor).click();
  await panel("New task").waitFor({ state: "detached" });
  await page.keyboard.press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });
  await terminal.waitFor({ state: "attached" });

  // A chain that is done goes to the end of the page, also when its results
  // are new, and all of these go away together. A task that runs stays.
  await footer.click();
  await button("Run 3 tasks").click();
  for (const id of [4, 7, 9]) await phase(id, "running");
  await finish(4, "done", "Both are ready.");
  // The one that ended first is the first new result.
  await phase(4, "done");
  await finish(7, "done", "Fixed.");
  await phase(7, "done");
  await page.keyboard.press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });
  // With no task that needs a person, the footer goes to the first new
  // result. The count opens the next one, also from the closed section.
  await footer.getByText("2 new").click();
  await panel("Review both").waitFor();
  await settled.getByText("Done (5) · 1 new", { exact: true }).click();
  await step(7).waitFor({ state: "detached" });
  await button("1 new result").click();
  await panel("Fix what the linter found").waitFor();
  await button("Fix what the linter found, done").waitFor();
  await settled.getByText("Done (5)", { exact: true }).waitFor();
  await capture("tasks-done");
  await button("Remove all", settled).click();
  await capture("tasks-remove-all");
  // Going elsewhere takes the first press back.
  await step(9).locator(".step-card").focus();
  await button("Remove all", settled).click();
  await button("Remove all 5 for good", settled).click();
  await settled.waitFor({ state: "detached" });
  await panel("Fix what the linter found").waitFor({ state: "detached" });
  assert.deepEqual(
    await tasks
      .locator("[data-task]")
      .evaluateAll((nodes) => nodes.map((node) => node.dataset.task)),
    ["9"],
  );
  assert.deepEqual(await page.evaluate(() => window.agents.tasks()), [6, 9]);

  // The + on a line puts a task between two others, also in a run and from
  // the keyboard. The later task then waits for the new one.
  const [draft, publish, links] = [
    "Update the changelog",
    "Publish the changelog",
    "Check the links",
  ];
  // Another change gives this button a shorter name.
  const join = editor.getByRole("button", { name: /^Add (and|to) run$/ });
  await step(9).hover();
  await button("Add a task after " + draft).click();
  await prompt.or(command).fill(publish);
  await join.click();
  await phase(10, "next");
  const between = button(`Add a task between “${draft}” and “${publish}”`);
  await between.focus();
  await page.keyboard.press("Enter");
  await editor
    .getByText(`After “${draft}”, before “${publish}”`, { exact: true })
    .waitFor();
  const after = editor.getByRole("group", { name: "Start after" });
  assert(await after.getByLabel(draft).isChecked());
  assert.equal(await after.getByLabel(publish).count(), 0);
  await capture("tasks-between");
  await prompt.or(command).fill(links);
  await join.click();
  await phase(11, "next");
  await between.waitFor({ state: "detached" });
  const [start, middle, end] = await Promise.all([9, 11, 10].map(place));
  assert(start.x < middle.x && middle.x < end.x, "The new task is between");

  // The pointer on a task shows the + on each line of its chain, and the way
  // to add a task beside the next one. The two look different and say what they
  // do, and so does the form.
  const seen = (node: ElementHandle<Element>, opacity = "1") =>
    page.waitForFunction(
      ([node, opacity]) => getComputedStyle(node).opacity === opacity,
      [node, opacity] as const,
    );
  const line = button(`Add a task between “${links}” and “${publish}”`);
  const beside = button("Add a task after " + links);
  await page.mouse.move(0, 0);
  // Without the pointer the + on the line is there too, and the branch is not.
  await tasks.getByRole("heading", { level: 1 }).click();
  await seen(await beside.elementHandle(), "0");
  await seen(await line.elementHandle());
  await capture("tasks-lines");
  await step(11).hover();
  for (const add of [line, beside]) await seen(await add.elementHandle());
  assert.equal(
    await beside.getAttribute("title"),
    `Add a task beside “${publish}”`,
  );
  const drawn = (add: Locator) => add.locator("path").getAttribute("d");
  assert.notEqual(await drawn(line), await drawn(beside));
  const [onLine, below] = await Promise.all(
    [line, beside].map((add) => add.boundingBox()),
  );
  assert(below!.x + below!.width <= onLine!.x, "They do not touch");
  await capture("tasks-beside");
  await beside.click();
  await editor
    .getByText(`Runs at the same time as “${publish}”`, { exact: true })
    .waitFor();
  await capture("tasks-beside-form");
  // The form says which task the new one follows, and changes with the list.
  await editor.getByText(`After “${links}”`, { exact: true }).waitFor();
  await after.getByLabel(draft).check();
  await editor.getByText(`After “${draft}” and “${links}”`).waitFor();
  await after.getByLabel(draft).uncheck();
  await after.getByLabel(links).uncheck();
  assert.equal(await editor.getByText(/^After “/).count(), 0);
  await button("Cancel", editor).click();
  if (await editor.isVisible()) await button("Discard", editor).click();
  await editor.waitFor({ state: "detached" });
  // The panel of the task says it in words.
  await button("Add a task beside the next one", panel(links)).click();
  await editor
    .getByText(`Runs at the same time as “${publish}”`, { exact: true })
    .waitFor();
  await button("Cancel", editor).click();
  await editor.waitFor({ state: "detached" });
  // The last task of a chain has no next one.
  await button(`${publish}, up next`).click();
  await panel(publish).waitFor();
  assert.equal(
    await panel(publish)
      .getByText(/^Add a task/)
      .count(),
    0,
  );
  // The keyboard shows them too.
  await page.mouse.move(0, 0);
  await step(9).locator(".step-card").focus();
  await page.keyboard.press("Tab");
  await seen(await line.elementHandle());
  await finish(9, "done", "Written.");
  await phase(11, "running");
  await phase(10, "next");
  await finish(11, "done", "All links work.");
  await phase(10, "running");
  // A task that runs already waits for nothing more.
  await button(`Add a task between “${links}” and “${publish}”`).waitFor({
    state: "detached",
  });

  // When only the new task could be saved, the page says how to end the work.
  await step(10).hover();
  await button("Add a task after " + publish).click();
  await prompt.or(command).fill("Read the report");
  await join.click();
  await panel("Read the report").waitFor();
  await page.evaluate(() => {
    let saves = 0;
    Object.defineProperty(window.agents, "save", {
      get: () =>
        saves++ ? Promise.reject(Error("database is locked")) : undefined,
    });
  });
  await tasks
    .getByRole("button", { name: /^Add a task between .*“Read the report”$/ })
    .click();
  await prompt.or(command).fill("Write the report");
  await join.click();
  await tasks
    .getByRole("alert")
    .getByText(/ does not wait for it\. Edit that task to choose the new one/)
    .waitFor();
  // Chains can take turns, so that agents of two never change one folder at
  // the same time. The choice is there when there are two, of which one can
  // run already.
  await page.reload();
  await terminal.waitFor({ state: "attached" });
  await footer.click();
  const turns = tasks.getByLabel("One chain at a time");
  await turns.waitFor();
  await open(1);
  await button("Run this task", panel("Research the schema")).waitFor();
  await button("Run chain (4)", panel("Research the schema")).waitFor();
  await open(3);
  await button("Run to here (2)", panel("Build the page")).waitFor();
  await open(5);
  await button("Run", panel("Run the linter")).click();
  await phase(5, "running");
  await turns.check();
  await button("Run 4 tasks").click();
  const waits = (id: number, text: string) =>
    step(id).getByText(text, { exact: true }).waitFor();
  /** The card names the chain of this task by the number that is beside it. */
  const follows = async (id: number, first: number) => {
    const said = (id: number[]) => {
      const task = (id: number) =>
        document.querySelector(`[data-task="${id}"]`);
      const turn = task(id[1])!.closest(".chain")!.querySelector(".chain-turn");
      const number = turn?.querySelector("select")?.value ?? turn?.textContent;
      const line = task(id[0])!.querySelector(".step-line")!.textContent;
      return line === `After chain ${number}`;
    };
    await page.waitForFunction(said, [id, first], { polling: 50 });
  };
  await follows(1, 5);
  await finish(5, "done", "No problems.");
  await phase(1, "running");
  await button("Stop all").click();
  await button("Stop 1, don’t run 3").click();
  await turns.waitFor({ state: "detached" });
  await page.reload();
  await terminal.waitFor({ state: "attached" });
  await footer.click();
  await turns.uncheck();
  for (const [name, after] of [["Import"], ["Check the import", 7]] as const) {
    if (after) await step(after).hover();
    await button(after ? "Add a task after Import" : "New task").click();
    await prompt.or(command).fill(name);
    await button("Save task", editor).click();
    await editor.waitFor({ state: "detached" });
  }
  // The next visit puts the chains before the tasks that are alone.
  await page.keyboard.press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });
  await footer.click();
  assert.equal(await turns.isChecked(), false);
  // The choice says what it is good for.
  await tasks.getByTitle(/agents of two chains do not change/).waitFor();
  const order = () =>
    tasks.locator(".chain").evaluateAll((nodes) =>
      // The open terminal has a card too, and takes no turn.
      nodes
        .filter((node) => node.querySelector("[data-task]"))
        .map((node) =>
          [
            (node.querySelector(".chain-turn select") as HTMLInputElement)
              ?.value,
            (node.querySelector("[data-task]") as HTMLElement)!.dataset.task,
          ].join(":"),
        ),
    );
  // A task alone is not below the chains that a person wrote after it.
  assert.deepEqual(await order(), [":1", ":5", ":7"]);
  await turns.check();
  assert.deepEqual(await order(), ["1:1", "2:5", "3:7"]);
  // The order of the page is the order of the turns, and a person can set it.
  // One choice moves a chain by several turns, and it keeps the keyboard.
  const turnOf = (name: string) =>
    tasks.getByLabel(`Turn of “${name}”`, { exact: true });
  const inRow = (at: number, id: number) =>
    tasks.locator(`.chain:nth-of-type(${at}) [data-task="${id}"]`).waitFor();
  await turnOf("Import").focus();
  await turnOf("Import").selectOption("1");
  await inRow(1, 7);
  assert.deepEqual(await order(), ["1:7", "2:1", "3:5"]);
  assert(
    await turnOf("Import").evaluate((node) => node === document.activeElement),
  );
  await turnOf("Import").selectOption("3");
  await inRow(3, 7);
  await turnOf("Run the linter").selectOption("3");
  await inRow(2, 7);
  assert.deepEqual(await order(), ["1:1", "2:7", "3:5"]);
  // It is still so when the page opens again.
  await button("Terminal").click();
  await footer.click();
  await turns.waitFor();
  assert.deepEqual(await order(), ["1:1", "2:7", "3:5"]);
  await capture("tasks-turns-choice");
  await button("Run 7 tasks").click();
  await phase(1, "running");
  await waits(2, "After “Research the schema”");
  await follows(7, 1);
  await waits(8, "After “Import”");
  await follows(5, 7);
  // One failure does not end the night.
  await finish(1, "failed", "No such file");
  await phase(7, "running");
  await phase(5, "next");
  await capture("tasks-turns");
  // Once the person settles it, its chain has the turn after the one that runs.
  await open(1);
  await button("Mark as done", panel("Research the schema")).click();
  await button("Mark as done, though it failed").click();
  await follows(2, 7);
  await follows(5, 1);
  await finish(7, "done", "Imported.");
  await phase(8, "running");
  await phase(2, "next");
  // The tasks side by side in one chain still run together.
  await finish(8, "done", "It works.");
  await phase(2, "running");
  await phase(3, "running");
  await phase(5, "next");
  // A person who runs one task from its panel does not wait for a turn. The
  // next chain waits for that task.
  await open(8);
  await button("Run again", panel("Check the import")).click();
  await phase(8, "running");
  await finish(2, "done", "Built.");
  await finish(3, "done", "Built.");
  await phase(4, "running");
  await finish(4, "done", "Both are good.");
  await follows(5, 7);
  await finish(8, "done", "It works.");
  await phase(5, "running");

  // The choice stays, and holds for a start time too.
  await page.reload();
  await terminal.waitFor({ state: "attached" });
  await footer.click();
  assert(await turns.isChecked());
  await button("Run later").click();
  await tasks.getByLabel("Start at").fill("00:00");
  await button("Schedule").click();
  await step(1)
    .getByText(/^(Starts|Tomorrow) at /)
    .waitFor();
  // Only the first task has the time. The others say what they wait for.
  await waits(2, "After “Research the schema”");
  await follows(5, 1);

  // Until then, a person can change the turns and their order.
  const starts = (id: number) =>
    step(id)
      .getByText(/^(Starts|Tomorrow) at /)
      .waitFor();
  assert.deepEqual(await order(), ["1:1", "2:5"]);
  await turnOf("Run the linter").selectOption("1");
  await starts(5);
  await follows(1, 5);
  assert.deepEqual(await order(), ["1:5", "2:1"]);
  await capture("tasks-turns-time");
  await turns.uncheck();
  await starts(1);
  await starts(5);
  assert.deepEqual(await order(), [":5", ":1"]);
  await turns.check();
  await follows(1, 5);
  // A new chain waits for Run, so it has no turn beside them. One that gets
  // the same time goes last.
  await button("New task").click();
  await prompt.or(command).fill("Write the notes");
  await button("Save task", editor).click();
  await editor.waitFor({ state: "detached" });
  assert.deepEqual(await order(), ["1:5", "2:1", ":7"]);
  assert(await turns.isChecked());
  // Two new ones have no numbers either, so no number is there twice.
  await button("New task").click();
  await prompt.or(command).fill("Read the logs");
  await button("Save task", editor).click();
  await editor.waitFor({ state: "detached" });
  assert.deepEqual(await order(), ["1:5", "2:1", ":7", ":8"]);
  await capture("tasks-turns-new");
  await button("Remove", panel("Read the logs")).click();
  await panel("Read the logs").waitFor({ state: "detached" });
  await open(7);
  await button("Run later").click();
  await tasks.getByLabel("Start at").fill("00:00");
  await button("Schedule").click();
  await follows(7, 1);
  await turnOf("Write the notes").selectOption("2");
  await follows(7, 5);
  await follows(1, 7);
  // It is still so when the page opens again.
  await button("Terminal").click();
  await footer.click();
  assert(await turns.isChecked());
  assert.deepEqual(await order(), ["1:5", "2:7", "3:1"]);
  await button("Don’t run any").click();
  await button("Don’t run 6 tasks").click();
  await phase(7, "idle");
  await button("Remove", panel("Write the notes")).click();
  await turns.uncheck();
  await button("Run 5 tasks").click();
  await phase(1, "running");
  await phase(5, "running");

  // The page says why chains can take turns, once and at every size. The tasks
  // stay where they are when the words go.
  await page.reload();
  await terminal.waitFor({ state: "attached" });
  await footer.click();
  const why = tasks.getByText(/^Chains that run together can change/);
  const top = async () => (await step(1).boundingBox())!.y;
  await page.setViewportSize({ width: 640, height: 480 });
  assert(await why.isVisible());
  await capture("tasks-turns-why-640");
  await page.setViewportSize({ width: 1120, height: 720 });
  assert(await why.isVisible());
  await capture("tasks-turns-why");
  const stood = await top();
  await turns.check();
  await why.waitFor({ state: "detached" });
  assert.equal(await top(), stood, "The words take no room of the tasks");

  // A chain of four has room beside its number.
  await page.setViewportSize({ width: 1120, height: 720 });
  const chains = [
    ["Run the linter", "Fix the format", "Check the format", "Report it"],
    ["Import", "Check the import", "Test the import", "Ship the import"],
  ];
  for (const names of chains)
    for (const [at, name] of names.entries()) {
      if (name === "Run the linter") continue;
      const before = names[at - 1];
      if (before)
        await tasks.locator(".step-card", { hasText: before }).hover();
      await button(before ? "Add a task after " + before : "New task").click();
      await prompt.or(command).fill(name);
      await button("Save task", editor).click();
      await editor.waitFor({ state: "detached" });
    }
  await button("Close task").click();
  const rows = tasks.locator(".chain:has([data-task])");
  assert.equal(await rows.count(), 3);
  const cut = () =>
    rows.evaluateAll((nodes) =>
      nodes.flatMap((node) => {
        const box = (of: string) =>
          node.querySelector(of)!.getBoundingClientRect();
        const last = box("[data-last] .step-add");
        return box(".chain-turn").right > box(".step-card").left ||
          last.right > innerWidth
          ? [node.querySelector("strong")!.textContent]
          : [];
      }),
    );
  assert.deepEqual(await cut(), [], "Every chain is in view from its start");
  await capture("tasks-turns-four");

  // Beside the panel a chain scrolls. It shows its start again as soon as the
  // person goes on with another one.
  const linter = rows.filter({ hasText: "Run the linter" });
  const row = linter.locator(".flow-scroll");
  await open(5);
  await row.evaluate((node) => (node.scrollLeft = node.scrollWidth));
  await linter.locator(".flow-scroll[data-before]").waitFor();
  await capture("tasks-turns-panel");
  assert.match(
    await row.evaluate((node) => getComputedStyle(node).maskImage),
    /gradient/,
    "A card fades before it gets to the number",
  );
  await tasks.locator(".step-card", { hasText: /^Import/ }).click();
  await panel("Import").waitFor();
  assert.equal(await row.evaluate((node) => node.scrollLeft), 0);
  await linter.locator(".flow-scroll:not([data-before])").waitFor();
  // So it is when the page opens again.
  await row.evaluate((node) => (node.scrollLeft = node.scrollWidth));
  await button("Terminal").click();
  await footer.click();
  await panel("Import").waitFor();
  assert.equal(await row.evaluate((node) => node.scrollLeft), 0);
  await turns.uncheck();
  await page.keyboard.press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });

  // A footer that cannot look at the tasks does not look calm. It goes on
  // trying.
  await page.addInitScript(() => {
    if (!sessionStorage.blind) return;
    delete sessionStorage.blind;
    let agents: Window["agents"];
    Object.defineProperty(window, "agents", {
      get: () => agents,
      set: (made) => (agents = Object.assign(made, { blind: true })),
    });
  });
  await page.evaluate(() => (sessionStorage.blind = "yes"));
  await page.reload();
  await footer.getByText("could not load").waitFor();
  assert.equal(await footer.innerText(), "Tasks · could not load");
  await capture("tasks-footer-lost");
  await page.evaluate(() => (window.agents.blind = false));
  await footer.getByText("could not load").waitFor({ state: "detached" });
  console.log(
    "Browser passed the tasks page: flow, run, join, stop, schedule, results, remove",
  );
}
