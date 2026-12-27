import assert from "node:assert/strict";

// A message about a task is in view where the person is: also on a page that
// is scrolled, and in a narrow window where the panel covers the tasks.
export async function taskMessages(page, origin, capture) {
  await page.setViewportSize({ width: 1120, height: 480 });
  await page.goto(origin + "/index.html#overnight");
  await page.reload();
  const tasks = page.getByRole("dialog", { name: "Tasks" });
  const panel = (name) => tasks.getByRole("complementary", { name });
  const button = (name, inside = tasks) =>
    inside.getByRole("button", { name, exact: true });
  const card = (id) => tasks.locator(`[data-task="${id}"] .step-card`);
  /** A person can read it: it is in the window, and nothing covers it. */
  const inView = async (text) => {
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
    await form.locator("textarea").fill("Say hello");
    if (name === word) await form.getByLabel("Folder").fill("/work/gone");
    await button("Save task", form).click();
    await panel(name).waitFor();
  }
  await card(9).scrollIntoViewIfNeeded();
  const run = button("Run", panel(word));
  await run.click();
  await inView("cannot run: Choose a folder that exists");
  await capture("task-message-scrolled");

  // The panel takes the whole width here, and the message is over it.
  await page.setViewportSize({ width: 640, height: 480 });
  await run.click();
  await inView("cannot run: Choose a folder that exists");
  await capture("task-message-narrow");
  await noSidewaysScroll();
  // Going to another task leaves the message behind.
  await button("Close task").click();
  await card(8).click();
  await tasks.getByRole("alert").waitFor({ state: "detached" });

  // The same place says why a form that has text stays open.
  await button("New task").click();
  await form.locator("textarea").fill("Half a thought");
  await button("New task").click();
  await inView("Save or cancel this task first.");
  await button("Save task", form).click();
  await tasks.getByRole("alert").waitFor({ state: "detached" });
  await button("Close task").click();

  // A task that starts after the one with the long name says so in the list.
  await button("Add a task after " + word).click();
  await form.locator("textarea").fill("Say goodbye");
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
  await inView("Could not load the tasks.");
  await page.evaluate(() => (window.agents.locked = false));
  await button("Try again").click();
  await tasks.getByRole("alert").waitFor({ state: "detached" });
  await card(8).waitFor();
  await page.keyboard.press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });
  console.log("Browser passed messages of the tasks page in view");
}
