import assert from "node:assert/strict";

// Canopy ends with tasks in the queue, as after a crash or a forced restart.
// The person comes back, sees what never ran, and decides.
export async function taskRestart(page, origin, capture) {
  await page.goto(origin + "/index.html#overnight");
  await page.reload();
  await page.setViewportSize({ width: 1120, height: 720 });
  const tasks = page.getByRole("dialog", { name: "Tasks" });
  const footer = page.getByRole("button", { name: /^Tasks/ });
  const button = (name, inside = tasks) =>
    inside.getByRole("button", { name, exact: true });
  const phase = (id, name) =>
    tasks.locator(`[data-task="${id}"][data-phase="${name}"]`).waitFor();
  const line = (id, text) =>
    tasks.locator(`[data-task="${id}"]`).getByText(text).waitFor();
  const restart = (late) =>
    page.evaluate((late) => window.agents.restart(late), late);
  const notice = tasks.locator(".board-missed");
  const says = (words) => notice.getByText(words).waitFor();
  const midnight = async (inside) => {
    await button("Run later", inside).click();
    await inside.getByLabel("Start at").fill("00:00");
    await button("Schedule", inside).click();
  };

  // The night did not begin yet. The footer calls the person.
  await footer.click();
  await midnight(tasks);
  await line(1, /^Starts at /);
  assert.equal(await notice.count(), 0);
  await page.keyboard.press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });
  await restart();
  await footer.getByText("5 need you").waitFor();
  await footer.click();
  await says(/^5 tasks did not run, because Canopy closed\./);
  await says(/They can still start at /);
  await line(4, "Canopy closed before this ran");
  assert.equal(await button("Run later", notice).count(), 0);
  await capture("tasks-missed-ahead");
  await button("Put back in the queue").click();
  await notice.waitFor({ state: "detached" });
  for (const id of [1, 2, 3, 4, 5]) await phase(id, "next");
  await line(1, /^Starts at /);

  // The time has passed. Nothing starts until the person says so, now or at
  // another time.
  await restart(true);
  await says(/Their start time has passed\./);
  await page.waitForTimeout(1500);
  for (const id of [1, 2, 3, 4, 5]) await phase(id, "needs");
  await capture("tasks-missed");
  await midnight(notice);
  await line(1, /^Starts at /);
  await restart(true);
  await button("Run now").click();
  await phase(1, "running");
  await phase(5, "running");
  await phase(2, "next");

  // Tasks that wait for one that was cut off need that one first.
  await restart();
  await says(
    "3 tasks did not run, because Canopy closed. They wait for “Research the schema”, so check that one too.",
  );
  await phase(1, "needs");
  await capture("tasks-missed-chain");
  // One of them can go by itself, and Dismiss takes the rest.
  await tasks.locator('[data-task="4"] .step-card').click();
  await button("Don’t run").click();
  await says(/^2 tasks did not run/);
  await phase(4, "idle");
  await button("Dismiss").click();
  await notice.waitFor({ state: "detached" });
  await phase(2, "idle");
  await phase(3, "idle");
  await page.keyboard.press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });
  await footer.getByText("2 need you").waitFor();
  console.log("Browser passed the tasks that a restart kept from running");
}
