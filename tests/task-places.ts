import type { Locator, Page } from "playwright-core";
import assert from "node:assert/strict";

// Tasks change while a person aims at them. A card stays where it is, and a
// press that is one too many does nothing.
export async function taskPlaces(
  page: Page,
  origin: string,
  capture: (name: string) => Promise<unknown>,
) {
  await page.setViewportSize({ width: 1120, height: 720 });
  await page.goto(origin + "/index.html#overnight");
  // Results that another check opened are not seen here.
  await page.evaluate(() => localStorage.removeItem("canopy.tasks.seen"));
  await page.reload();
  const tasks = page.getByRole("dialog", { name: "Tasks" });
  const panel = (name: string) => tasks.getByRole("complementary", { name });
  const button = (name: string, inside = tasks) =>
    inside.getByRole("button", { name, exact: true });
  const card = (id: number) => tasks.locator(`[data-task="${id}"] .step-card`);
  const phase = (id: number, name: string) =>
    tasks.locator(`[data-task="${id}"][data-phase="${name}"]`).waitFor();
  const finish = (...end: Parameters<Window["agents"]["finish"]>) =>
    page.evaluate((end) => window.agents.finish(...end), end);
  const runs = (id: number) =>
    page.evaluate((id) => window.agents.runs(id), id);
  const heights = () =>
    tasks
      .locator("[data-task]")
      .evaluateAll((nodes) =>
        Object.fromEntries(
          nodes.map((n) => [n.dataset.task, n.getBoundingClientRect().y]),
        ),
      );
  /** Press here twice, as a hand does that did not see the first one work. */
  const pressTwice = async (locator: Locator) => {
    await locator.click({ trial: true });
    const { x, y } = (await locator.boundingBox())!;
    await page.mouse.move(x + 12, y + 12);
    for (const pause of [180, 0]) {
      await page.mouse.down();
      await page.mouse.up();
      await page.waitForTimeout(pause);
    }
  };
  const footer = page.getByRole("button", { name: /^Tasks/ });
  await footer.click();
  await card(5).waitFor();

  // A second chain, below the first one. Both run.
  const form = panel("New task");
  await button("Add a task after Run the linter").click();
  await form.locator('textarea[name="instruction"]').fill("Fix what it found");
  await button("Save task", form).click();
  await panel("Fix what it found").waitFor();
  await button("Run 6 tasks").click();
  await phase(1, "running");
  await phase(5, "running");
  const before = await heights();

  // The lower one fails, is repaired and gets done. No card moves for it.
  await finish(5, "failed", "3 problems");
  await phase(5, "needs");
  assert.deepEqual(await heights(), before);
  await card(5).click();
  await button("Mark as done", panel("Run the linter")).click();
  await button("Mark as done, though it failed").click();
  await phase(7, "running");
  await finish(7, "done", "Fixed.");
  await phase(7, "done");
  assert.deepEqual(await heights(), before);
  // The next visit puts it where done tasks are.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });
  await footer.click();
  await tasks.getByRole("region", { name: "Done", exact: true }).waitFor();
  // A done task can run again there. It is then not one of the done ones.
  const places = await heights();
  await button("Run again", panel("Fix what it found")).click();
  await phase(7, "running");
  assert.deepEqual(await heights(), places);
  assert.equal(await button("Remove all").count(), 0);

  // The page says at once that the agent stops, however long that takes.
  await page.evaluate(() => {
    window.agents.stop = new Promise((done) => (window.letGo = done));
  });
  const linter = panel("Fix what it found");
  await pressTwice(button("Stop", linter));
  await button("Stopping…", linter).waitFor();
  await card(7).getByText("Stopping…").waitFor();
  await capture("task-stopping");
  await page.evaluate(() => {
    window.letGo();
    delete window.agents.stop;
  });
  await phase(7, "idle");
  assert.deepEqual(await runs(7), ["done", "cancelled"]);

  // A second press on Stop does not land on Run, and one on Run not on Stop.
  await button("Run", linter).click();
  await phase(7, "running");
  await pressTwice(button("Stop", linter));
  await phase(7, "idle");
  await page.waitForTimeout(900);
  assert.deepEqual((await runs(7)).slice(2), ["cancelled"]);
  await pressTwice(button("Run", linter));
  await phase(7, "running");
  await page.waitForTimeout(900);
  assert.deepEqual((await runs(7)).slice(3), ["running"]);
  // Nor does a press on Stop that comes just after the task failed.
  const stop = button("Stop", linter);
  await stop.click({ trial: true });
  await finish(7, "failed", "No space left");
  await phase(7, "needs");
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(900);
  assert.deepEqual((await runs(7)).slice(3), ["failed"]);

  // The buttons have one order, also in the panel of a task that is done.
  const actions = () =>
    linter.locator(".panel-actions button:not(.icon)").allInnerTexts();
  const failed = ["Run again", "Mark as done", "Edit", "Remove"];
  assert.deepEqual(await actions(), failed);
  await button("Mark as done", linter).click();
  await phase(7, "done");
  assert.deepEqual(await actions(), ["Run again", "Edit", "Remove"]);

  // The top one that needs a person comes first, not the oldest one.
  await button("Run again", linter).click();
  await phase(7, "running");
  await finish(7, "failed", "No space left");
  await phase(7, "needs");
  await tasks.getByLabel("Project").selectOption("FormSG");
  await card(6).waitFor();
  await tasks.getByLabel("Project").selectOption("Canopy");
  await phase(1, "running");
  await finish(1, "failed", "No connection");
  await button("2 need you").click();
  await linter.waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });

  // When all is done, that starts at the top of the page.
  await footer.click();
  await tasks.getByLabel("Project").selectOption("FormSG");
  await button("Run 1 task").click();
  await phase(6, "running");
  // Stop all says that the agents end, however long that takes, and keeps the
  // keyboard meanwhile. The same task that waits to start again does not stop.
  await page.evaluate(() => {
    window.agents.stop = new Promise((done) => (window.letGo = done));
  });
  const header = tasks.locator(".board-tools");
  await button("Stop all", header).click();
  const sure = header.getByRole("button", { name: /^Stop \d/ });
  if (await sure.count()) await sure.click();
  await button("Stopping…", header).and(page.locator(":focus")).waitFor();
  await capture("tasks-stopping");
  await page.evaluate(() => {
    window.letGo();
    delete window.agents.stop;
  });
  await phase(6, "idle");
  await button("Run later", header).click();
  await button("Schedule", header).click();
  await phase(6, "next");
  await button("Don’t run any", header).waitFor();
  await card(6).click();
  await button("Don’t run", panel("Draft the form")).click();
  await phase(6, "idle");
  await button("Run 1 task").click();
  await phase(6, "running");
  await finish(6, "done", "The form works.");
  await phase(6, "done");
  await tasks.getByLabel("Project").selectOption("Canopy");
  await tasks.getByLabel("Project").selectOption("FormSG");
  const done = tasks.getByRole("region", { name: "Done", exact: true });
  await done.waitFor();
  const from = (await tasks.locator(".board-body").boundingBox())!.y;
  assert(
    (await done.boundingBox())!.y - from <= 24,
    "No empty band above Done",
  );
  await capture("task-all-done");
  console.log("Browser passed tasks that keep their place, and double presses");
}
