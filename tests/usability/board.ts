import type { Page } from "playwright-core";
// How to reach the states of the page of tasks, by its visible controls.
export const board = (page: Page) =>
  page.getByRole("dialog", { name: "Tasks" });
export const press = (page: Page, name: string) =>
  board(page).getByRole("button", { name, exact: true });
export const card = (page: Page, id: number) =>
  board(page).locator(`[data-task="${id}"] .step-card`);
export const phase = (page: Page, id: number, name: string) =>
  board(page).locator(`[data-task="${id}"][data-phase="${name}"]`).waitFor();
/** End the run of a task as an agent would. */
export const finish = (
  page: Page,
  ...end: Parameters<Window["agents"]["finish"]>
) => page.evaluate((end) => window.agents.finish(...end), end);
export const saved = (page: Page) =>
  page.evaluate(() =>
    window.agents.tasks().map((id) => [id, window.agents.saved(id)] as const),
  );
export const newest = async (page: Page) => (await saved(page)).at(-1);

export async function terminal(page: Page, origin: string) {
  await page.goto(origin + "/index.html?platform=mac#overnight");
  await page.locator(".xterm textarea:focus").waitFor({ state: "attached" });
}
export async function tasks(page: Page, origin: string) {
  await terminal(page, origin);
  await page.keyboard.press("Meta+Shift+B");
  await card(page, 5).waitFor();
}
/** The page of a project that has no task yet. */
export async function empty(page: Page, origin: string) {
  await tasks(page, origin);
  await board(page)
    .getByLabel("Project", { exact: true })
    .selectOption("Notes");
  await card(page, 1).waitFor({ state: "detached" });
}
export async function write(page: Page, text: string) {
  await board(page).locator(".side textarea").first().fill(text);
  await page.keyboard.press("Meta+Enter");
  await board(page)
    .getByRole("complementary", { name: "New task" })
    .waitFor({ state: "detached" });
}
/** Save chains of tasks, each after the one before it. */
export async function chains(
  page: Page,
  count: number,
  length: number,
  name: (chain: number, step: number) => string,
) {
  for (let chain = 0; chain < count; chain++)
    for (let step = 0; step < length; step++) {
      if (step === 0) await page.keyboard.press("n");
      else {
        const [id] = (await newest(page))!;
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
