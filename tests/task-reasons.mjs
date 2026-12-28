import assert from "node:assert/strict";

// A person comes back to tasks that need them. The panel says why, in words
// for a person, whatever went wrong.
export async function taskReasons(page, origin, capture) {
  await page.setViewportSize({ width: 1120, height: 720 });
  await page.goto(origin + "/index.html#overnight");
  await page.reload();
  const tasks = page.getByRole("dialog", { name: "Tasks" });
  const panel = (name) => tasks.getByRole("complementary", { name });
  const button = (name, inside = tasks) =>
    inside.getByRole("button", { name, exact: true });
  const card = (id) => tasks.locator(`[data-task="${id}"] .step-card`);
  const phase = (id, name) =>
    tasks.locator(`[data-task="${id}"][data-phase="${name}"]`).waitFor();
  const finish = (...end) =>
    page.evaluate((end) => window.agents.finish(...end), end);
  /** The state of the panel, and nothing that only a developer can read. */
  const says = async (name, text) => {
    await panel(name).getByRole("status").getByText(text).waitFor();
    assert.doesNotMatch(await panel(name).innerText(), /exit=|os error|Some\(/);
  };
  await page.getByRole("button", { name: /^Tasks/ }).click();
  await card(5).waitFor();

  // It never ran, so there is no result that could say why.
  await page.evaluate(() =>
    window.agents.problems.set(
      1,
      "Choose a folder that exists, by its full path: No such file or directory (os error 2)",
    ),
  );
  await phase(1, "needs");
  await card(1).getByText("Could not start · Choose a folder").waitFor();
  await card(1).click();
  await says("Research the schema", "Could not start · Choose a folder that");
  await capture("task-reason-folder");

  // Canopy closed while it ran, and cannot know how it ended.
  await button("Run again", panel("Research the schema")).click();
  await phase(1, "running");
  await finish(1, "review", "");
  await says("Research the schema", "Canopy closed while this ran");
  await says("Research the schema", "Check the folder. Then mark the task as");
  await capture("task-reason-lost");

  // One line says it all, so the page does not say it twice.
  await button("Run again", panel("Research the schema")).click();
  await phase(1, "running");
  await finish(1, "failed", "The agent stopped with exit code Some(1)");
  await says("Research the schema", "Failed · Ended with code 1");
  const result = panel("Research the schema").getByRole("region", {
    name: "Result",
  });
  assert.equal(await result.count(), 0);

  // A later run that could not start does not show the result of the one
  // before as its own.
  await page.evaluate(() =>
    window.agents.problems.set(1, "Codex is not installed."),
  );
  await says("Research the schema", "Could not start · Codex is not installed");
  await panel("Research the schema").getByText("Earlier results (2)").waitFor();

  // What was not allowed, and where a person can allow it.
  await button("Run again", panel("Research the schema")).click();
  await phase(1, "running");
  await finish(1, "interrupted", "Running npm test");
  await says("Research the schema", "Not allowed · Running npm test");
  await says("Research the schema", "To allow it, type /permissions in Claude");

  // The list in the form says the same about a task, and is quiet about one
  // that did not start.
  await button("New task").click();
  const list = panel("New task").getByRole("group", { name: "Start after" });
  const states = list.getByRole("img", { name: "Needs you", exact: true });
  assert.equal(await states.count(), 1);
  assert(await states.locator("svg").isVisible());
  assert.equal(await list.locator("svg").count(), 1);
  await button("Cancel", panel("New task")).click();

  // A command that failed or took too long.
  const record = (exit, late) =>
    `shell exit=${exit} status=Failed cancelled=false timed_out=${late} truncated=false invalid_stream=false`;
  await card(5).click();
  await button("Run", panel("Run the linter")).click();
  await phase(5, "running");
  await finish(5, "failed", "3 problems", record(1, false));
  await says("Run the linter", "Failed · Ended with code 1");
  await card(5).getByText("Failed · Ended with code 1").waitFor();
  const output = panel("Run the linter").getByRole("region", {
    name: "Output",
  });
  await output.getByText("3 problems").waitFor();
  await button("Run again", panel("Run the linter")).click();
  await phase(5, "running");
  await finish(5, "failed", "", record("unknown", true));
  await says("Run the linter", "Failed · Reached the time limit");

  // The end of a reason does not stand alone under the buttons.
  await button("Run again", panel("Run the linter")).click();
  await phase(5, "running");
  const some = "The server refused the request. ".repeat(7) + "It is kept.";
  await finish(5, "failed", some);
  await says("Run the linter", "Failed · " + some);
  assert.equal(await output.count(), 0);

  // A long reason leaves the buttons in view. The output has the rest of it,
  // and not the same words again.
  await button("Run again", panel("Run the linter")).click();
  await phase(5, "running");
  const long = "The server refused the request. ".repeat(12) + "Code 4711";
  await finish(5, "failed", long);
  await phase(5, "needs");
  const short = panel("Run the linter").getByRole("status");
  assert((await short.innerText()).length < 300);
  await output.getByText("Code 4711").waitFor();
  const [, above] = (await short.innerText()).split(/Failed · |…/);
  const [, rest] = (await output.locator("pre").innerText()).split("…");
  assert.equal(`${above} ${rest}`, long);
  await capture("task-reason-long");

  // The line on the card has the words of a table, not its marks.
  await button("Run again", panel("Run the linter")).click();
  await phase(5, "running");
  await finish(5, "done", "| Rule | Found |\n| --- | --- |\n| no-var | 3 |");
  await card(5).getByText("Rule · Found").waitFor();

  // One state has one name, on the card and in the panel.
  await button("Run again", panel("Run the linter")).click();
  await phase(5, "running");
  await finish(5, "cancelled", "", "claude exit=unknown");
  await button("Run the linter, stopped").waitFor();
  await says("Run the linter", "Stopped");
  // A run that just started does not show how the last one ended as its own,
  // also before the page has read the new one.
  const state = panel("Run the linter").getByRole("status");
  await state.getByText("took under a minute").waitFor();
  await page.evaluate(() => (window.agents.unreadable = true));
  await button("Run", panel("Run the linter")).click();
  await phase(5, "running");
  await state.getByText("Running").waitFor();
  assert.equal(await state.getByText("took under a minute").count(), 0);
  assert.equal(await output.count(), 0);
  await page.evaluate(() => (window.agents.unreadable = false));
  await finish(5, "stale", "Edited since it ran");
  await button("Run the linter, edited since it ran").waitFor();
  await says("Run the linter", "Edited since it ran");

  // The work of a run that Canopy lost can be complete. The person says so,
  // and the next tasks start. Those words do not look like a problem.
  await card(1).click();
  await button("Run again", panel("Research the schema")).click();
  await phase(1, "running");
  await finish(1, "review", "");
  await phase(1, "needs");
  await button("Mark as done", panel("Research the schema")).click();
  await phase(1, "done");
  const marked = panel("Research the schema").getByText("Marked as done by");
  const colour = (node) => getComputedStyle(node).color;
  assert.equal(
    await marked.evaluate(colour),
    await panel("Research the schema").locator("dt").first().evaluate(colour),
  );
  await capture("task-marked");

  // A result that did not load can be asked for again.
  await card(5).click();
  await page.evaluate(() => (window.agents.unreadable = true));
  await card(1).click();
  const failed = panel("Research the schema").getByRole("alert");
  await failed
    .getByText("Could not load the result. Another program uses the task data.")
    .waitFor();
  await capture("task-result-lost");
  await page.evaluate(() => (window.agents.unreadable = false));
  await button("Try again", failed).focus();
  await page.keyboard.press("Enter");
  await failed.waitFor({ state: "detached" });
  // The button is gone, and the keyboard is still in the panel.
  assert(
    await panel("Research the schema").evaluate((node) =>
      node.contains(document.activeElement),
    ),
  );
  await panel("Research the schema").getByText("Earlier results (4)").waitFor();

  // One that failed and waits to run again still tells how it went.
  const client = panel("Build the client");
  await card(2).click();
  await client.getByRole("button", { name: /^Run( this task)?$/ }).click();
  await phase(2, "running");
  await finish(2, "failed", "Usage limit reached");
  await phase(2, "needs");
  await card(1).click();
  await button("Run again", panel("Research the schema")).click();
  await phase(1, "running");
  await card(2).click();
  await button("Run again", client).click();
  await phase(2, "next");
  await client.getByText("Earlier results (1)").click();
  await client.getByText("Usage limit reached").waitFor();
  await capture("task-reason-waits");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });

  // To start over and to go on with the same conversation are two buttons, and
  // each says what it does.
  await page.goto(origin + "/index.html?platform=mac&agents#tabs");
  await page.getByRole("button", { name: /^Tasks/ }).click();
  await button("Run 5 tasks").click();
  await phase(1, "running");
  await finish(1, "failed", "The agent went the wrong way");
  await phase(1, "needs");
  await card(1).click();
  const schema = panel("Research the schema");
  const resume = button("Continue in terminal", schema);
  await resume.waitFor();
  const names = await schema
    .locator(".panel-actions button:not(.icon)")
    .allTextContents();
  assert.deepEqual(names, [
    "Run again",
    "Mark as done",
    "Continue in terminal",
    "Edit",
    "Remove",
  ]);
  assert.equal(
    await button("Run again", schema).getAttribute("title"),
    "Start over with a fresh context",
  );
  assert.match(await resume.getAttribute("title"), /^Go on with the conv/);
  await capture("task-continue");
  await resume.click();
  await tasks.waitFor({ state: "hidden" });
  // It is a tab with the name of the task, and it has the keyboard.
  const opened = await page.evaluate(() => window.canopyDesk.state().active);
  assert.notEqual(opened, 1);
  await page
    .locator(`[data-pane="${opened}"][data-focused=true] textarea:focus`)
    .waitFor({ state: "attached" });

  // To correct an agent that runs, a person stops it and goes on in a terminal.
  // The good work then goes back into the chain.
  // The tabs of this page have no project, and the tasks do.
  const back = async () => {
    await page.keyboard.press("Meta+Shift+b");
    await tasks.getByLabel("Project").selectOption("Canopy");
    await card(1).click();
  };
  await back();
  await button("Run again", schema).click();
  await phase(1, "running");
  await schema.getByText("After a stop, you can continue").waitFor();
  await capture("task-running-agent");
  await button("Stop", schema).click();
  const sure = schema.locator("button.danger");
  if (await sure.count()) await sure.click();
  await says("Research the schema", "Stopped");
  assert.equal(await schema.getByText("After a stop, you can").count(), 0);
  await capture("task-stopped-agent");
  await button("Continue in terminal", schema).click();
  await tasks.waitFor({ state: "hidden" });
  await back();
  await button("Mark as done", schema).click();
  await phase(1, "done");
  for (const id of [2, 3]) await phase(id, "running");
  console.log("Browser passed why a task needs a person, in plain words");
}
