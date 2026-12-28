import assert from "node:assert/strict";

// A person builds a flow of agents, runs it, leaves, and comes back to what
// needs them. The agents of this page are simulated.
export async function overnight(page, capture) {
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

  // A task added after one that runs joins the run.
  await step(5).hover();
  await button("Add a task after Run the linter").click();
  const editor = panel("New task");
  const prompt = editor.getByLabel("What should the agent do?");
  const command = editor.getByLabel("Which command should run?");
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
  const waits = (id, text) =>
    step(id).getByText(text, { exact: true }).waitFor();
  await waits(1, "After “Run the linter”");
  await finish(5, "done", "No problems.");
  await phase(1, "running");
  await button("Stop all").click();
  await turns.waitFor({ state: "detached" });
  await page.reload();
  await terminal.waitFor({ state: "attached" });
  await footer.click();
  await turns.uncheck();
  for (const [name, after] of [["Import"], ["Check the import", 7]]) {
    if (after) await step(after).hover();
    await button(after ? "Add a task after Import" : "New task").click();
    await prompt.or(command).fill(name);
    await button("Save task", editor).click();
    await editor.waitFor({ state: "detached" });
  }
  assert.equal(await turns.isChecked(), false);
  // The choice says what it is good for.
  await tasks.getByTitle(/agents of two chains do not change/).waitFor();
  const order = () =>
    tasks
      .locator(".chain")
      .evaluateAll((nodes) =>
        nodes.map((node) =>
          [
            node.querySelector(".chain-turn select")?.value,
            node.querySelector("[data-task]").dataset.task,
          ].join(":"),
        ),
      );
  // A task alone is not below the chains that a person wrote after it.
  assert.deepEqual(await order(), [":1", ":5", ":7"]);
  await turns.check();
  assert.deepEqual(await order(), ["1:1", "2:5", "3:7"]);
  // The order of the page is the order of the turns, and a person can set it.
  // One choice moves a chain by several turns, and it keeps the keyboard.
  const turnOf = (name) =>
    tasks.getByLabel(`Turn of “${name}”`, { exact: true });
  const inRow = (at, id) =>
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
  await waits(7, "After the chain “Research the schema”");
  await waits(8, "After “Import”");
  await waits(5, "After the chain “Import”");
  // One failure does not end the night.
  await finish(1, "failed", "No such file");
  await phase(7, "running");
  await phase(5, "next");
  await capture("tasks-turns");
  // Once the person settles it, its chain has the turn after the one that runs.
  await open(1);
  await button("Mark as done", panel("Research the schema")).click();
  await waits(2, "After the chain “Import”");
  await waits(5, "After the chain “Research the schema”");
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
  await waits(5, "After the chain “Import”");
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
    .getByText(/^Starts at /)
    .waitFor();
  // Only the first task has the time. The others say what they wait for.
  await waits(2, "After “Research the schema”");
  await waits(5, "After the chain “Research the schema”");

  // Until then, a person can change the turns and their order.
  const starts = (id) =>
    step(id)
      .getByText(/^Starts at /)
      .waitFor();
  assert.deepEqual(await order(), ["1:1", "2:5"]);
  await turnOf("Run the linter").selectOption("1");
  await starts(5);
  await waits(1, "After “Run the linter”");
  assert.deepEqual(await order(), ["1:5", "2:1"]);
  await capture("tasks-turns-time");
  await turns.uncheck();
  await starts(1);
  await starts(5);
  assert.deepEqual(await order(), [":5", ":1"]);
  await turns.check();
  await waits(1, "After “Run the linter”");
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
  await button("Remove for good", panel("Read the logs")).click();
  await panel("Read the logs").waitFor({ state: "detached" });
  await open(7);
  await button("Run later").click();
  await tasks.getByLabel("Start at").fill("00:00");
  await button("Schedule").click();
  await waits(7, "After the chain “Research the schema”");
  await turnOf("Write the notes").selectOption("2");
  await waits(7, "After “Run the linter”");
  await waits(1, "After “Write the notes”");
  // It is still so when the page opens again.
  await button("Terminal").click();
  await footer.click();
  assert(await turns.isChecked());
  assert.deepEqual(await order(), ["1:5", "2:7", "3:1"]);
  await button("Stop all").click();
  await phase(7, "idle");
  await button("Remove", panel("Write the notes")).click();
  await button("Remove for good", panel("Write the notes")).click();
  await turns.uncheck();
  await button("Run 5 tasks").click();
  await phase(1, "running");
  await phase(5, "running");

  // The page says why chains can take turns, where the header has room.
  await page.reload();
  await terminal.waitFor({ state: "attached" });
  await footer.click();
  const why = tasks.locator(".board-space").getByText(/^Chains that run/);
  const inPage = tasks.locator(".board-body").getByText(/^Chains that run/);
  const header = tasks.locator(".board-tools");
  const said = async () =>
    (await why.boundingBox()).y < (await turns.boundingBox()).y + 10;
  const tall = async () => (await header.boundingBox()).height;
  await page.setViewportSize({ width: 1120, height: 720 });
  assert(await said(), "The header says why");
  assert(!(await inPage.isVisible()), "It says so once");
  await page.setViewportSize({ width: 640, height: 480 });
  assert(!(await said()), "It has no room for that in a small window");
  assert(await inPage.isVisible(), "The page says it there");
  await capture("tasks-turns-why-640");
  const without = await tall();
  await turns.check();
  await why.waitFor({ state: "detached" });
  assert.equal(await tall(), without, "The words take no row of their own");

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
  const rows = tasks.locator(".chain");
  assert.equal(await rows.count(), 3);
  const cut = () =>
    rows.evaluateAll((nodes) =>
      nodes.flatMap((node) => {
        const box = (of) => node.querySelector(of).getBoundingClientRect();
        const last = box("[data-last] .step-add");
        return box(".chain-turn").right > box(".step-card").left ||
          last.right > innerWidth
          ? [node.querySelector("strong").textContent]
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
  console.log(
    "Browser passed the tasks page: flow, run, join, stop, schedule, results, remove",
  );
}
