import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// A person removes tasks that they planned, and brings them back. What nobody
// ran goes with one press, also a whole chain.
export async function taskUndo(
  page: Page,
  origin: string,
  capture: (name: string) => Promise<unknown>,
) {
  await page.setViewportSize({ width: 1120, height: 720 });
  await page.goto(origin + "/index.html?platform=mac#overnight");
  await page.reload();
  const tasks = page.getByRole("dialog", { name: "Tasks" });
  const panel = (name: string) => tasks.getByRole("complementary", { name });
  const button = (name: string, inside = tasks) =>
    inside.getByRole("button", { name, exact: true });
  const card = (name: string) => button(name + ", not started");
  /** What each task is called and waits for, in order. */
  const saved = () =>
    page.evaluate(() => {
      const { agents } = window;
      const name = (id: number) => agents.saved(id).title;
      return agents
        .tasks()
        .map((id) =>
          [name(id), ...agents.saved(id).dependencies.map(name)].join(" < "),
        );
    });
  const chain = [
    "Research the schema",
    "Build the client < Research the schema",
    "Build the page < Research the schema",
    "Review both < Build the client < Build the page",
  ];
  const others = ["Run the linter", "Draft the form"];
  await page.getByRole("button", { name: /^Tasks/ }).click();
  await card("Research the schema").waitFor();
  const before = await saved();
  assert.deepEqual(before, [...chain, ...others]);

  // One task goes with one press. The next one waits for those before it.
  await card("Build the client").click();
  await button("Remove", panel("Build the client")).click();
  await card("Build the client").waitFor({ state: "detached" });
  const told = tasks.getByText("Removed “Build the client”");
  await told.waitFor();
  // The page is after the research already, so no second line goes there.
  assert.deepEqual((await saved())[2], "Review both < Build the page");
  await capture("task-undo");
  await button("Undo").click();
  await card("Build the client").and(page.locator(":focus")).waitFor();
  await told.waitFor({ state: "detached" });
  assert.deepEqual(await saved(), before);

  // So does a chain. The key brings it back in its place.
  await card("Build the page").click();
  await button("Remove chain (4)").click();
  await tasks.getByText("Removed 4 tasks").waitFor();
  assert.deepEqual(await saved(), others);
  await capture("task-undo-chain");
  await page.keyboard.press("Meta+z");
  await card("Research the schema").and(page.locator(":focus")).waitFor();
  assert.deepEqual(await saved(), before);

  // Several come back in order, also when the presses are fast, and when the
  // first task that went waits for one that went after it.
  await card("Review both").click();
  await button("Remove", panel("Review both")).click();
  await tasks.getByText("Removed “Review both”").waitFor();
  await card("Research the schema").click();
  await button("Remove", panel("Research the schema")).click();
  await tasks.getByText("Removed “Research the schema”").waitFor();
  await card("Build the page").click();
  await button("Remove", panel("Build the page")).click();
  await tasks.getByText("Removed “Build the page”").waitFor();
  assert.deepEqual(await saved(), ["Build the client", ...others]);
  for (let press = 0; press < 3; press++) await page.keyboard.press("Meta+z");
  await card("Review both").waitFor();
  assert.deepEqual(await saved(), before);
  await button("Undo").waitFor({ state: "detached" });

  // The offer stays while the person plans on, and while the page is closed.
  await card("Build the page").click();
  await button("Remove chain (4)").click();
  await tasks.getByText("Removed 4 tasks").waitFor();
  await button("New task").click();
  await panel("New task")
    .locator('textarea[name="instruction"]')
    .fill("Write the notes");
  await page.keyboard.press("Meta+Enter");
  await card("Write the notes").waitFor();
  await button("Terminal").click();
  await tasks.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: /^Tasks/ }).click();
  // Nothing comes back while another program holds the tasks, and the message
  // says so. The next try brings back all of them.
  const says = (what: string | RegExp) =>
    tasks.getByRole("alert").getByText(what).waitFor();
  const lock = (on: boolean) =>
    page.evaluate((on) => (window.agents.locked = on), on);
  await tasks.getByText("Removed 4 tasks").waitFor();
  await lock(true);
  await button("Undo").click();
  await says(/^Could not bring the tasks back\./);
  await lock(false);
  await button("Undo").click();
  await card("Research the schema").and(page.locator(":focus")).waitFor();
  assert.deepEqual(await saved(), [...before, "Write the notes"]);

  // A removal that fails says that, and offers nothing. The new task is still
  // in the panel.
  await lock(true);
  await button("Remove", panel("Write the notes")).click();
  await says(/^Could not remove the task\./);
  await lock(false);
  assert.equal(await button("Undo").count(), 0);
  await button("Remove", panel("Write the notes")).click();
  await button("Undo").waitFor();

  // A run ends the offer.
  await card("Run the linter").click();
  assert.equal(await tasks.getByText(/^Remove chain/).count(), 0);
  await button("Remove", panel("Run the linter")).click();
  await tasks.getByText("Removed “Run the linter”").waitFor();
  await button("Run 4 tasks").click();
  await button("Undo").waitFor({ state: "detached" });

  // A task in a run, or with a result, still takes two presses.
  await button("Review both, up next").click();
  assert.equal(await tasks.getByText(/^Remove chain/).count(), 0);
  await button("Remove", panel("Review both")).click();
  await button("Remove for good", panel("Review both")).click();
  await button("Review both, up next").waitFor({ state: "detached" });
  assert.equal(await button("Undo").count(), 0);
  console.log("Browser passed Undo after a task or a chain is removed");
}
