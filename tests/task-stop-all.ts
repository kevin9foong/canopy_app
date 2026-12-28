import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// Stop all ends the work of an hour, so it asks once more. The filled button
// is the next step, and Stop stays in its place while an agent works.
export async function taskStopAll(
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
  const phase = (id: number, name: string) =>
    tasks.locator(`[data-task="${id}"][data-phase="${name}"]`).waitFor();
  const open = (id: number) =>
    tasks.locator(`[data-task="${id}"] .step-card`).click();
  const focused = (name: string) =>
    button(name).evaluate((node) => node === document.activeElement);
  const finish = (...end: Parameters<Window["agents"]["finish"]>) =>
    page.evaluate((end) => window.agents.finish(...end), end);
  /** The filled buttons, by the colour that a person sees. */
  const filled = () =>
    tasks.getByRole("button").evaluateAll((all) => {
      const accent = getComputedStyle(document.querySelector(".task-board")!)
        .getPropertyValue("--accent")
        .trim();
      const probe = document.createElement("i");
      probe.style.color = accent;
      document.querySelector(".task-board")!.append(probe);
      const colour = getComputedStyle(probe).color;
      probe.remove();
      return all
        .filter((node) => getComputedStyle(node).backgroundColor === colour)
        .map((node) => node.textContent);
    });
  await page.getByRole("button", { name: /^Tasks/ }).click();
  await phase(5, "idle");
  assert.deepEqual(await filled(), ["Run 5 tasks"]);
  // The panel and the form each have the next step, so the header steps back.
  await button("Run the linter, not started").click();
  assert.deepEqual(await filled(), ["Run"]);
  await button("Edit").click();
  await panel("Edit task").waitFor();
  const [save, ...others] = await filled();
  assert.match(save, /^Save task/);
  assert.deepEqual(others, []);
  await button("Cancel").click();
  await button("Close task").click();
  await button("Run 5 tasks").click();
  await phase(1, "running");
  await phase(5, "running");
  assert.deepEqual(await filled(), ["New task"]);

  // One press asks. The number of tasks that stop is in the question.
  await button("Stop all").click();
  const sure = button("Stop 2, don’t run 3");
  await sure.waitFor();
  await capture("task-stop-all");
  // The question is short, so the tasks do not move down for it.
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 640, height: 480 });
  const top = () =>
    tasks.locator(".board-body").evaluate((el) => el.getBoundingClientRect().y);
  const start = await top();
  await button("Stop all").click();
  await sure.waitFor();
  await capture("task-stop-all-640");
  assert.equal(await top(), start, "The tasks stay where they are");
  await page.keyboard.press("Escape");
  await button("Stop all").waitFor();
  await page.setViewportSize({ width: 1120, height: 720 });
  await phase(1, "running");
  // The question goes away when the person does something else.
  await button("Research the schema, running").click();
  await button("Stop all").waitFor();
  await phase(1, "running");
  // A double-click is one press.
  await button("Stop all").dblclick();
  await sure.waitFor();
  await phase(5, "running");
  await sure.click();
  await phase(1, "idle");
  await button("Run 5 tasks").waitFor();
  assert.equal(await button("Stop all").count(), 0);

  // With the keyboard it is the same. Escape takes back the first press, and
  // nothing else.
  await button("Close task").click();
  await button("Run 5 tasks").click();
  await phase(5, "running");
  await button("Stop all").focus();
  await page.keyboard.press("Enter");
  await sure.waitFor();
  await page.keyboard.press("Tab");
  await button("Stop all").waitFor();
  await phase(5, "running");
  // A key that a person holds is one press.
  await button("Stop all").focus();
  for (let n = 0; n < 4; n++) await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await sure.waitFor();
  await phase(5, "running");
  await page.keyboard.press("Escape");
  await button("Stop all").waitFor();
  await open(5);
  await button("Stop all").click();
  await sure.waitFor();
  await page.keyboard.press("Escape");
  await button("Stop all").waitFor();
  await panel("Run the linter").waitFor();
  assert(await focused("Stop all"));
  await page.keyboard.press("Escape");
  await panel("Run the linter").waitFor({ state: "detached" });
  // A page that a person opens again asks again, also after a quick look.
  await button("Stop all").click();
  await sure.waitFor();
  await page.keyboard.press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });
  await page.keyboard.press("Control+Shift+b");
  await button("Stop all").waitFor();
  await phase(5, "running");

  // A stopped task is not the next step while another one needs a person.
  await finish(1, "failed", "No connection");
  await button("Run the linter, running").click();
  await button("Stop", panel("Run the linter")).click();
  await phase(5, "idle");
  await button("Close task").click();
  assert.deepEqual(await filled(), []);
  await button("1 needs you").click();
  assert.deepEqual(await filled(), ["Run again"]);
  await button("Run again").click();
  await phase(1, "running");

  // What the agent does now is under the buttons, and nothing of it is cut.
  const stop = button("Stop", panel("Research the schema"));
  const place = () => stop.boundingBox();
  const before = await place();
  const long =
    "Reading every migration in the folder of the service to find the one " +
    "that added the column for the address of the person";
  await page.evaluate((text) => window.agents.doing(1, text), long);
  const doing = panel("Research the schema").getByText(long);
  await doing.waitFor();
  assert.deepEqual(await place(), before, "Stop stays in its place");
  assert(
    await doing.evaluate((node) => {
      const { clientWidth, scrollWidth, clientHeight } = node;
      const row = parseFloat(getComputedStyle(node).lineHeight);
      return scrollWidth <= clientWidth && clientHeight > 1.5 * row;
    }),
    "The whole line is in view",
  );
  await capture("task-long-progress");

  // Stop is the first button of a task, beside Edit. One press ends a task that
  // started wrong. When the agent worked for a while, Stop asks, and the second
  // press is in the same place.
  const ended = tasks.locator('[data-task="1"]:not([data-phase="running"])');
  const rerun = panel("Research the schema").getByRole("button", {
    name: /^Run( again)?$/,
  });
  await stop.click();
  await ended.waitFor();
  await rerun.click();
  await phase(1, "running");
  await page.evaluate(() => {
    const real = Date.now;
    Date.now = () => real() + 180_000;
    window.back = () => (Date.now = real);
  });
  await stop.dblclick();
  const again = button("Stop this run", panel("Research the schema"));
  await again.waitFor();
  assert.deepEqual(await again.boundingBox(), before);
  await tasks
    .getByText("A new run starts over with a fresh context.")
    .waitFor();
  await capture("task-stop-asks");
  await phase(1, "running");
  await page.keyboard.press("Escape");
  await stop.waitFor();
  await stop.click();
  await again.click();
  await ended.waitFor();
  await page.evaluate(() => window.back());
  await rerun.click();
  await phase(1, "running");

  // A project with no task has its next step in the middle of the page.
  await tasks.getByLabel("Project").selectOption("FormSG");
  await button("Draft the form, not started").click();
  await button("Remove").click();
  await tasks.getByText("No tasks in FormSG yet").waitFor();
  assert.deepEqual(await filled(), ["Create the first task"]);
  await capture("task-first");

  // Remove asks in its place, and says which tasks start without this one.
  const remove = (name: string) =>
    panel(name).getByRole("button", { name: /^Remove( for good)?$/ });
  await tasks.getByLabel("Project").selectOption("Canopy");
  await button("Run the linter, stopped").click();
  await remove("Run the linter").click();
  const note = tasks.getByText("Press again to remove this task");
  await note.waitFor();
  assert.equal(
    await note.innerText(),
    "Press again to remove this task and its results for good.",
  );
  await finish(1, "failed", "No connection");
  await phase(1, "needs");
  // It has no results yet, and the next task gets something else to wait for.
  await button("Build the client, up next").click();
  await remove("Build the client").click();
  assert.equal(
    await note.innerText(),
    "Press again to remove this task for good. “Review both” then waits for “Research the schema” instead.",
  );
  await capture("task-remove-between");
  await button("Research the schema, needs you").click();
  assert.equal(await note.count(), 0);
  const first = await remove("Research the schema").boundingBox();
  await remove("Research the schema").click();
  await panel("Research the schema")
    .getByText("“Build the client” and “Build the page” can then start")
    .waitFor();
  assert.deepEqual(await remove("Research the schema").boundingBox(), first);
  await capture("task-remove");
  await button("Remove for good").click();
  await phase(2, "running");
  await phase(3, "running");

  // Mark as done passes a failed run on to the next task, so it asks as well.
  await finish(2, "failed", "No connection");
  await button("Build the client, needs you").click();
  const client = panel("Build the client");
  assert.equal(
    await button("Mark as done", client).getAttribute("title"),
    "Go on with the next tasks. This cannot be undone.",
  );
  await button("Mark as done", client).dblclick();
  await client
    .getByText(
      "This run failed. Press again to let “Review both” go on with what it left.",
    )
    .waitFor();
  await capture("task-mark-failed-asks");
  await phase(2, "needs");
  await page.keyboard.press("Escape");
  await button("Mark as done", client).click();
  await button("Mark as done, though it failed", client).click();
  await phase(2, "done");
  await finish(3, "done", "It works.");
  await phase(4, "running");
  // Nothing goes on after this one.
  await finish(4, "failed", "No connection");
  await button("Review both, needs you").click();
  const accept = button("Mark as done", panel("Review both"));
  assert.equal(await accept.getAttribute("title"), "This cannot be undone.");
  await accept.click();
  await phase(4, "done");
  await page.keyboard.press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });
  console.log(
    "Browser passed Stop all, Remove, the filled button, a still Stop",
  );
}
