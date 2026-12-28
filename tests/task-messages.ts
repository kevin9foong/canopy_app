import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// A message about a task is in view where the person is: also on a page that
// is scrolled, and in a narrow window where the panel covers the tasks.
export async function taskMessages(
  page: Page,
  origin: string,
  capture: (name: string) => Promise<unknown>,
) {
  await page.setViewportSize({ width: 1120, height: 480 });
  await page.goto(origin + "/index.html#overnight");
  await page.reload();
  const tasks = page.getByRole("dialog", { name: "Tasks" });
  const panel = (name: string) => tasks.getByRole("complementary", { name });
  const button = (name: string, inside = tasks) =>
    inside.getByRole("button", { name, exact: true });
  const card = (id: number) => tasks.locator(`[data-task="${id}"] .step-card`);
  /** A person can read it: it is in the window, and nothing covers it. */
  const inView = async (text: string) => {
    const alert = tasks.getByRole("alert").filter({ hasText: text });
    await alert.waitFor();
    const covered = await alert.evaluate((node) => {
      const { left, top, bottom } = node.getBoundingClientRect();
      const at = document.elementFromPoint(left + 20, (top + bottom) / 2);
      return bottom > innerHeight || top < 0 || !node.contains(at);
    });
    assert(!covered, "Show the message where the person looks: " + text);
  };
  const noSidewaysScroll = async () =>
    assert.equal(
      await tasks.evaluate((node) => {
        const wide = [node, ...node.querySelectorAll(".board-body, .side")];
        return wide.filter((n) => n.scrollWidth > n.clientWidth).length;
      }),
      0,
      "A long word does not make the page scroll sideways",
    );
  await page.getByRole("button", { name: /^Tasks/ }).click();
  await card(5).waitFor();

  // A task at the end of a long page, in a folder that has gone since.
  const word = "reconcile_the_billing_export_worker_".repeat(4);
  const form = panel("New task");
  for (const name of ["One", "Two", "Three", word]) {
    await button("New task").click();
    await form.getByLabel("Name").fill(name);
    await form.locator('textarea[name="instruction"]').fill("Say hello");
    if (name === word) {
      // A folder that does not exist is refused here, also with the keys.
      const folder = form.getByLabel("Folder", { exact: true });
      await folder.fill("/work/gone");
      await page.keyboard.press("Control+Enter");
      await inView("This folder does not exist.");
      assert.equal(await panel(name).count(), 0);
      assert(await folder.evaluate((node) => node === document.activeElement));
      await folder.fill("/work/later");
    }
    await button("Save task", form).click();
    await panel(name).waitFor();
  }
  await page.evaluate(() => (window.agents.gone = "/work/later"));
  await card(9).scrollIntoViewIfNeeded();
  const run = button("Run", panel(word));
  await run.click();
  await inView("cannot run: The folder /work/later does not exist");
  await capture("task-message-scrolled");

  // The panel takes the whole width here, and the message is over it.
  await page.setViewportSize({ width: 640, height: 480 });
  await run.click();
  await inView("cannot run: The folder /work/later does not exist");
  await capture("task-message-narrow");
  await noSidewaysScroll();
  // Going to another task leaves the message behind.
  await button("Close task").click();
  await card(8).click();
  await tasks.getByRole("alert").waitFor({ state: "detached" });

  // One task stops a run of all. The person can put the message away, or go to
  // the folder with one press.
  await button("Close task").click();
  await button("Run 9 tasks").click();
  await inView("cannot run: The folder /work/later does not exist");
  await button("Dismiss message").click();
  await tasks.getByRole("alert").waitFor({ state: "detached" });
  await button("Run 9 tasks").click();
  await inView("cannot run: The folder /work/later does not exist");
  await button("Edit task").click();
  await inView("This folder does not exist.");
  await capture("task-message-edit");
  // Nobody can save a task without a folder, also not with the keys.
  const edit = panel("Edit task");
  const folder = edit.getByLabel("Folder", { exact: true });
  await folder.fill("");
  await page.keyboard.press("Control+Enter");
  await inView("Choose the folder to work in.");
  await folder.fill("/work/canopy");
  await tasks.getByRole("alert").waitFor({ state: "detached" });
  await button("Save task", edit).click();
  await panel(word).waitFor();
  await button("Close task").click();

  // The same place says why a form that has text stays open.
  await button("New task").click();
  await form.locator('textarea[name="instruction"]').fill("Half a thought");
  const { y } = (await card(1).boundingBox())!;
  await button("New task").click();
  await inView("Save or cancel this task first.");
  // It is beside the buttons that it names, so the tasks do not move, and it
  // goes away as the person types on.
  assert.equal((await card(1).boundingBox())!.y, y);
  await form.locator('textarea[name="instruction"]').pressSequentially(" more");
  await tasks.getByRole("alert").waitFor({ state: "detached" });
  await button("New task").click();
  await inView("Save or cancel this task first.");
  await button("Save task", form).click();
  await tasks.getByRole("alert").waitFor({ state: "detached" });
  await button("Close task").click();

  // A task that starts after the one with the long name says so in the list.
  await button("Add a task after " + word).click();
  await form.locator('textarea[name="instruction"]').fill("Say goodbye");
  await button("Save task", form).click();
  await button("Close task").click();
  await tasks.getByText("After " + word).waitFor();
  await noSidewaysScroll();

  // The tasks do not load while a panel is open. They stay on the page.
  await card(8).click();
  await page.keyboard.press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });
  await page.evaluate(() => (window.agents.locked = true));
  await page.getByRole("button", { name: /^Tasks/ }).click();
  await inView("Could not load the tasks. Another program uses the task data.");
  await page.evaluate(() => (window.agents.locked = false));
  await button("Try again").click();
  await tasks.getByRole("alert").waitFor({ state: "detached" });
  await card(8).waitFor();

  // The page goes on trying when it cannot read what the tasks do.
  await page.evaluate(() => (window.agents.blind = true));
  await inView("Live updates stopped, trying again…");
  await page.evaluate(() => (window.agents.blind = false));
  await tasks.getByRole("alert").waitFor({ state: "detached" });

  // A form says above its buttons why it did not save, and keeps the text. The
  // one for an agent is the longest.
  // A folder that moved is repaired once for every task that has to run there.
  const folders = () =>
    page.evaluate(() =>
      window.agents.tasks().map((id) => window.agents.saved(id).cwd),
    );
  await page.goto(origin + "/index.html#overnight");
  await page.reload();
  await page.getByRole("button", { name: /^Tasks/ }).click();
  await card(5).waitFor();
  await page.setViewportSize({ width: 1120, height: 720 });
  await page.evaluate(() => (window.agents.gone = "/work/canopy"));
  await button("Run 5 tasks").click();
  await button("Edit task").click();
  await folder.fill("/work/site");
  await button("Save task", edit).click();
  await tasks.getByText("4 other tasks still use /work/canopy").waitFor();
  await capture("task-folder-moved");
  await button("Change their folder too").click();
  await tasks
    .getByText("still use /work/canopy")
    .waitFor({ state: "detached" });
  // The task of another project keeps its folder.
  assert.deepEqual(await folders(), [
    ...Array(5).fill("/work/site"),
    "/work/canopy",
  ]);
  await button("Run 5 tasks").click();
  await tasks.locator('[data-task="1"][data-phase="running"]').waitFor();
  // A folder that is still there is a choice for one task.
  await page.evaluate(() => (window.agents.gone = undefined));
  await card(4).click();
  await button("Edit").click();
  await folder.fill("/work/canopy");
  await button("Save task", edit).click();
  await panel("Review both").waitFor();
  await page.waitForTimeout(200);
  assert.equal(await tasks.getByText("still use").count(), 0);

  await page.goto(origin + "/index.html?platform=mac#overnight");
  await page.reload();
  await page.getByRole("button", { name: /^Tasks/ }).click();
  await card(5).waitFor();
  for (const size of [
    { width: 640, height: 480 },
    { width: 1120, height: 720 },
  ]) {
    await page.setViewportSize(size);
    await button("New task").click();
    await button("Save task", form).click();
    await inView("Say what the agent should do.");
    await page.evaluate(() => (window.agents.locked = true));
    await form
      .locator('textarea[name="instruction"]')
      .pressSequentially("Not lost");
    await tasks.getByRole("alert").waitFor({ state: "detached" });
    await button("Save task", form).click();
    await inView(
      "Could not save the task. Another program uses the task data.",
    );
    await capture("task-not-saved-" + size.width);
    await page.evaluate(() => (window.agents.locked = false));
    assert.equal(
      await form.locator('textarea[name="instruction"]').inputValue(),
      "Not lost",
    );
    await button("Save task", form).click();
    await button("Remove").click();
    await form.waitFor({ state: "detached" });
  }
  await page.getByRole("button", { name: "Terminal", exact: true }).click();
  await tasks.waitFor({ state: "hidden" });
  console.log("Browser passed messages of the tasks page in view");
}
