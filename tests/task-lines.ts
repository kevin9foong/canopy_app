import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// A line that passes a column goes around the card in it. Behind the card it
// would seem to join the tasks beside it.
export async function taskLines(
  page: Page,
  origin: string,
  capture: (name: string) => Promise<unknown>,
) {
  await page.setViewportSize({ width: 1440, height: 720 });
  await page.goto(origin + "/index.html#overnight");
  await page.reload();
  const tasks = page.getByRole("dialog", { name: "Tasks" });
  const side = tasks.getByRole("complementary");
  const button = (name: string, inside = tasks) =>
    inside.getByRole("button", { name, exact: true });
  const card = (name: string) => tasks.locator(".step-card", { hasText: name });
  await page.getByRole("button", { name: /^Tasks/ }).click();
  await card("Review both").waitFor();
  /** The cards that a line touches, besides the two that it joins. */
  const crossed = () =>
    tasks.evaluate((node) => {
      const boxes = [...node.querySelectorAll(".step-card")].map(
        (card) =>
          [
            card.querySelector("strong")!.textContent,
            card.getBoundingClientRect(),
          ] as const,
      );
      return [...node.querySelectorAll(".flow-lines path")].flatMap((path) => {
        const place = (path as SVGPathElement).getScreenCTM();
        const found = new Set();
        for (
          let at = 4;
          at < (path as SVGPathElement).getTotalLength() - 4;
          at += 4
        ) {
          const { x, y } = (path as SVGPathElement)
            .getPointAtLength(at)
            .matrixTransform(place!);
          for (const [name, box] of boxes)
            if (x > box.left && x < box.right && y > box.top && y < box.bottom)
              found.add(name);
        }
        return [...found];
      });
    });
  const lines = () => tasks.locator(".flow-lines path").count();
  async function add(after: string, name: string, also: string[] = []) {
    await card(after).hover();
    await button("Add a task after " + after).click();
    await side.locator('textarea[name="instruction"]').fill(name);
    for (const other of also)
      await side.getByLabel(other, { exact: true }).check();
    await button("Save task", side).click();
    await card(name).waitFor();
  }
  assert.equal(await lines(), 4);
  assert.deepEqual(await crossed(), []);

  // One task goes before another, so the line beside it now passes a column.
  await add("Research the schema", "Check the schema");
  await card("Build the client").click();
  await button("Edit", side).click();
  await side.getByLabel("Research the schema", { exact: true }).uncheck();
  await side.getByLabel("Check the schema", { exact: true }).check();
  await button("Save task", side).click();
  await button("Edit", side).waitFor();
  assert.equal(await lines(), 5);
  assert.deepEqual(await crossed(), []);

  // In a chain of one row the line goes along the outside, and is in view.
  await add("Run the linter", "Fix it");
  await add("Fix it", "Report it", ["Run the linter"]);
  await button("Close task").click();
  assert.equal(await lines(), 8);
  assert.deepEqual(await crossed(), []);
  const inView = await card("Report it").evaluate((node) => {
    const scroll = node.closest(".flow-scroll")!.getBoundingClientRect();
    return [...node.closest(".flow")!.querySelectorAll("path")].every(
      (path) => {
        const { top, bottom } = path.getBoundingClientRect();
        return top > scroll.top && bottom < scroll.bottom;
      },
    );
  });
  assert(inView, "The whole line is in view");
  await capture("task-lines");
  await page.keyboard.press("Control+Shift+b");
  await tasks.waitFor({ state: "hidden" });
  console.log("Browser passed lines that go around the tasks between");
}
