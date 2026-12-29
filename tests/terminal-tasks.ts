import { deskDriver } from "./desk-driver.ts";
import type { Locator, Page } from "playwright-core";
import assert from "node:assert/strict";

// Terminals and tasks are the same kind of step. A person sees both in both
// places, adds a task after either, and is one press away from the terminal.
export async function terminalTasks(
  page: Page,
  origin: string,
  capture: (name: string) => Promise<unknown>,
) {
  const press = (keys: string) => page.keyboard.press(keys);
  const desk = deskDriver(page);
  const finish = (...end: Parameters<Window["agents"]["finish"]>) =>
    page.evaluate((end) => window.agents.finish(...end), end);
  const nav = page.getByRole("navigation", { name: "Terminals" });
  const tasks = page.getByRole("dialog", { name: "Tasks" });
  const card = (name: string) =>
    tasks.getByRole("button", { name, exact: true });
  const terminals = tasks.locator('[data-step^="-"]');
  const tab = (id: number) => nav.locator(`[data-tab="${id}"]`);
  const row = (name: string) => nav.getByRole("button", { name, exact: true });
  const rows = nav.locator("[data-task-row]");
  const panel = (name: string) => tasks.getByRole("complementary", { name });
  const button = (name: string, inside: Locator) =>
    inside.getByRole("button", { name, exact: true });
  const footer = page.getByRole("button", { name: /^Tasks/ });
  const back = () => button("Terminal", tasks).click();
  const focused = (id: number) =>
    page
      .locator(`[data-pane="${id}"][data-focused=true] textarea:focus`)
      .waitFor({ state: "attached" });
  // Both palettes of the list that is in view.
  const captureBoth = async (name: string) => {
    await capture(name + "-dark");
    await page.evaluate(
      () => (document.documentElement.dataset.palette = "light"),
    );
    // The cards fade to their new colours.
    await page.waitForTimeout(300);
    await capture(name + "-light");
    await page.evaluate(() => delete document.documentElement.dataset.palette);
  };

  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 1240, height: 760 });
  await page.goto(origin + "/index.html?platform=mac&projects#shared");
  await page.reload();
  await page.evaluate(() => {
    localStorage.removeItem("canopy.navigation.v1");
    localStorage.removeItem("canopy.tasks.seen");
  });
  await page.reload();
  await focused(1);
  await desk("addProject", "Canopy", ["/work/canopy"]);
  await desk("addProject", "Atlas", ["/code/atlas-web"]);
  await press("Meta+b");
  await nav.getByRole("button", { name: "New tab in canopy" }).click();
  await focused(2);
  await nav.getByRole("button", { name: "New tab in canopy" }).click();
  await focused(3);
  await nav.getByRole("button", { name: "New tab in atlas-web" }).click();
  await focused(4);
  await desk("title", 2, "server logs");
  await desk("title", 3, "Fix the login page");
  await desk("title", 4, "atlas shell");
  await tab(2).click();
  await focused(2);
  await nav.getByText("server logs").waitFor();

  // The page has the terminals of its project, and of no other. A project
  // with no task says so too.
  await footer.click();
  await card("server logs, ready").waitFor();
  await card("Fix the login page, ready").waitFor();
  assert.equal(await terminals.count(), 2);
  await tasks.getByLabel("Project").selectOption("Atlas");
  await card("atlas shell, ready").waitFor();
  assert.equal(await terminals.count(), 1);
  await tasks.getByText("No tasks in Atlas yet").waitFor();
  await tasks.getByLabel("Project").selectOption("Canopy");

  await desk(
    "output",
    2,
    "\r\n\x1b]133;A\x07% npm test\r\n\x1b]133;C\x0712 passed\r\n\x1b]133;A\x07% ",
  );
  await card("server logs, ready").click();
  const logs = panel("server logs");
  await logs.getByText("% npm test").waitFor();
  await logs.getByText("12 passed").waitFor();
  await capture("detail-shell");

  // A terminal has the states and the panel of a task, and a press on its
  // button lands in it. The terminal in view gets the keyboard too.
  await desk("output", 3, "\r\n❯ Keep the session cookie after login.\r\n");
  await desk("work", 3, {
    working: true,
    agent: "claude",
    doing: "Editing login.tsx",
  });
  await card("Fix the login page, running").click();
  const login = panel("Fix the login page");
  await login.getByText("Editing login.tsx").waitFor();
  await login.getByText("The agent ends its turn").waitFor();
  assert.equal(await button("Edit", login).count(), 0);
  await login
    .locator("pre")
    .filter({ hasText: "Keep the session cookie after login." })
    .waitFor();
  await capture("detail-running");
  await button("Remove", login).click();
  const question = page.getByRole("dialog", {
    name: "Close “Fix the login page”?",
  });
  await question.waitFor();
  await capture("detail-close-tab");
  await button("Cancel", question).click();
  await login.waitFor();
  assert.equal(await terminals.count(), 2);
  await desk(
    "output",
    3,
    "⏺ Fixed the session cookie. All 12 login tests pass.\r\n\r\n❯ ",
  );
  await desk("done", 3);
  await login.locator(".panel-state[data-phase=done]").waitFor();
  await login
    .getByText("Fixed the session cookie. All 12 login tests pass.")
    .waitFor();
  await capture("detail-done");
  await desk("work", 3, { working: true });
  await desk("bell", 3, "asks");
  await login.getByText("Waits for your answer").waitFor();
  await button("Show terminal", login).click();
  await tasks.waitFor({ state: "hidden" });
  await focused(3);
  await footer.click();
  await button("Show terminal", login).click();
  await tasks.waitFor({ state: "hidden" });
  await focused(3);
  await page.keyboard.type("here");
  await page.waitForFunction(() => window.canopyDesk.typed(3) === "here");

  // A task can wait for the work in a terminal. The terminal is then a task
  // of the chain, and what is not started yet stays as it is.
  await tab(2).click();
  await footer.click();
  await card("Fix the login page, running").waitFor();
  await card("Add a task after Fix the login page").click();
  const editor = panel("New task");
  await editor
    .getByLabel("What should the agent do?")
    .fill("Write tests for the login page");
  await button("Add to run", editor).click();
  const next = panel("Write tests for the login page");
  await next.getByText("After “Fix the login page”").waitFor();
  await card("Fix the login page, running").waitFor();
  assert.equal(await terminals.count(), 1);
  assert.equal(await tasks.locator('[data-task="7"]').count(), 1);
  await tasks.getByRole("button", { name: "Run 5 tasks" }).click();
  await tasks.locator('[data-task="1"][data-phase="running"]').waitFor();
  await captureBoth("shared-page");

  // It ends its turn, so the next task starts, in a terminal of its own.
  await desk("done", 3);
  await finish(7, "done", "The login page keeps the session.");
  await tasks.locator('[data-task="8"][data-phase="running"]').waitFor();
  await button("Show terminal", next).waitFor();
  await captureBoth("shared-panel");
  await back();

  // The sidebar has the same signs. A task with a terminal is that tab, and
  // only the command that has none has a row of its own.
  await tab(3).locator(".tab-done").waitFor();
  await nav
    .getByRole("button", {
      name: "Write tests for the login page",
      exact: true,
    })
    .locator(".tab-working")
    .waitFor();
  await row("Run the linter, running").waitFor();
  assert.equal(await rows.count(), 1);
  await captureBoth("shared-sidebar");
  // The arrow keys of the sidebar reach the row.
  await nav.locator("[data-tab]").last().focus();
  await row("Run the linter, running").focus();
  await press("ArrowUp");
  assert.notEqual(
    await page.evaluate(
      () => (document.activeElement as HTMLElement)!.dataset.tab,
    ),
    undefined,
  );

  // A row opens the page at its task, also when the page was open before and
  // shows another project.
  await row("Run the linter, running").click();
  await panel("Run the linter").waitFor();
  await tasks.getByLabel("Project").selectOption("Atlas");
  await back();
  await row("Run the linter, running").click();
  await panel("Run the linter").waitFor();
  assert.equal(await tasks.getByLabel("Project").inputValue(), "Canopy");

  // A half-written task stays.
  await button("New task", tasks).click();
  await editor.getByLabel("What should the agent do?").fill("Keep these words");
  await back();
  await row("Run the linter, running").click();
  await tasks.getByText("Save or cancel this task first.").waitFor();
  await editor.waitFor();
  await button("Cancel", editor).click();
  await button("Discard", editor).click();

  // An agent that ended goes on in its terminal, or in a new one.
  await finish(1, "done", "Two tables");
  await card("Research the schema, done, new").click();
  const research = panel("Research the schema");
  await button("Show terminal", research).click();
  await tasks.waitFor({ state: "hidden" });
  const open = await page.evaluate(() => window.canopyDesk.state().active);
  await focused(open);
  await desk("idle", open);
  await tab(open).click({ button: "middle" });
  await tab(open).waitFor({ state: "detached" });
  await footer.click();
  // The page opened at the other new result.
  await card("Research the schema, done").click();
  await button("Continue in terminal", research).click();
  await tasks.waitFor({ state: "hidden" });
  assert.notEqual(
    await page.evaluate(() => window.canopyDesk.state().active),
    open,
  );

  // A task that needs a person says so.
  await finish(5, "failed", "Two warnings");
  await row("Run the linter, needs you").waitFor();

  // A terminal that closes before the task after it is saved.
  await footer.click();
  await card("Add a task after server logs").click();
  await editor.getByLabel("What should the agent do?").fill("Read the logs");
  await desk("end", 2);
  await card("server logs, ready").waitFor({ state: "detached" });
  await button("Save task", editor).or(button("Add to run", editor)).click();
  await editor.getByText("A terminal before this task was closed.").waitFor();
  await button("Save task", editor).click();
  await panel("Read the logs").waitFor();
  await back();
  await tasks.waitFor({ state: "hidden" });

  // A save that fails after the terminal became a task keeps the link.
  await nav.getByRole("button", { name: "New tab in canopy" }).click();
  const docs = await page.evaluate(() => window.canopyDesk.state().active);
  await focused(docs);
  await desk("title", docs, "docs");
  await footer.click();
  await card("Add a task after docs").click();
  await editor.getByLabel("What should the agent do?").fill("Check the docs");
  await page.evaluate(() => {
    const failed = Promise.reject(Error("The disk is full."));
    failed.catch(() => {});
    window.agents.save = failed;
  });
  const save = button("Add to run", editor);
  await save.click();
  await editor.getByText("The disk is full.").waitFor();
  await tasks.locator('[data-task] [aria-label^="docs"]').waitFor();
  assert.ok(await editor.getByLabel("docs", { exact: true }).isChecked());
  await page.evaluate(() => delete window.agents.save);
  await save.click();
  await panel("Check the docs").getByText("docs", { exact: true }).waitFor();
  await back();

  // A removed task takes its tab or its row along, and does not come back as
  // a terminal that no task has.
  const its = nav.locator("[data-tab]", { hasText: "Research the schema" });
  await its.waitFor();
  await footer.click();
  await card("Research the schema, done").click();
  await button("Remove", research).click();
  await research.getByText("Its terminal closes too").waitFor();
  await button("Remove for good", research).click();
  const left = tasks.locator("[data-step]", { hasText: "Research the schema" });
  await left.waitFor({ state: "detached" });
  assert.equal(await its.count(), 0);
  await page.waitForTimeout(1200);
  assert.equal(await left.count(), 0);
  await card("Run the linter, needs you").click();
  const linter = panel("Run the linter");
  await button("Remove", linter).click();
  assert.equal(await linter.getByText("Its terminal").count(), 0);
  await button("Remove for good", linter).click();
  await back();
  await row("Run the linter, needs you").waitFor({ state: "detached" });

  // A command works in a tab too, which opens behind the one in use.
  await page.evaluate(() => (window.agents.commandTabs = true));
  const active = () => page.evaluate(() => window.canopyDesk.state().active);
  const here = await active();
  const checks = panel("npm run check");
  const checkTab = nav.locator("[data-tab]", { hasText: "npm run check" });
  await footer.click();
  // A command has the folder to itself.
  await button("Stop all", tasks).click();
  await tasks.getByRole("button", { name: /^Stop \d/ }).click();
  await button("Stop all", tasks).waitFor({ state: "detached" });
  await button("New task", tasks).click();
  await editor.getByText("Command", { exact: true }).click();
  await editor.getByLabel("Which command should run?").fill("npm run check");
  await button("Save task", editor).click();
  await button("Run", checks).click();
  await back();
  await checkTab.locator(".tab-working").waitFor();
  assert.equal(await rows.count(), 0);
  assert.equal(await active(), here);
  await captureBoth("command-tab");
  const id = await page.evaluate(() => window.agents.newest());
  // It stays when the command fails, and goes when it is done.
  const ended = "shell exit=1 status=Failed cancelled=false timed_out=false";
  await finish(id, "failed", "2 problems in src/page.tsx", ended);
  await footer.click();
  await card("npm run check, needs you").click();
  await button("Show terminal", checks).waitFor();
  await captureBoth("command-failed");
  await button("Run again", checks).click();
  await panel("npm run check").getByText("Running").waitFor();
  await finish(id, "done", "All good", "shell exit=0");
  await checks.getByText("All good").first().waitFor();
  assert.equal(await button("Show terminal", checks).count(), 0);
  await back();
  await checkTab.waitFor({ state: "detached" });
  assert.equal(await active(), here);

  // A tab that opens behind leaves an open menu alone.
  await tab(here).click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Tab actions" });
  await menu.waitFor();
  const behind = await page.evaluate(() =>
    window.canopyDesk.openBehind("Behind", "canopy"),
  );
  await tab(behind).waitFor();
  assert.ok(await menu.isVisible(), "The menu closed");
  await press("Escape");

  // A background terminal closes without switching away from Tasks.
  const running = await desk("openBehind", "Build release", "Canopy");
  await desk("work", running, { working: true });
  await footer.click();
  await tasks.getByLabel("Project").selectOption("Canopy");
  await card("Build release, running").click();
  await button("Remove", panel("Build release")).click();
  await button(
    "Close tab",
    page.getByRole("dialog", { name: "Close “Build release”?" }),
  ).click();
  await tasks
    .locator(`[data-step="-${running}"]`)
    .waitFor({ state: "detached" });
  assert.ok(!(await desk("state")).sessions.some((s) => s.id === running));
  assert.equal(await active(), here);
  await back();

  // As in the tab strip, an idle shell closes without a question.
  const idle = await desk("openBehind", "Idle shell", "Canopy");
  await desk("idle", idle);
  await footer.click();
  await card("Idle shell, ready").click();
  await button("Remove", panel("Idle shell")).click();
  await panel("Idle shell").waitFor({ state: "detached" });
  assert.ok(!(await desk("state")).sessions.some((s) => s.id === idle));
  await back();

  // A split loses only the selected pane.
  const sibling = await desk("restoreBeside");
  await desk("title", sibling, "Split build");
  await footer.click();
  await card("Split build, ready").click();
  await button("Remove", panel("Split build")).click();
  const paneQuestion = page.getByRole("dialog", {
    name: "Close the pane “Split build”?",
  });
  await paneQuestion.waitFor();
  await capture("detail-close-pane");
  await button("Close pane", paneQuestion).click();
  await tasks
    .locator(`[data-step="-${sibling}"]`)
    .waitFor({ state: "detached" });
  assert.ok(!(await desk("state")).sessions.some((s) => s.id === sibling));
  assert.equal(await active(), here);
  await back();
  await focused(here);

  await page.setViewportSize(size!);
  console.log("Browser passed terminals and tasks as one kind of step");
}
