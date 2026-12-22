import assert from "node:assert/strict";

export async function overnight(page, capture) {
  // Changing just the hash keeps the previous fixture's Workspace mounted.
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.reload();
  const terminal = page.locator(
    '[data-pane="1"][data-focused=true] textarea:focus',
  );
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  const board = page.getByRole("dialog", { name: "Task board" });
  const report = page.getByRole("dialog", { name: "Morning report" });
  const card = (id) => board.locator(`[data-task="${id}"]`);
  const entry = (id) => report.locator(`[data-report-task="${id}"]`);
  const selected = ["1", "2", "3"];
  const visibleIds = () =>
    board
      .locator("[data-task]")
      .evaluateAll((cards) => cards.map((node) => node.dataset.task).sort());
  const statuses = async (row, expected) => {
    for (const [i, state] of expected.entries())
      assert.equal(await row(i + 1).getAttribute("data-status"), state);
  };
  const output = async (id, expected) => {
    const stdout = entry(id).locator('pre[aria-label="stdout"]');
    await stdout.waitFor();
    assert.equal((await stdout.textContent()).trim(), expected);
  };

  await terminal.waitFor({ state: "attached" });
  await click("Board");
  await board.getByText("Offline simulation", { exact: true }).waitFor();
  assert.deepEqual(await visibleIds(), [...selected, "4"]);
  for (const id of selected) await card(id).getByRole("checkbox").check();
  await click("Add to queue");
  const queue = page.getByRole("dialog", { name: "Queue preview" });
  await queue.waitFor();
  assert.deepEqual(
    await queue
      .locator("[data-queued]")
      .evaluateAll((rows) => rows.map((node) => node.dataset.queued)),
    selected,
  );
  await queue
    .locator('[data-queued="2"]')
    .getByText(/Requires #1/)
    .first()
    .waitFor();
  await capture("overnight-queue");
  await click("Start selected (3)");
  await queue.waitFor({ state: "hidden" });
  await card(1)
    .getByText(/Waiting for approval/)
    .waitFor();
  await card(2)
    .getByText(/Blocked by #1 Review schema/)
    .waitFor();
  const parked = ["waiting", "blocked", "done"];
  await statuses(card, [...parked, "draft"]);
  await capture("overnight-waiting");

  await click("Morning report");
  await output(3, "lint passed");
  assert.equal(await report.locator("[data-report-task]").count(), 3);
  await statuses(entry, parked);
  await entry(2).getByText("No attempt for this selection.").waitFor();
  await capture("overnight-report");
  await click("Close report");

  await click("Approve fixture");
  await board.locator('[data-task="2"][data-status="done"]').waitFor();
  const completed = ["done", "done", "done"];
  await statuses(card, [...completed, "draft"]);
  await click("Morning report");
  await output(1, "schema approved");
  await output(2, "client generated");
  await output(3, "lint passed");
  assert.equal(await report.locator("[data-report-task]").count(), 3);
  await statuses(entry, completed);
  await capture("overnight-complete");
  await click("Close report");

  await board.getByLabel("Filter by state").selectOption("done");
  assert.deepEqual(await visibleIds(), selected);
  await click("Clear filters");
  assert.deepEqual(await visibleIds(), [...selected, "4"]);
  await board.getByLabel("Search tasks").focus();
  await page.keyboard.press("Control+Shift+b");
  await board.waitFor({ state: "hidden" });
  await terminal.waitFor({ state: "attached" });
  console.log(
    "Browser passed simulated overnight selection, approval, report, filtering and focus",
  );
}
