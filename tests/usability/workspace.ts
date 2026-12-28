import type { person } from "./person.ts";
import type { Page } from "playwright-core";
import { busy, button, desk, first, focused, pane, sidebar } from "./desk.ts";

// A person opens shells for a few repos, splits them, names them and comes
// back to them.
const dialog = (page: Page) => page.getByRole("dialog");

export const states = {
  "first run": first,
  busy,
  async split(page: Page, origin: string) {
    await first(page, origin);
    await page.keyboard.press("Meta+d");
    await focused(page, 2);
    await page.keyboard.press("Meta+Shift+D");
    await focused(page, 3);
  },
  async "pane menu"(page: Page, origin: string) {
    await busy(page, origin);
    await button(page, "Pane actions").click();
    await page.getByRole("menu").first().waitFor();
  },
  async "tab menu"(page: Page, origin: string) {
    await busy(page, origin);
    await sidebar(page)
      .getByRole("button", { name: /npm test/ })
      .first()
      .click({ button: "right" });
    await page.getByRole("menu").first().waitFor();
  },
  async settings(page: Page, origin: string) {
    await first(page, origin);
    await page.keyboard.press("Meta+Comma");
    await dialog(page).waitFor();
  },
  async shortcuts(page: Page, origin: string) {
    await first(page, origin);
    await page.keyboard.press("Meta+Slash");
    await dialog(page).waitFor();
  },
  async "new project"(page: Page, origin: string) {
    await busy(page, origin);
    await button(page, "New project…").click();
    await dialog(page).waitFor();
  },
  async "no tab"(page: Page, origin: string) {
    await first(page, origin);
    await desk(page, "idle", 1);
    await page.keyboard.press("Meta+w");
    await pane(page, 1).waitFor({ state: "detached" });
  },
};

export const keyTasks = [
  {
    name: "Split a terminal",
    budget: 1,
    start: first,
    async run(user: ReturnType<typeof person>, page: Page) {
      await user.press("Meta+d");
      await focused(page, 2);
    },
  },
  {
    name: "Make a project with a folder, with the keyboard",
    budget: 5,
    start: first,
    async run(user: ReturnType<typeof person>, page: Page) {
      // A build can have a key for this. A try that is not counted tells.
      const key = "Meta+Shift+O";
      await page.keyboard.press(key);
      await page.waitForTimeout(100);
      if (await dialog(page).count()) {
        await page.keyboard.press("Escape");
        await focused(page, 1);
        await user.press(key);
      } else {
        await user.press("Meta+Shift+S");
        await page.waitForTimeout(100);
        await user.press("End");
        await user.press("Enter");
      }
      await dialog(page).waitFor();
      const folders = dialog(page).getByRole("combobox", { name: "Folders" });
      const inFolders = () =>
        folders.evaluate((el) => el === document.activeElement);
      for (let i = 0; i < 9 && !(await inFolders()); i++)
        await user.press("Tab");
      await user.type("/code/atlas");
      // The first Enter adds the folder, and the next one makes the project.
      for (let i = 0; i < 3 && (await dialog(page).count()); i++) {
        await user.press("Enter");
        await page.waitForTimeout(200);
      }
      await sidebar(page).getByRole("heading", { name: "atlas" }).waitFor();
      if (await dialog(page).count()) await user.press("Escape");
    },
  },
  {
    name: "Go to a tab by its name, with the keyboard",
    budget: 3,
    start: busy,
    async run(user: ReturnType<typeof person>, page: Page) {
      await user.press("Meta+Shift+S");
      await page.waitForTimeout(100);
      const at = () =>
        page.evaluate(() =>
          /codex/.test(
            document.activeElement!.getAttribute("aria-label") +
              (document.activeElement as HTMLElement)!.innerText,
          ),
        );
      await user.letters("cod");
      await page.waitForTimeout(100);
      for (let i = 0; i < 20 && !(await at()); i++) await user.press("ArrowUp");
      await user.press("Enter");
      await focused(page, 2);
    },
  },
  {
    name: "Close a tab and open it again",
    budget: 2,
    start: busy,
    async run(user: ReturnType<typeof person>, page: Page) {
      await desk(page, "idle", 6);
      await user.press("Meta+w");
      await pane(page, 6).waitFor({ state: "detached" });
      await user.press("Meta+Shift+T");
      await focused(page, 7);
    },
  },
  {
    name: "Change the theme",
    budget: 3,
    start: first,
    async run(user: ReturnType<typeof person>, page: Page) {
      await user.press("Meta+Comma");
      await user.click(
        dialog(page).getByText("Light", { exact: true }).first(),
      );
      await user.press("Escape");
      await focused(page, 1);
    },
  },
];
