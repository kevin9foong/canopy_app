import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// A person changes the order of a chain that they planned. The two tasks that
// change places keep the shape of the chain.
export async function taskMove(
  page: Page,
  origin: string,
  capture: (name: string) => Promise<unknown>,
) {
  await page.setViewportSize({ width: 1120, height: 720 });
  await page.goto(origin + "/index.html?platform=mac#overnight");
  await page.reload();
  const tasks = page.getByRole("dialog", { name: "Tasks" });
  const panel = (name: string) => tasks.getByRole("complementary", { name });
  const button = (name: string | RegExp, inside = tasks) =>
    inside.getByRole("button", { name, exact: true });
  const card = (id: number) => tasks.locator(`[data-task="${id}"] .step-card`);
  /** What each task starts after, by the first word of its name. */
  const saved = () =>
    page.evaluate(() => {
      const { agents } = window;
      const word = (id: number) => agents.saved(id).title.split(" ").at(-1);
      return agents
        .tasks()
        .filter((id) => id !== 6)
        .map((id) =>
          [word(id), ...agents.saved(id).dependencies.map(word).sort()].join(
            " < ",
          ),
        )
        .join(", ");
    });
  const becomes = async (order: string) => {
    for (let n = 0; n < 40 && (await saved()) !== order; n++)
      await page.waitForTimeout(50);
    assert.equal(await saved(), order);
  };
  const focused = () =>
    page.evaluate(() => {
      const { ariaLabel, textContent } = document.activeElement as HTMLElement;
      return ariaLabel ?? textContent.trim();
    });

  await page.getByRole("button", { name: /^Tasks/ }).click();
  await card(5).waitFor();
  // A chain of four: the linter, two, three, four.
  const editor = panel("New task");
  for (const [after, name] of [
    ["Run the linter", "Task two"],
    ["Task two", "Task three"],
    ["Task three", "Task four"],
  ]) {
    await button("Add a task after " + after).click();
    await editor.locator('textarea[name="instruction"]').fill(name);
    await page.keyboard.press("Meta+Enter");
    await panel(name).waitFor();
  }
  const diamond =
    "schema, client < schema, page < schema, both < client < page";
  const planned = `${diamond}, linter, two < linter, three < two, four < three`;
  await becomes(planned);

  // With the keyboard, the third task goes first, and the keyboard stays.
  await card(8).focus();
  await page.keyboard.press("Enter");
  await button("Move earlier", panel("Task three")).focus();
  await page.keyboard.press("Enter");
  await becomes(`${diamond}, linter, two < three, three < linter, four < two`);
  assert.equal(await focused(), "Move earlier");
  await capture("tasks-moved");
  await page.keyboard.press("Enter");
  await becomes(`${diamond}, linter < three, two < linter, three, four < two`);
  // Nothing is before it now. One press too many does not move it back.
  await button("Move earlier").waitFor({ state: "detached" });
  await button("Move later").waitFor();
  assert.equal(await focused(), "Task three");
  await page.keyboard.press("Enter");
  const left = async (id: number) => (await card(id).boundingBox())!.x;
  assert((await left(8)) < (await left(5)));
  assert((await left(5)) < (await left(7)));
  assert((await left(7)) < (await left(9)));

  // Each undo takes one move back.
  await tasks.getByText("Moved “Task three” earlier").waitFor();
  await page.keyboard.press("Meta+z");
  await becomes(`${diamond}, linter, two < three, three < linter, four < two`);
  await button("Undo").click();
  await becomes(planned);
  await button("Undo").waitFor({ state: "detached" });
  assert.equal(await focused(), "Task three");

  // The last task has no later place.
  await card(9).click();
  await button("Move earlier", panel("Task four")).waitFor();
  assert.equal(await button("Move later").count(), 0);
  // The same button stays under the pointer, so a second press can start or
  // remove nothing.
  const box = await button("Move earlier").boundingBox();
  await button("Move earlier").click();
  await button("Move later").waitFor();
  assert.deepEqual(await button("Move earlier").boundingBox(), box);
  await button("Undo").click();
  await becomes(planned);

  // Where a chain spreads out, the task takes the place of the one before it.
  // Where it joins, two are before the last one, so it has no earlier place.
  await card(2).click();
  await button("Move earlier", panel("Build the client")).click();
  const line = "linter, two < linter, three < two, four < three";
  await becomes(
    `schema < client, client, page < client, both < page < schema, ${line}`,
  );
  await capture("tasks-moved-fork");
  // The panel takes a small window, and Undo is in view there too.
  await page.setViewportSize({ width: 640, height: 480 });
  await button("Undo").click({ trial: true });
  await capture("tasks-moved-640");
  await page.setViewportSize({ width: 1120, height: 720 });
  await button("Undo").click();
  await becomes(planned);
  await card(4).click();
  await panel("Review both").waitFor();
  assert.equal(await button("Move earlier").count(), 0);

  // Another window saved one of them, so nothing changes and the page says so.
  await card(8).click();
  await button("Move earlier", panel("Task three")).waitFor();
  await page.evaluate(() => window.agents.touch(7));
  await button("Move earlier").click();
  await tasks
    .getByText("changed in another window. Look at them and try again")
    .waitFor();
  await becomes(planned);
  await button("Move earlier").click();
  await becomes(`${diamond}, linter, two < three, three < linter, four < two`);
  await button("Undo").click();
  await becomes(planned);

  // A move and a removal go back in order. A task that comes back is a new one,
  // and the move before it knows that.
  await card(8).click();
  await button("Move earlier", panel("Task three")).click();
  await becomes(`${diamond}, linter, two < three, three < linter, four < two`);
  await button("Remove", panel("Task three")).click();
  await tasks.getByText("Removed “Task three”").waitFor();
  await button("Undo").click();
  await tasks.getByText("Moved “Task three” earlier").waitFor();
  await button("Undo").click();
  await becomes(planned);

  const three = tasks.getByRole("button", { name: /^Task three, / });
  await three.click();

  // Tasks that wait for a start time can move too, and keep that time.
  await button("Run later").click();
  await button("Schedule").click();
  await tasks.locator('[data-task="5"][data-phase="next"]').waitFor();
  await button("Move earlier", panel("Task three")).click();
  await becomes(`${diamond}, linter, two < three, three < linter, four < two`);
  assert.equal(
    await tasks.locator('[data-task][data-phase="next"]').count(),
    8,
  );

  // Once a task runs, nothing goes before it or takes its place.
  await button("Don’t run any").click();
  await button("Don’t run 8 tasks").click();
  await button(/^Run \d tasks$/).click();
  await tasks.locator('[data-task="5"][data-phase="running"]').waitFor();
  await button("Undo").waitFor({ state: "detached" });
  await card(9).click();
  await three.click();
  await button("Move later", panel("Task three")).waitFor();
  assert.equal(await button("Move earlier").count(), 0);
  await card(5).click();
  await panel("Run the linter").waitFor();
  assert.equal(await button(/^Move/).count(), 0);

  // A long result makes the panel scroll. The state of the task keeps its
  // height there, so the buttons do not cover it.
  const lines = Array.from({ length: 40 }, (_, n) => `Problem ${n + 1}.`);
  await page.evaluate(
    (text: string) => window.agents.finish(5, "failed", text),
    lines.join("\n"),
  );
  await panel("Run the linter").getByText("Problem 40.").waitFor();
  const space = await panel("Run the linter").evaluate((panel) => {
    const edge = (part: string) =>
      panel.querySelector(`.panel-${part}`)!.getBoundingClientRect();
    return edge("actions").top - edge("state").bottom;
  });
  assert(space >= 16, `${space} px between the state and the buttons`);
  console.log("Browser passed the order of a chain: move, undo, refuse");
}
