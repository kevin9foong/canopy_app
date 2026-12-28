import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// One reason, such as a usage limit at night, can end many tasks. One press
// runs them all again.
export async function taskAgain(
  page: Page,
  origin: string,
  capture: (name: string) => Promise<unknown>,
) {
  await page.setViewportSize({ width: 1120, height: 720 });
  await page.goto(origin + "/index.html#overnight");
  await page.reload();
  const tasks = page.getByRole("dialog", { name: "Tasks" });
  const button = (name: string) =>
    tasks.getByRole("button", { name, exact: true });
  const again = tasks.getByRole("button", { name: /^Run \d+ again$/ });
  const phase = (id: number, name: string) =>
    tasks.locator(`[data-task="${id}"][data-phase="${name}"]`).waitFor();
  const finish = (...end: Parameters<Window["agents"]["finish"]>) =>
    page.evaluate((end) => window.agents.finish(...end), end);
  await page.getByRole("button", { name: /^Tasks/ }).click();
  await button("Run 5 tasks").click();
  await phase(1, "running");
  await finish(1, "done", "Three tables.");
  for (const id of [2, 3, 5]) await phase(id, "running");

  // One that failed has its own button in its panel.
  await finish(5, "failed", "Usage limit reached");
  await button("1 needs you").waitFor();
  assert.equal(await again.count(), 0);
  // What was not allowed needs another setting first, so it does not count.
  await finish(2, "interrupted", "Running npm test");
  await button("2 need you").waitFor();
  assert.equal(await again.count(), 0);

  await finish(3, "failed", "Usage limit reached");
  await button("Run 2 again").waitFor();
  await capture("task-run-again");
  await button("Run 2 again").click();
  await phase(3, "running");
  await phase(5, "running");
  await phase(2, "needs");
  assert.equal(await again.count(), 0);

  // A usage limit ends many tasks too. They can all wait for the end of it, or
  // for the end of the last one when there are two.
  await finish(3, "failed", "You've hit your session limit · resets 3am");
  await finish(5, "failed", "You've hit your limit · resets 11:59pm");
  await button("Run 2 again").waitFor();
  // The update scenario moved the clock of the page, so ask the page.
  const hour = await page.evaluate(() => new Date().getHours());
  const last = hour < 3 ? "11:59 PM" : "3:00 AM";
  await tasks.getByText(`At ${last}`, { exact: true }).waitFor();
  await capture("task-run-all-again-later");
  await button(`Run again at ${last}`).click();
  for (const id of [3, 5]) await phase(id, "next");
  await tasks
    .locator('[data-task="5"]')
    .getByText(/^(Starts|Tomorrow) at /)
    .waitFor();
  await tasks
    .locator('[data-task="3"]')
    .getByText(/^(Starts|Tomorrow) at /)
    .waitFor();
  assert.equal(await again.count(), 0);
  // They can also run now.
  // The review waits for the page, so it does not run without it.
  for (const id of [3, 5]) {
    await tasks.locator(`[data-task="${id}"] .step-card`).click();
    await button(id === 3 ? "Don’t run 2 tasks" : "Don’t run").click();
    await phase(id, "needs");
  }
  await button("Close task").click();
  await button("Run 2 again").click();
  for (const id of [3, 5]) await phase(id, "running");

  // One that stopped at a usage limit waits for the end of the limit with one
  // press. To run it before would only fail again.
  await finish(5, "failed", "You've hit your limit · resets 3am (Asia/Tokyo)");
  await phase(5, "needs");
  await tasks.locator('[data-task="5"] .step-card').click();
  const panel = tasks.getByRole("complementary", { name: "Run the linter" });
  const press = (name: string) =>
    panel.getByRole("button", { name, exact: true });
  assert.deepEqual(await panel.locator(".primary").allInnerTexts(), [
    "At 3:00 AM",
  ]);
  await capture("task-run-again-later");
  await press("Run again at 3:00 AM").click();
  await phase(5, "next");
  await panel
    .getByRole("status")
    .getByText(/(Starts|Tomorrow) at 3:00/)
    .waitFor();
  await press("Don’t run").click();
  await phase(5, "needs");
  // The limit is over the next day, so the task can run at once. The clock
  // takes any time.
  await page.evaluate(() => {
    const now = Date.now;
    Date.now = () => now() + 25 * 60 * 60_000;
  });
  await press("Run later").click();
  assert.deepEqual(await panel.locator(".primary").allInnerTexts(), [
    "Run again",
  ]);
  const [box, side] = await Promise.all([
    panel.locator(".run-later form").boundingBox(),
    panel.boundingBox(),
  ]);
  assert(box!.x >= side!.x && box!.x + box!.width <= side!.x + side!.width);
  await press("Run later").click();
  await page.keyboard.press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });
  console.log("Browser passed one press that runs what failed again");
}
