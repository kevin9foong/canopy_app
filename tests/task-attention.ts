import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// A person works in another app while tasks run. Canopy calls them one time
// for each task that starts to need them, and not for one that they saw.
export async function taskAttention(page: Page, origin: string) {
  await page.goto(origin + "/index.html#overnight");
  await page.reload();
  const tasks = page.getByRole("dialog", { name: "Tasks" });
  const phase = (id: number, name: string) =>
    tasks.locator(`[data-task="${id}"][data-phase="${name}"]`).waitFor();
  const finish = (...end: Parameters<Window["agents"]["finish"]>) =>
    page.evaluate((end) => window.agents.finish(...end), end);
  const asked = () => page.evaluate(() => window.agents.asked);
  const calls = (count: number) =>
    page.waitForFunction(
      (count: number) => window.agents.asked === count,
      count,
    );
  const tell = (event: string) =>
    page.evaluate(
      (event: string) => window.dispatchEvent(new Event(event)),
      event,
    );
  /** Long enough for one more look at the tasks. */
  const look = () => page.waitForTimeout(3500);
  await tell("focus");
  await page.getByRole("button", { name: /^Tasks/ }).click();
  await tasks.getByRole("button", { name: "Run 5 tasks" }).click();
  await phase(1, "running");
  await phase(5, "running");

  // Each one that fails behind another app calls once. The page of tasks is
  // open there, and the footer does not look.
  await tell("blur");
  await look();
  assert.equal(await asked(), 0);
  await finish(1, "failed", "No connection");
  await calls(1);
  await finish(5, "interrupted", "Running npm test");
  await calls(2);
  await look();
  assert.equal(await asked(), 2);

  // The person comes back, and leaves again with both as they were.
  await tell("focus");
  await tell("blur");
  await look();
  assert.equal(await asked(), 2);
  await tell("focus");
  await page.keyboard.press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });
  console.log("Browser passed the call for a task that needs a person");
}
