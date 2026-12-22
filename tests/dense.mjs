import assert from "node:assert/strict";
import { join } from "node:path";

// Run after timing stops so diagnostics never become benchmark samples.
export async function dense(page) {
  const board = page.locator(".task-board[open]");
  const lane = board.locator('.board-lanes [data-state="draft"]');
  const cards = lane.locator("[data-task]");
  const last = cards.last();
  const select = last.getByLabel("Select Benchmark 1000", { exact: true });
  const search = board.getByLabel("Search tasks");
  const full = board.getByText("1000 of 1000 tasks", { exact: true });
  await page.keyboard.press("Control+Shift+b");
  await full.waitFor();
  assert.equal(await cards.count(), 1000);
  await last.scrollIntoViewIfNeeded();
  await select.check();
  assert(await select.isChecked());
  await select.focus();
  for (const action of ["Run now", "Edit", "Details"]) {
    await page.keyboard.press("Tab");
    assert(
      await last
        .getByRole("button", { name: action + " Benchmark 1000", exact: true })
        .evaluate((el) => el === document.activeElement),
    );
  }
  assert(await board.evaluate((el) => el.scrollTop > el.clientHeight));

  // Clip to the visible end of the draft lane. The filters include private paths.
  const clip = await last.evaluate((el) => {
    const { x, width, top, bottom } = el.getBoundingClientRect();
    const y = Math.max(0, Math.floor(top - 2 * (bottom - top + 12)));
    return { x, width, y, height: Math.min(innerHeight, bottom) - y };
  });
  if (process.env.CANOPY_EVIDENCE_DIR)
    await page.screenshot({
      path: join(process.env.CANOPY_EVIDENCE_DIR, "dense.png"),
      clip,
    });

  await last.getByLabel("Edit Benchmark 1000", { exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Edit task" });
  assert.equal(await editor.getByLabel("Title").inputValue(), "Benchmark 1000");
  await page.keyboard.press("Escape");
  await editor.waitFor({ state: "hidden" });
  assert(await select.isChecked());

  await search.fill("Benchmark 0001");
  await board.getByText("1 of 1000 tasks", { exact: true }).waitFor();
  assert.equal(await cards.count(), 1);
  assert.equal(await cards.locator("strong").textContent(), "Benchmark 0001");
  assert.equal(await cards.locator("input").isChecked(), false);
  await search.clear();
  await full.waitFor();
  assert.equal(await cards.count(), 1000);
  assert(await select.isChecked());
  await select.uncheck();
  assert(await board.getByText("Add to queue", { exact: true }).isDisabled());
  await page.keyboard.press("Control+Shift+b");
  await board.waitFor({ state: "hidden" });
}
