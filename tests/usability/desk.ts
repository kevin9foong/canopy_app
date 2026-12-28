import { deskDriver } from "../desk-driver.ts";
import type { Page } from "playwright-core";
// How to reach the states of the terminals, by keys and simulated programs.
export const desk = <K extends keyof Window["canopyDesk"]>(
  page: Page,
  name: K,
  ...args: Parameters<Window["canopyDesk"][K]>
) => deskDriver(page)(name, ...args);
export const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
export const sidebar = (page: Page) =>
  page.getByRole("navigation", { name: "Terminals" });
export const pane = (page: Page, id: number) =>
  page.locator(`[data-pane="${id}"]`);
export const focused = (page: Page, id: number) =>
  page
    .locator(`[data-pane="${id}"][data-focused=true] textarea:focus`)
    .waitFor({ state: "attached" });

export async function first(page: Page, origin: string) {
  await page.goto(origin + "/index.html?platform=mac&projects#tabs");
  await focused(page, 1);
}
/** Print text in the first terminal, in place of what is there. */
export async function print(page: Page, text: string) {
  await page.evaluate((text) => {
    window.canopyFixture.reset(text.replaceAll("\n", "\r\n"));
    window.canopyFixture.advance(25);
  }, text);
  const last = text.trim().split("\n").at(-1);
  await pane(page, 1)
    .locator(".xterm-rows")
    .filter({ hasText: last! })
    .waitFor();
}

const names = [
  "claude: fix the export of forms with a very large number of responses",
  "codex",
  "npm run dev",
  "claude: review the pull request",
  "zsh",
  "npm test",
];
/** Two projects with six agents and shells, some of them in long folders. */
export async function busy(page: Page, origin: string) {
  await first(page, origin);
  await desk(page, "addProject", "Atlas", [
    "/code/atlas",
    "/code/atlas-worktrees/export-streaming",
  ]);
  await desk(page, "addProject", "Beacon", ["/code/beacon"]);
  if (!(await sidebar(page).isVisible())) await page.keyboard.press("Meta+b");
  const folders = ["atlas", "atlas", "export-streaming", "beacon", "beacon"];
  for (const [index, folder] of folders.entries()) {
    await button(page, "New tab in " + folder).click();
    await focused(page, index + 2);
  }
  for (const [index, name] of names.entries())
    await desk(page, "title", index + 1, name, "/code/atlas");
  await sidebar(page)
    .getByRole("button", { name: /npm test/ })
    .first()
    .waitFor();
}
