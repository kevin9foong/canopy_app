import type { Locator, Page } from "playwright-core";
import assert from "node:assert/strict";

// Canopy ends with tasks in the queue, as after a crash or a forced restart.
// The person comes back, sees what never ran, and decides.
export async function taskRestart(
  page: Page,
  origin: string,
  capture: (name: string) => Promise<unknown>,
) {
  await page.goto(origin + "/index.html#overnight");
  await page.reload();
  await page.setViewportSize({ width: 1120, height: 720 });
  const tasks = page.getByRole("dialog", { name: "Tasks" });
  const footer = page.getByRole("button", { name: /^Tasks/ });
  const button = (name: string, inside = tasks) =>
    inside.getByRole("button", { name, exact: true });
  const phase = (id: number, name: string) =>
    tasks.locator(`[data-task="${id}"][data-phase="${name}"]`).waitFor();
  const line = (id: number, text: string | RegExp) =>
    tasks.locator(`[data-task="${id}"]`).getByText(text).waitFor();
  const restart = (late?: boolean) =>
    page.evaluate((late) => window.agents.restart(late), late);
  const notice = tasks.locator(".board-missed");
  const says = (words: string | RegExp) => notice.getByText(words).waitFor();
  const midnight = async (inside: Locator) => {
    await button("Run later", inside).click();
    await inside.getByLabel("Start at").fill("00:00");
    await button("Schedule", inside).click();
  };

  const panel = tasks.locator(".side");
  const open = (id: number) =>
    tasks.locator(`[data-task="${id}"] .step-card`).click();
  // One button is filled, so the person sees where to start.
  const filled = async (name: string) =>
    assert.deepEqual(await tasks.locator(".primary").allInnerTexts(), [name]);

  // The night did not begin yet. The footer calls the person.
  await footer.click();
  await midnight(tasks);
  await line(1, /^(Starts|Tomorrow) at /);
  assert.equal(await notice.count(), 0);
  await page.keyboard.press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });
  await restart();
  await footer.getByText("5 need you").waitFor();
  await footer.click();
  await says(/^5 tasks did not run, because Canopy closed\./);
  await says(/They can still start (tomorrow )?at /);
  await line(4, "Canopy closed before this ran");
  assert.equal(await button("Run later", notice).count(), 0);
  await capture("tasks-missed-ahead");
  await button("Put back in the queue").click();
  await notice.waitFor({ state: "detached" });
  for (const id of [1, 2, 3, 4, 5]) await phase(id, "next");
  await line(1, /^(Starts|Tomorrow) at /);

  // The time has passed. Nothing starts until the person says so, now or at
  // another time.
  await restart(true);
  await says(/Their start time has passed\./);
  await page.waitForTimeout(1500);
  for (const id of [1, 2, 3, 4, 5]) await phase(id, "needs");
  await capture("tasks-missed");
  await midnight(notice);
  await line(1, /^(Starts|Tomorrow) at /);
  await restart(true);
  await button("Run now").click();
  await phase(1, "running");
  await phase(5, "running");
  await phase(2, "next");

  // Tasks that wait for one that was cut off need that one first. Its chain
  // goes on with it.
  await restart();
  await says(
    "3 tasks did not run, because Canopy closed. They wait for “Research the schema”, so start with that one.",
  );
  await phase(1, "needs");
  await open(1);
  await filled("Run again");
  await capture("tasks-missed-chain");
  await button("Run again").click();
  await notice.waitFor({ state: "detached" });
  for (const id of [2, 3, 4]) await phase(id, "next");
  await page.evaluate(() => window.agents.finish(1, "done", "Read it"));
  await phase(2, "running");
  await phase(3, "running");

  // Another chain that waited still asks.
  await tasks.getByLabel("Project").selectOption("FormSG");
  await midnight(tasks);
  await line(6, /^(Starts|Tomorrow) at /);
  await tasks.getByLabel("Project").selectOption("Canopy");
  await restart(true);
  await says(/^2 tasks in 2 projects did not run/);
  await open(2);
  await button("Run again").click();
  await says(/^“Draft the form” in FormSG did not run/);
  await phase(4, "next");

  // One of them can go by itself. The rest goes with its start times, so that
  // takes a second press.
  await restart();
  await says(/^2 tasks in 2 projects did not run/);
  await open(4);
  await filled("Run now");
  await capture("tasks-missed-one");
  await button("Don’t run them", notice).click();
  await button("Don’t run 2 tasks", notice).waitFor();
  await page.keyboard.press("Escape");
  await phase(4, "needs");
  await button("Don’t run", panel).click();
  await phase(4, "idle");
  await button("Don’t run", notice).click();
  await notice.waitFor({ state: "detached" });
  await page.keyboard.press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });
  await footer.getByText("3 need you").waitFor();
  console.log("Browser passed the tasks that a restart kept from running");
}
