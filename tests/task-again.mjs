import assert from "node:assert/strict";

// One reason, such as a usage limit at night, can end many tasks. One press
// runs them all again.
export async function taskAgain(page, origin, capture) {
  await page.setViewportSize({ width: 1120, height: 720 });
  await page.goto(origin + "/index.html#overnight");
  await page.reload();
  const tasks = page.getByRole("dialog", { name: "Tasks" });
  const button = (name) => tasks.getByRole("button", { name, exact: true });
  const again = tasks.getByRole("button", { name: /^Run \d+ again$/ });
  const phase = (id, name) =>
    tasks.locator(`[data-task="${id}"][data-phase="${name}"]`).waitFor();
  const finish = (...end) =>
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
  await page.keyboard.press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });
  console.log("Browser passed one press that runs what failed again");
}
