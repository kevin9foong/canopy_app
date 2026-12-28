import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// A person who chose a start time can choose another one, start at once, or
// call the run off, all in the box of that time.
export async function taskStartTime(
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
  const task = (id: number) => tasks.locator(`[data-task="${id}"]`);
  const phase = (id: number, name: string) =>
    tasks.locator(`[data-task="${id}"][data-phase="${name}"]`).waitFor();
  const start = tasks.getByRole("button", { name: /^Starts (tomorrow )?at / });
  const field = tasks.getByLabel("Start at");
  await page.getByRole("button", { name: /^Tasks/ }).click();
  await task(5).waitFor();
  assert.equal(await start.count(), 0);
  await button("Run later").click();
  await field.fill("00:00");
  await button("Schedule").click();

  // The button says the time, and opens the box with that time in it.
  await start.filter({ hasText: "12:00" }).click();
  assert.equal(await field.inputValue(), "00:00");
  // Without a time, the box names no day.
  const day = tasks.locator(".run-later").getByText(/^(Today|Tomorrow)$/);
  assert.equal(await day.count(), 1);
  // The page names the day too, when that is not today.
  const when = (await day.textContent()) === "Tomorrow" ? "tomorrow at" : "at";
  await tasks.getByText(`Starts ${when} 12:00`).first().waitFor();
  const line = when === "at" ? "Starts at" : "Tomorrow at";
  await task(5).getByText(`${line} 12:00`).waitFor();
  await field.fill("");
  assert.equal(await day.count(), 0);
  await field.fill("01:00");
  await capture("task-start-time");
  await button("Change").click();
  await start.filter({ hasText: "1:00" }).waitFor();
  for (const id of [1, 5])
    await task(id)
      .getByText(/^(Starts|Tomorrow) at 1:00/)
      .waitFor();

  // The box stays in a small window too.
  for (const width of [450, 640, 1120]) {
    await page.setViewportSize({ width, height: 720 });
    await start.click();
    const box = await tasks.locator(".run-later form").boundingBox();
    assert(box!.x >= 0 && box!.x + box!.width <= width, `In view at ${width}`);
    assert.equal(await field.inputValue(), "01:00");
    await field.fill("02:00");
    await start.click();
  }

  // The header has two rows in a small window while several chains wait for the
  // time, because the choice of turns stays there. The way back keeps its name.
  await page.setViewportSize({ width: 640, height: 480 });
  const tops = [];
  for (const name of ["Terminal", "Don’t run any", "New task"])
    tops.push((await button(name).boundingBox())!.y);
  assert.equal(new Set(tops).size, 2, "Two rows: " + tops);
  await capture("task-start-time-640");
  await page.setViewportSize({ width: 1120, height: 720 });

  // A task that does not wait for the time stays as it is.
  await task(5).locator(".step-card").click();
  await button("Don’t run").click();
  await phase(5, "idle");
  await start.click();
  await button("Run now").click();
  await phase(1, "running");
  await phase(2, "next");
  await phase(5, "idle");
  await start.waitFor({ state: "detached" });

  // The box calls the run off too, and not what runs already.
  await button("Run later").click();
  await field.fill("00:00");
  await button("Schedule").click();
  await phase(5, "next");
  await start.click();
  await tasks
    .locator(".run-later")
    .getByRole("button", { name: "Don’t run" })
    .click();
  await phase(5, "idle");
  await start.waitFor({ state: "detached" });
  await phase(1, "running");
  await phase(2, "next");
  await button("Stop all").click();
  const sure = tasks.getByRole("button", { name: /^Stop \d/ });
  if (await sure.count()) await sure.click();
  await phase(1, "idle");

  // A task that is added to a planned run gets its time, unless the person
  // chooses another one. The header then says which one is next.
  const [soon, late, other] = await page.evaluate(() =>
    [2, 3, 4].map((hours) =>
      new Date(Date.now() + hours * 3_600_000).toTimeString().slice(0, 5),
    ),
  );
  const next = tasks.getByRole("button", {
    name: /^Next starts (tomorrow )?at /,
  });
  const schedule = async (time: string) => {
    await button("Run later").click();
    if (time) await field.fill(time);
    await button("Schedule").click();
  };
  await schedule(soon);
  await phase(5, "next");
  const linter = tasks.getByRole("complementary", { name: "Run the linter" });
  await linter.getByRole("button", { name: "Don’t run" }).click();
  await phase(5, "idle");
  await button("Run later").click();
  assert.equal(await field.inputValue(), soon);
  await field.fill(late);
  await button("Schedule").click();
  await next.waitFor();
  // Each chain can get another time from its first task.
  await linter.getByRole("button", { name: "Change time" }).click();
  assert.equal(await field.inputValue(), late);
  const [box, side] = await Promise.all([
    linter.locator(".run-later form").boundingBox(),
    linter.boundingBox(),
  ]);
  assert(box!.x >= side!.x && box!.x + box!.width <= side!.x + side!.width);
  assert(box!.y >= side!.y && box!.y + box!.height <= side!.y + side!.height);
  await capture("task-start-time-chain");
  await field.fill(other);
  await button("Change").click();
  await start.or(next).waitFor();
  await linter.getByRole("button", { name: "Change time" }).click();
  assert.equal(await field.inputValue(), other);
  await field.fill(soon);
  await button("Change").click();
  await start.waitFor();

  // A whole chain leaves the run with one press on its first task. None of its
  // tasks then needs the person, and the other chain stays in the run.
  await task(2).locator(".step-card").click();
  await button("Don’t run 2 tasks").waitFor();
  assert.equal(await button("Change time").count(), 0);
  await task(1).locator(".step-card").click();
  await button("Don’t run 4 tasks").click();
  for (const id of [1, 2, 3, 4]) await phase(id, "idle");
  await phase(5, "next");
  await capture("task-start-time-left");
  await page.keyboard.press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });
  console.log("Browser passed another start time, and a start at once");
}
