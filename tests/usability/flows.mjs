// The states that a person meets in each main flow, and the key tasks with
// the most actions that each may take.
const terminal = (page) =>
  page.locator(".xterm textarea:focus").waitFor({ state: "attached" });
const tasksPage = (page) => page.getByRole("dialog", { name: "Tasks" });
const button = (page, name) => page.getByRole("button", { name, exact: true });
const finish = (page, ...end) =>
  page.evaluate((end) => window.agents.finish(...end), end);
const card = (page, id) => page.locator(`[data-task="${id}"] .step-card`);

async function atTerminal(page, origin) {
  await page.goto(origin + "/index.html?platform=mac#overnight");
  await terminal(page);
}
async function atTasks(page, origin) {
  await atTerminal(page, origin);
  await page.keyboard.press("Meta+Shift+B");
  await card(page, 5).waitFor();
}

export const flows = {
  tasks: {
    states: {
      planned: atTasks,
      async editor(page, origin) {
        await atTasks(page, origin);
        await button(tasksPage(page), "New task").click();
        await page.getByRole("complementary", { name: "New task" }).waitFor();
      },
    },
    keyTasks: [
      {
        name: "Start every task",
        budget: 2,
        start: atTerminal,
        async run(user, page) {
          await user.press("Meta+Shift+B");
          await user.click(button(page, "Run 5 tasks"));
          await page.locator('[data-task="1"][data-phase=running]').waitFor();
        },
      },
    ],
  },
  checkIn: {
    states: {
      async failed(page, origin) {
        await atTasks(page, origin);
        await button(page, "Run 5 tasks").click();
        await page.locator('[data-task="5"][data-phase=running]').waitFor();
        await finish(
          page,
          5,
          "failed",
          "npm error code ELIFECYCLE ".repeat(30),
        );
        await card(page, 5).click();
      },
    },
    keyTasks: [],
  },
};
