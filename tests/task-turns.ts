import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// A person forgot to let the chains take turns, and sees four agents at work.
// They put what still waits in line, and change its order, while those go on.
export async function taskTurns(
  page: Page,
  origin: string,
  capture: (name: string) => Promise<unknown>,
) {
  await page.setViewportSize({ width: 1120, height: 720 });
  await page.goto(origin + "/index.html?platform=mac#overnight");
  await page.evaluate(() => localStorage.removeItem("canopy.tasks.turns"));
  await page.reload();
  const tasks = page.getByRole("dialog", { name: "Tasks" });
  const button = (name: string) =>
    tasks.getByRole("button", { name, exact: true });
  const editor = tasks.getByRole("complementary", { name: "New task" });
  const step = (id: number) => tasks.locator(`[data-task="${id}"]`);
  const says = (id: number, line: string) =>
    step(id).getByText(line, { exact: true }).waitFor();
  const phase = (id: number, name: string) =>
    tasks.locator(`[data-task="${id}"][data-phase="${name}"]`).waitFor();
  const finish = (id: number) =>
    page.evaluate((id) => window.agents.finish(id, "done", "Ready."), id);
  /** The chains by number, each by its first task. A choice has its turns. */
  const numbers = async () => {
    const chains = await tasks.locator(".chain").evaluateAll((nodes) =>
      // The open terminal has a card too, and takes no turn.
      nodes
        .filter((node) => node.querySelector("[data-task]"))
        .map((node) => {
          const field = node.querySelector(".chain-turn select");
          const turn = field
            ? `${(field as HTMLInputElement).value} of ${[...(field as HTMLSelectElement).options].map((o) => o.value)}`
            : (node.querySelector(".chain-turn")?.textContent ?? "none");
          return [
            turn,
            (node.querySelector("[data-task]") as HTMLElement)!.dataset.task,
          ];
        }),
    );
    return chains
      .sort(([a], [b]) => parseInt(a!) - parseInt(b!))
      .map(([turn, id]) => `${id}: ${turn}`);
  };
  /** How often each task ran. */
  const runs = () =>
    page.evaluate(() =>
      window.agents.tasks().map((id) => window.agents.runs(id).join()),
    );
  /** What a card says about another chain is there in full. */
  const cut = () =>
    tasks.locator(".step-line").evaluateAll((nodes) =>
      nodes
        .filter((node) => node.scrollWidth > node.clientWidth)
        .map((node) => node.textContent)
        .filter((line: string) => !line.startsWith("After “")),
    );

  await page.getByRole("button", { name: /^Tasks/ }).click();
  await step(5).waitFor();
  const goal = "Research how other terminals show the state of their agents";
  for (const [after, name] of [
    [5, "Fix the format"],
    [undefined, goal + ", part 1"],
    [8, "Write part 1"],
    [undefined, goal + ", part 2"],
    [10, "Write part 2"],
    [undefined, goal + ", part 3"],
    [12, "Write part 3"],
  ] as const) {
    if (after) await step(after).locator(".step-add").click();
    else await button("New task").click();
    await editor.locator('textarea[name="instruction"]').fill(name!);
    await editor.getByLabel("Name").fill(name!);
    await page.keyboard.press("Meta+Enter");
    await editor.waitFor({ state: "detached" });
  }
  await button("Close task").click();

  // Four run, and the fifth chain waits for one of them.
  const turns = tasks.getByLabel("One chain at a time");
  await button("Run 12 tasks").click();
  for (const id of [1, 5, 8, 10]) await phase(id, "running");
  await says(12, "Waits until one of 4 ends");
  const started = await runs();
  assert.equal(await turns.isChecked(), false);
  await capture("tasks-turns-forgot");
  // With the choice, the header of a small window has two rows. The last button
  // stays at the right.
  await page.setViewportSize({ width: 640, height: 480 });
  const last = await button("New task").boundingBox();
  assert.equal(last!.x + last!.width, 640 - 16);
  await capture("tasks-turns-forgot-640");
  await page.setViewportSize({ width: 1120, height: 720 });

  // The tasks that run go on, and the others wait for their turn.
  await turns.check();
  await says(12, "After chain 4");
  assert.deepEqual(await numbers(), ["1: 1", "5: 2", "8: 3", "10: 4", "12: 5"]);
  assert.deepEqual(await runs(), started, "No task stopped or started");
  assert.deepEqual(await cut(), []);
  await finish(5);
  await says(7, "After chain 1");
  await finish(8);
  await says(9, "After chain 2");
  assert.deepEqual(await numbers(), [
    "1: 1",
    "5: 2 of 2,3,5",
    "8: 3 of 2,3,5",
    "10: 4",
    "12: 5 of 2,3,5",
  ]);
  await tasks.getByLabel(`Turn of “${goal}, part 3”`).selectOption("2");
  await says(12, "After chain 1");
  await says(7, "After chain 2");
  assert.deepEqual(await numbers(), [
    "1: 1",
    "12: 2 of 2,3,5",
    "5: 3 of 2,3,5",
    "10: 4",
    "8: 5 of 2,3,5",
  ]);
  await capture("tasks-turns-midway");
  await page.setViewportSize({ width: 640, height: 480 });
  assert.deepEqual(await cut(), []);
  await capture("tasks-turns-midway-640");
  await page.setViewportSize({ width: 1120, height: 720 });

  // From here on, a chain goes to its end before the next one goes on.
  await finish(10);
  await finish(1);
  for (const id of [2, 3]) await phase(id, "running");
  for (const id of [2, 3, 4, 12, 13]) {
    await phase(id, "running");
    await phase(7, "next");
    await finish(id);
  }
  await phase(7, "running");
  await phase(9, "next");
  // Without turns, the rest starts at once. Then nothing is left to choose.
  await turns.click();
  await turns.waitFor({ state: "detached" });
  for (const id of [9, 11]) await phase(id, "running");
  for (const id of [7, 9, 11]) await finish(id);
  await button("Stop all").waitFor({ state: "detached" });
  const once = (await runs()).filter((run) => run !== "done");
  assert.deepEqual(once, [""], "Each task ran once, and not the other project");
  await page.setViewportSize({ width: 1120, height: 720 });
  await page.keyboard.press("Escape");
  await tasks.waitFor({ state: "hidden" });
}
