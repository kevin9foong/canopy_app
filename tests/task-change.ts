import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// A person changes a task that runs or is done. The page says what that does
// to this run and to the tasks after it, and runs the task with the change.
export async function taskChange(
  page: Page,
  origin: string,
  capture: (name: string) => Promise<unknown>,
) {
  await page.setViewportSize({ width: 1120, height: 720 });
  await page.goto(origin + "/index.html#overnight");
  await page.reload();
  const tasks = page.getByRole("dialog", { name: "Tasks" });
  const panel = (name: string) => tasks.getByRole("complementary", { name });
  const button = (name: string, inside = tasks) =>
    inside.getByRole("button", { name, exact: true });
  const open = (id: number) =>
    tasks.locator(`[data-task="${id}"] .step-card`).click();
  const phase = (id: number, name: string) =>
    tasks.locator(`[data-task="${id}"][data-phase="${name}"]`).waitFor();
  const finish = (...end: Parameters<Window["agents"]["finish"]>) =>
    page.evaluate((end) => window.agents.finish(...end), end);
  const runs = (id: number) =>
    page.evaluate((id) => window.agents.runs(id), id);
  const ran = (id: number, count: number) =>
    page.waitForFunction(
      ([id, count]) => window.agents.runs(id).length === count,
      [id, count],
    );
  // An agent can be slow to end.
  const holdStop = () =>
    page.evaluate(() => {
      window.agents.stop = new Promise((done) => (window.stopNow = done));
    });
  const letStop = () => page.evaluate(() => window.stopNow());
  const schema = panel("Research the schema");
  const form = panel("Edit task");
  const save = form.getByRole("button", { name: /^Save( task)?$/ });
  const now = form.getByRole("button", { name: /^Stop and run/ });
  const later = form.getByRole("button", { name: /^Save for next run/ });
  const sure = button("Stop and start over", form);
  const stopAndRun = async () => {
    await now.click();
    await sure.click();
  };
  const change = async (text: string) => {
    await button("Edit").click();
    await form.locator('textarea[name="instruction"]').fill(text);
  };

  await page.getByRole("button", { name: /^Tasks/ }).click();
  await button("Run 5 tasks").click();
  await phase(1, "running");

  // The key that saves a task saves this one too, and the agent goes on.
  await open(1);
  await change("Research the schema of the forms.");
  await form
    .getByText("or stop it now and start over with a fresh context.")
    .waitFor();
  await capture("task-stop-and-run");
  await page.keyboard.press("Control+Enter");
  await schema.getByText("before the last change").waitFor();
  assert.deepEqual(await runs(1), ["running"]);

  // Two presses stop the agent and start it over with the new prompt. The
  // tasks after it wait for the new run.
  await button("Edit").click();
  await now.dblclick();
  await sure.waitFor();
  await capture("task-stop-and-run-asks");
  await page.keyboard.press("Escape");
  await now.waitFor();
  // The question leaves the prompt where the person reads it.
  await page.setViewportSize({ width: 1120, height: 480 });
  await form.locator('textarea[name="instruction"]').focus();
  const body = form.locator(".side-body");
  await body.evaluate((node) => (node.scrollTop = 0));
  const { x, y } = (await now.boundingBox())!;
  await page.mouse.click(x + 10, y + 10);
  await sure.waitFor();
  assert.equal(
    await body.evaluate((node) => node.scrollTop),
    0,
    "The form stays in place",
  );
  await capture("task-stop-and-run-still");
  await page.keyboard.press("Escape");
  await now.waitFor();
  await page.setViewportSize({ width: 1120, height: 720 });
  // The key of this button, when it has one, asks as well.
  if (await now.getAttribute("aria-keyshortcuts")) {
    await form.locator('textarea[name="instruction"]').focus();
    await page.keyboard.press("Control+Shift+Enter");
    await sure.waitFor();
    await page.keyboard.press("Escape");
    await now.waitFor();
  }
  assert.deepEqual(await runs(1), ["running"]);
  await stopAndRun();
  await ran(1, 2);
  assert.deepEqual(await runs(1), ["cancelled", "running"]);
  assert.equal(
    await page.evaluate(() => window.agents.saved(1).instruction),
    "Research the schema of the forms.",
  );
  await phase(1, "running");
  for (const id of [2, 3, 4]) await phase(id, "next");
  assert.equal(await schema.getByText("before the last change").count(), 0);

  // While the agent ends, the panel says what comes. Nothing runs twice.
  await holdStop();
  await change("Research the schema of the responses.");
  await stopAndRun();
  await schema.getByText("This run stops now.").waitFor();
  await button("Stopping…", schema).waitFor();
  await capture("task-stops-to-run");
  await page.waitForTimeout(700);
  assert.deepEqual(await runs(1), ["cancelled", "running"]);
  await letStop();
  await ran(1, 3);
  await page.waitForTimeout(700);
  assert.deepEqual(await runs(1), ["cancelled", "cancelled", "running"]);
  await schema.getByText("This run stops now.").waitFor({ state: "detached" });

  // The run can end by itself before the stop. The tasks after it do not start
  // with a result of the old prompt.
  await holdStop();
  await change("Research both schemas.");
  await stopAndRun();
  await schema.getByText("This run stops now.").waitFor();
  await finish(1, "done", "An answer to the old prompt");
  await ran(1, 4);
  await letStop();
  await page.waitForTimeout(700);
  assert.equal((await runs(1)).join(), "cancelled,cancelled,done,running");
  for (const id of [2, 3, 4]) await phase(id, "next");

  // A person who stops everything meanwhile gets no new run.
  await holdStop();
  await change("Research all schemas.");
  await stopAndRun();
  await schema.getByText("This run stops now.").waitFor();
  await button("Stop all").click();
  const all = tasks.getByRole("button", { name: /^Stop \d/ });
  if (await all.count()) await all.click();
  await letStop();
  await phase(1, "idle");
  await page.waitForTimeout(700);
  assert.equal((await runs(1)).length, 4);
  await phase(2, "idle");
  await page.evaluate(() => delete window.agents.stop);

  // The next chain would take the turn of this one as soon as its run stops.
  // The form then offers only to save.
  await tasks.getByLabel("One chain at a time").check();
  await button("Run 5 tasks").click();
  await phase(1, "running");
  await tasks.getByText("After chain 1").waitFor();
  await button("Edit").click();
  await form.getByText("When it ends, run the task again.").waitFor();
  assert.equal(await now.count(), 0);
  await capture("task-edit-turns");
  await button("Cancel", form).click();
  await button("Stop all").click();
  await tasks.getByRole("button", { name: /^Stop \d/ }).click();
  await tasks.getByLabel("One chain at a time").uncheck();

  // The run can also go on. When it ends, the chain waits for the person, and
  // the footer says so.
  await button("Run 5 tasks").click();
  await phase(1, "running");
  await change("Research each schema.");
  await later.click();
  await schema.getByText("before the last change").waitFor();
  await finish(1, "done", "An answer to the old prompt");
  await phase(1, "needs");
  await tasks
    .locator('[data-task="1"]')
    .getByText("Edited since it ran")
    .waitFor();
  await schema.getByText("An answer to the old prompt").first().waitFor();
  await capture("task-changed-needs-you");
  for (const id of [2, 3, 4]) await phase(id, "next");
  await page.keyboard.press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });
  const footer = page.getByRole("button", { name: /^Tasks/ });
  await footer.getByText("1 needs you").click();
  await button("Run again", schema).click();
  await phase(1, "running");

  // The tasks after one that does not run do not run either, so none of them
  // needs the person.
  await open(4);
  await button("Don’t run", panel("Review both")).click();
  await phase(4, "idle");
  await button("Run", panel("Review both")).click();
  await phase(4, "next");
  await open(2);
  const client = panel("Build the client");
  await button("Don’t run 2 tasks", client).click();
  await phase(2, "idle");
  await phase(4, "idle");
  await open(4);
  await button("Run 2 tasks", panel("Review both")).click();
  for (const id of [2, 4]) await phase(id, "next");
  await open(1);
  await button("Stop", schema).click();
  const sureStop = tasks.locator(".panel-actions .danger");
  if (await sureStop.count()) await sureStop.click();
  await phase(1, "needs");
  await tasks.locator('[data-task="1"]').getByText("Stopped").waitFor();
  await schema.getByText("wait until you run it again or mark it").waitFor();
  await capture("task-stopped-needs-you");
  await page.keyboard.press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });
  await footer.getByText("1 needs you").click();
  await button("Run again", schema).click();
  await phase(1, "running");

  // The run ends well while the person types. The form then runs the task.
  await change("Research every schema.");
  await form.getByText("If you save before this run ends").waitFor();
  await finish(1, "done", "An answer to the old prompt");
  await form.getByText("This run ended without your change.").waitFor();
  await button("Save and run", form).click();
  await phase(1, "running");
  // The tasks after it started with the answer to the old prompt. They say so,
  // and keep their results when a new answer comes.
  await open(2);
  const old = client.locator(".panel-used");
  await old.getByText(/^Used the reply from Research the schema, /).waitFor();
  assert.equal(
    await old.getByText("An answer to the old prompt").isVisible(),
    false,
  );
  await old.locator("summary").click();
  await old.getByText("An answer to the old prompt").waitFor();
  await capture("task-used-reply");
  // A long reply scrolls in its own place, and does not cover what is under it.
  const reply = old.locator(".panel-answer");
  await reply.evaluate((node) => {
    for (let i = 0; i < 40; i++) node.append(document.createElement("hr"));
  });
  const ends = (await reply.boundingBox())!;
  const details = await client.locator("dl").boundingBox();
  assert(ends!.y + ends!.height <= details!.y);
  assert.equal(await old.getByText(/^Newer/).count(), 0);
  await finish(1, "done", "One table.");
  // The open panel says so at once, and the task stays as it is.
  await old.getByText(/^Newer reply at \d/).waitFor();
  await old.locator("summary").click();
  await capture("task-newer-reply");
  await old.locator("summary").click();
  await finish(3, "done", "The page works.");
  await phase(3, "done");
  await old.getByText("An answer to the old prompt").waitFor();

  // The form for a failed task says why it failed, also when that is long.
  await finish(2, "failed", "No connection to the registry");
  await phase(2, "needs");
  await open(2);
  await button("Edit", client).click();
  const told = form.getByText("Failed · No connection to the registry");
  await told.waitFor();
  await capture("task-edit-failed");
  await button("Cancel", form).click();
  await button("Run again", client).click();
  await phase(2, "running");
  await finish(2, "failed", "The registry refused the request. ".repeat(20));
  await phase(2, "needs");
  await button("Edit", client).click();
  const long = form.getByText("Failed · The registry refused");
  assert((await long.boundingBox())!.height < 90);
  await capture("task-edit-failed-long");
  await button("Cancel", form).click();
  await button("Run again", client).click();
  await phase(2, "running");
  await open(1);

  // The tasks after a done one stay as they are when it changes. To save it as
  // it is changes nothing.
  await finish(2, "done", "The client works.");
  await phase(4, "running");
  // A new run of the task got the new answer. The last task has one of each.
  await open(2);
  await old.locator("summary").click();
  await old.getByText("One table.").waitFor();
  assert.equal(await old.getByText(/^Newer/).count(), 0);
  await open(4);
  const both = panel("Review both").locator(".panel-used");
  assert.equal(await both.count(), 2);
  await capture("task-used-replies");
  await open(1);
  assert.equal(await schema.locator(".panel-used").count(), 0);
  await finish(4, "done", "No remarks.");
  await phase(4, "done");
  await capture("task-done-before-others");
  // One press runs them all again, one after the other.
  await button("Run from here (4)", schema).click();
  await phase(1, "running");
  for (const id of [2, 3, 4]) await phase(id, "next");
  await finish(1, "done", "Two tables.");
  for (const id of [2, 3]) await phase(id, "running");
  for (const id of [2, 3]) await finish(id, "done", "It works.");
  await phase(4, "running");
  await finish(4, "done", "No remarks.");
  for (const id of [1, 2, 3, 4]) await phase(id, "done");
  await button("Edit", schema).click();
  await form.getByText("The tasks after it stay as they are.").waitFor();
  await capture("task-edit-done");
  await save.click();
  await schema.waitFor();
  // The page looks at the tasks again meanwhile.
  await page.waitForTimeout(900);
  for (const id of [1, 2, 3, 4]) await phase(id, "done");
  await change("Research one schema.");
  await save.click();
  await phase(1, "idle");
  for (const id of [2, 3, 4]) await phase(id, "done");
  // Only the task that the person changed says so.
  const says = (id: number, words: string) =>
    tasks.locator(`[data-task="${id}"]`).getByText(words).waitFor();
  await says(1, "Edited since it ran");
  assert.equal(await tasks.getByText("Out of date").count(), 0);
  await capture("task-changed-alone");
  // A new task can go between two that are done. Only the one after it must
  // run again.
  await button(
    "Add a task between “Build the client” and “Review both”",
  ).click();
  const fresh = panel("New task");
  await fresh.getByText("“Review both” is done. It must run again").waitFor();
  await capture("task-between-done");
  await fresh.locator('textarea[name="instruction"]').fill("Check the client");
  await fresh.getByRole("button", { name: /^Save task/ }).click();
  await panel("Check the client").waitFor();
  await phase(4, "idle");
  await says(4, "Edited since it ran");
  for (const id of [2, 3]) await phase(id, "done");
  await capture("task-between-done-saved");
  await open(1);
  // One press also runs a task that is done, with its change.
  await change("Research this schema.");
  await button("Save and run", form).click();
  await phase(1, "running");
  assert.equal(
    await page.evaluate(() => window.agents.saved(1).instruction),
    "Research this schema.",
  );
  // The tasks after it are not in the queue, so none of them waits.
  await button("Edit").click();
  await form.getByText("This run does not get your change.").waitFor();
  assert.equal(await form.getByText("If you save before").count(), 0);
  await button("Cancel", form).click();
  await open(4);
  assert.equal(await panel("Review both").getByText("must also").count(), 0);
  console.log("Browser passed a change to a task that runs or is done");
}
