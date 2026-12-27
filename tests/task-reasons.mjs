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
  await says("Research the schema", "Check the folder, then run it again.");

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
  await says("Research the schema", "Allow it in the settings of Claude Code");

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

  // One state has one name, on the card and in the panel.
  await button("Run again", panel("Run the linter")).click();
  await phase(5, "running");
  await finish(5, "cancelled", "", "claude exit=unknown");
  await button("Run the linter, stopped").waitFor();
  await says("Run the linter", "Stopped");
  await button("Run", panel("Run the linter")).click();
  await phase(5, "running");
  await finish(5, "stale", "All good");
  await button("Run the linter, changed since it ran").waitFor();
  await says("Run the linter", "Changed since it ran");

  // A result that did not load can be asked for again.
  await page.evaluate(() => (window.agents.unreadable = true));
  await card(1).click();
  const failed = panel("Research the schema").getByRole("alert");
  await failed.getByText("Could not load the result.").waitFor();
  await page.evaluate(() => (window.agents.unreadable = false));
  await button("Try again", failed).click();
  await failed.waitFor({ state: "detached" });
  await panel("Research the schema").getByText("Earlier results (2)").waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });
  console.log("Browser passed why a task needs a person, in plain words");
}
