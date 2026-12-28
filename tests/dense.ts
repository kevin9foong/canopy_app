import type { Page } from "playwright-core";
import assert from "node:assert/strict";
import { join } from "node:path";

// Run after timing stops so diagnostics never become benchmark samples.
export async function dense(page: Page) {
  const board = page.locator(".task-board[open]");
  const steps = board.locator("[data-task]");
  const last = steps.last().locator(".step-card");
  await page.keyboard.press("Control+Shift+b");
  await board
    .getByRole("button", { name: "Run 1000 tasks", exact: true })
    .waitFor();
  assert.equal(await steps.count(), 1000);
  await last.scrollIntoViewIfNeeded();
  await last.click();
  const panel = (name: string) => board.getByRole("complementary", { name });
  await panel("Benchmark 1000").waitFor();
  assert(
    await board.locator(".board-body").evaluate((el) => el.scrollTop > 1000),
  );
  if (process.env.CANOPY_EVIDENCE_DIR)
    await page.screenshot({
      path: join(process.env.CANOPY_EVIDENCE_DIR, "dense.png"),
      mask: [page.getByText(/[a-z]:[\\/]/i)],
    });
  await board.getByRole("button", { name: "Edit", exact: true }).click();
  assert.equal(
    await panel("Edit task").getByLabel("Name", { exact: true }).inputValue(),
    "Benchmark 1000",
  );
  await page.keyboard.press("Escape");
  await panel("Edit task").waitFor({ state: "detached" });
  await page.keyboard.press("Control+Shift+b");
  await board.waitFor({ state: "hidden" });
}
