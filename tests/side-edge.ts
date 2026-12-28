import type { Locator, Page } from "playwright-core";
import assert from "node:assert/strict";

// A person drags the edge of the sidebar, and that of the task panel.
export async function sideEdge(
  page: Page,
  origin: string,
  capture: (name: string) => Promise<unknown>,
) {
  const navigation = "canopy.navigation.v1";
  const nav = page.getByRole("navigation", { name: "Terminals" });
  const tasks = page.getByRole("dialog", { name: "Tasks" });
  const panel = tasks.getByRole("complementary");
  const edge = (name: string) =>
    page.getByRole("separator", { name, exact: true });
  const wide = async (side: Locator) => (await side.boundingBox())!.width;
  // The page can take a new window size a frame later.
  const resized = (selector: string, width: number) =>
    page.waitForFunction(
      ([selector, width]) =>
        document.querySelector(selector)!.getBoundingClientRect().width ===
        width,
      [selector, width] as const,
    );
  const drag = async (line: Locator, by: number) => {
    const box = (await line.boundingBox())!;
    const [x, y] = [box.x + 3, box.y + box.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + by, y, { steps: 5 });
    await page.mouse.up();
  };
  const typing = page.locator(
    '[data-pane="1"][data-focused=true] textarea:focus',
  );

  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(origin + "/index.html?platform=mac&projects#tabs");
  // A window with one tab shows the sidebar when the person asks for it.
  const relaunch = async () => {
    await page.evaluate((key) => localStorage.removeItem(key), navigation);
    await page.reload();
    await typing.waitFor({ state: "attached" });
    await page.keyboard.press("Meta+b");
    await nav.waitFor();
  };
  await relaunch();
  const sidebar = edge("Resize sidebar");
  const panes = page.locator(".pane-area");
  assert.equal(await wide(nav), 233);

  // The panes take what is left, and the terminal keeps the keyboard.
  await drag(sidebar, 120);
  assert.equal(await wide(nav), 353);
  assert.equal((await panes.boundingBox())!.x, 353);
  assert.equal(await wide(panes), 1440 - 353);
  assert.equal(await typing.count(), 1);
  await capture("sidebar-wide");

  // It stays after a relaunch, and gives way in a small window.
  await relaunch();
  assert.equal(await wide(nav), 353);
  await page.setViewportSize({ width: 500, height: 900 });
  await resized("nav", 300);
  await page.setViewportSize({ width: 1440, height: 900 });
  await resized("nav", 353);

  // It stops at its limits.
  await drag(sidebar, -900);
  assert.equal(await wide(nav), 152);
  await drag(sidebar, 1400);
  assert.equal(await wide(nav), 1240);

  // The arrow keys do the same, and Escape goes back to the terminal.
  await sidebar.dblclick();
  assert.equal(await wide(nav), 233);
  await sidebar.focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await wide(nav), 249);
  assert.equal(await sidebar.getAttribute("aria-valuenow"), "249");
  await page.keyboard.press("Escape");
  await typing.waitFor({ state: "attached" });
  await sidebar.dblclick();
  await relaunch();
  assert.equal(await wide(nav), 233);

  // The panel of a task grows to the left. A field in it keeps the keyboard.
  await page.goto(origin + "/index.html#overnight");
  await page.reload();
  await page.getByRole("button", { name: /^Tasks/ }).click();
  await tasks.locator('[data-task="1"] .step-card').click();
  await panel.waitFor();
  const line = edge("Resize task panel");
  assert.equal(await wide(panel), 480);
  await drag(line, -120);
  assert.equal(await wide(panel), 600);
  await capture("task-panel-wide");
  await tasks.getByRole("button", { name: "New task", exact: true }).click();
  const prompt = panel.getByRole("textbox").first();
  await prompt.focus();
  assert.equal(await wide(panel), 600);
  await drag(line, 900);
  assert.equal(await wide(panel), 320);
  assert.ok(await prompt.evaluate((n) => n === document.activeElement));
  await line.focus();
  await page.keyboard.press("ArrowLeft");
  assert.equal(await wide(panel), 336);

  // In a narrow window the panel covers the tasks, with no edge to drag.
  await page.setViewportSize({ width: 700, height: 900 });
  await resized(".side", 700);
  assert.equal(await line.isVisible(), false);
  await page.setViewportSize({ width: 1440, height: 900 });
  await line.dblclick();
  assert.equal(await wide(panel), 480);

  await page.evaluate((key) => localStorage.removeItem(key), navigation);
  await page.setViewportSize(size!);
  console.log("Browser passed resizing the sidebar and the task panel");
}
