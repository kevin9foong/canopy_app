// How to reach the states of the page of tasks, by its visible controls.
export const board = (page) => page.getByRole("dialog", { name: "Tasks" });
export const press = (page, name) =>
  board(page).getByRole("button", { name, exact: true });
export const card = (page, id) =>
  board(page).locator(`[data-task="${id}"] .step-card`);
export const phase = (page, id, name) =>
  board(page).locator(`[data-task="${id}"][data-phase="${name}"]`).waitFor();
/** End the run of a task as an agent would. */
export const finish = (page, ...end) =>
  page.evaluate((end) => window.agents.finish(...end), end);
export const saved = (page) =>
  page.evaluate(() =>
    window.agents.tasks().map((id) => [id, window.agents.saved(id)]),
  );
export const newest = async (page) => (await saved(page)).at(-1);

export async function terminal(page, origin) {
  await page.goto(origin + "/index.html?platform=mac#overnight");
  await page.locator(".xterm textarea:focus").waitFor({ state: "attached" });
}
export async function tasks(page, origin) {
  await terminal(page, origin);
  await page.keyboard.press("Meta+Shift+B");
  await card(page, 5).waitFor();
}
/** The page of a project that has no task yet. */
export async function empty(page, origin) {
  await tasks(page, origin);
  await board(page)
    .getByLabel("Project", { exact: true })
    .selectOption("Notes");
  await card(page, 1).waitFor({ state: "detached" });
}
export async function write(page, text) {
  await board(page).locator(".side textarea").first().fill(text);
  await page.keyboard.press("Meta+Enter");
  await board(page)
    .getByRole("complementary", { name: "New task" })
    .waitFor({ state: "detached" });
}
/** Save chains of tasks, each after the one before it. */
export async function chains(page, count, length, name) {
  for (let chain = 0; chain < count; chain++)
    for (let step = 0; step < length; step++) {
      if (step === 0) await page.keyboard.press("n");
      else {
        const [id] = await newest(page);
        // The panel of the task before it can cover the card.
        const add = board(page).locator(`[data-task="${id}"] .step-add`);
        if (await add.evaluate((el) => !!el.closest("[inert]")))
          await page.keyboard.press("Escape");
        await add.focus();
        await page.keyboard.press("Enter");
      }
      await write(page, name(chain, step));
    }
}
