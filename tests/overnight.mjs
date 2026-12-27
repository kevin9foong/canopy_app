import assert from "node:assert/strict";

// A person builds a flow of agents, runs it, leaves, and comes back to what
// needs them. The agents of this page are simulated.
export async function overnight(page, capture) {
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.evaluate(() => localStorage.removeItem("canopy.tasks.seen"));
  // Changing just the hash keeps the previous fixture's Workspace mounted.
  await page.reload();
  const terminal = page.locator(
    '[data-pane="1"][data-focused=true] textarea:focus',
  );
  const tasks = page.getByRole("dialog", { name: "Tasks" });
  const step = (id) => tasks.locator(`[data-task="${id}"]`);
  const open = (id) => step(id).locator(".step-card").click();
  const panel = (name) => tasks.getByRole("complementary", { name });
  const button = (name, inside = tasks) =>
    inside.getByRole("button", { name, exact: true });
  const finish = (...end) =>
    page.evaluate((end) => window.agents.finish(...end), end);
  const phase = (id, name) =>
    tasks.locator(`[data-task="${id}"][data-phase="${name}"]`).waitFor();
  const footer = page.getByRole("button", { name: /^Tasks/ });

  // The page is about one project, that of the terminal or the first one.
  await terminal.waitFor({ state: "attached" });
  await footer.click();
  await step(5).waitFor();
  assert.equal(await tasks.locator("[data-task]").count(), 5);
  // No button looks chosen before a person moves. Tab starts at the first one.
  const focused = (locator) =>
    locator.evaluate((el) => el === document.activeElement);
  assert(await focused(tasks), "Focus the page, not its first button");
  await page.keyboard.press("Tab");
  assert(await focused(button("Terminal")), "Start Tab at the first button");
  await tasks.getByLabel("Project").selectOption("FormSG");
  await step(6).waitFor();
  assert.equal(await tasks.locator("[data-task]").count(), 1);
  // A task of another project that needs a person is one press away.
  await button("Run 1 task").click();
  await phase(6, "running");
  await tasks.getByLabel("Project").selectOption("Canopy");
  await finish(6, "failed", "No such form");
  await button("FormSG needs you").click();
  await open(6);
  await button("Mark as done", panel("Draft the form")).click();
  const settled = tasks.getByRole("region", { name: "Done", exact: true });
  await settled.getByText("Done (1)", { exact: true }).waitFor();
  await tasks.getByLabel("Project").selectOption("Canopy");
  await step(5).waitFor();

  // Tasks after the same task are in one column. The chart reads across.
  const place = async (id) => {
    const { x, y } = await step(id).boundingBox();
    return { x, y };
  };
  const [one, two, three, four] = await Promise.all([1, 2, 3, 4].map(place));
  assert.equal(two.x, three.x);
  assert(one.x < two.x && two.x < four.x);
  assert.notEqual(two.y, three.y);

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
  await form.getByText("The tasks after it wait for that.").waitFor();
  assert.equal(await button("Save and run", form).count(), 0);
  await capture("tasks-edit-running");
  // The panel says the same beside the new prompt, also to a person who comes
  // back later. The agent beside it has its prompt as it is.
  await form.locator("textarea").fill("Build the client in TypeScript.");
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
  await page.keyboard.press("Escape");
  // Nor does a new task from the terminal take its place.
  await button("Terminal").click();
  await terminal.waitFor({ state: "attached" });
  await page.keyboard.press("Control+Shift+n");
  await tasks.waitFor();
  await tasks.getByText("Save or cancel this task first.").waitFor();
  assert.equal(
    await prompt.or(command).inputValue(),
    "Fix what the linter found\nKeep it small",
  );
  await button("Add and run", editor).click();
  await phase(7, "next");
  await panel("Fix what the linter found").waitFor();

  // The page closes, the work goes on, and the footer says who needs help.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await tasks.waitFor({ state: "hidden" });
  await terminal.waitFor({ state: "attached" });
  await footer
    .getByText("2 running")
    .or(footer.getByText("3 running"))
    .waitFor();
  await finish(2, "interrupted", "Running npm test");
  await finish(3, "done", "The page is ready.");
  await footer.getByText("1 needs you").waitFor();

  // A result is new until a person opens it. To leave the page is not enough.
  await footer.click();
  await button("Build the page, done, new").waitFor();
  await button("Research the schema, done, new").waitFor();
  await step(1).getByText("New", { exact: true }).waitFor();
  await step(4).getByText("Waits for “Build the client”").waitFor();
  await button("1 needs you").click();
  const stuck = panel("Build the client");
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
  await button("Run 3 tasks").waitFor();

  // A start time is the next one that the clock shows.
  await button("Run later").click();
  await tasks.getByLabel("Start at").fill("00:00");
  await tasks.getByText("Tomorrow").waitFor();
  await button("Schedule").click();
  await step(5)
    .getByText(/^Starts at /)
    .waitFor();
  await button("Stop all").click();

  // Editing keeps the task, and removing takes it out.
  await open(5);
  await button("Edit", panel("Run the linter")).click();
  await panel("Edit task").getByLabel("Name").fill("Lint");
  await button("Save task", panel("Edit task")).click();
  await button("Remove", panel("Lint")).click();
  await button("Remove for good", panel("Lint")).click();
  await step(5).waitFor({ state: "detached" });

  // A task that failed runs with its new prompt after one press. A note stays
  // when the run ends in the meantime.
  const linted = panel("Fix what the linter found");
  await open(7);
  await button("Run", linted).click();
  await phase(7, "running");
  await button("Edit", linted).click();
  await form.getByText(note).waitFor();
  assert.equal(await form.getByText("The tasks after it").count(), 0);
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
  // To save alone stays possible.
  await finish(7, "failed", "No linter here");
  await button("Edit", linted).click();
  await button("Save task", form).click();
  await phase(7, "needs");
  await button("Run again", linted).click();
  await button("Stop", linted).click();
  await phase(7, "idle");

  // Tasks that wait for nothing are one below the other, however wide the
  // window is. The task that followed the linter is now alone, as this one is.
  await button("New task").click();
  await prompt.or(command).fill("Update the changelog");
  await button("Save task", editor).click();
  await panel("Update the changelog").waitFor();
  await open(8);
  await panel("Update the changelog").waitFor({ state: "detached" });
  const [first, second] = await Promise.all([7, 8].map(place));
  assert.equal(first.x, second.x);
  assert(first.y < second.y);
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
  await page.keyboard.press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });
  await terminal.waitFor({ state: "attached" });

  // A chain that is done goes to the end of the page, also when its results
  // are new, and all of these go away together. A task that runs stays.
  await footer.click();
  await button("Run 3 tasks").click();
  for (const id of [4, 7, 8]) await phase(id, "running");
  await finish(4, "done", "Both are ready.");
  await finish(7, "done", "Fixed.");
  await phase(7, "done");
  await page.keyboard.press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });
  await footer.click();
  // The count opens each one in turn, also from the closed section.
  await settled.getByText("Done (5) · 3 new", { exact: true }).click();
  await step(7).waitFor({ state: "detached" });
  for (const [left, name] of [
    ["3 new results", "Build the page"],
    ["2 new results", "Review both"],
    ["1 new result", "Fix what the linter found"],
  ]) {
    await button(left).click();
    await panel(name).waitFor();
    await button(name + ", done").waitFor();
  }
  await settled.getByText("Done (5)", { exact: true }).waitFor();
  await capture("tasks-done");
  await button("Remove all", settled).click();
  await capture("tasks-remove-all");
  // Going elsewhere takes the first press back.
  await step(8).locator(".step-card").focus();
  await button("Remove all", settled).click();
  await button("Remove all 5 for good", settled).click();
  await settled.waitFor({ state: "detached" });
  await panel("Fix what the linter found").waitFor({ state: "detached" });
  assert.deepEqual(
    await tasks
      .locator("[data-task]")
      .evaluateAll((nodes) => nodes.map((node) => node.dataset.task)),
    ["8"],
  );
  assert.deepEqual(await page.evaluate(() => window.agents.tasks()), [6, 8]);
  await page.keyboard.press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });
  console.log(
    "Browser passed the tasks page: flow, run, join, stop, schedule, results, remove",
  );
}
