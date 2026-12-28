import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// On macOS a shell that exits closes its pane, as the exit command does in
// other terminals. Other platforms keep the ended pane.
export async function exit(page: Page, origin: string) {
  const press = (keys: string) => page.keyboard.press(keys);
  const desk = () => page.evaluate(() => window.canopyDesk.state());
  const end = (id: number) =>
    page.evaluate((id) => window.canopyDesk.end(id), id);
  const pane = (id: number) => page.locator(`[data-pane="${id}"]`);
  const focused = (id: number) =>
    page
      .locator(`[data-pane="${id}"][data-focused=true] textarea:focus`)
      .waitFor({ state: "attached" });
  const strip = page.getByRole("tablist", { name: "Terminal tabs" });
  const groups = (count: number) =>
    page.waitForFunction(
      (count: number) => window.canopyDesk.state().groups.length === count,
      count,
    );
  const ids = async () => (await desk()).sessions.map((session) => session.id);

  await page.goto(origin + "/index.html?platform=mac#tabs");
  await page.reload();
  await focused(1);
  await press("Meta+t");
  await focused(2);
  await press("Meta+d");
  await focused(3);

  // A shell that exits in a tab that is not in view leaves the pane in use
  // as it is: zoomed, with Find open and its text in place.
  await press("Meta+t");
  await focused(4);
  await press("Meta+2");
  await focused(3);
  await press("Meta+Shift+Enter");
  const zoom = page.locator("footer button.zoom");
  assert.equal(await zoom.getAttribute("aria-pressed"), "true");
  await press("Meta+f");
  const find = pane(3).getByLabel("Find terminal");
  await find.fill("needle");
  await end(4);
  await groups(2);
  assert.deepEqual(await ids(), [1, 2, 3]);
  assert.equal(await zoom.getAttribute("aria-pressed"), "true");
  assert.equal(await find.inputValue(), "needle");
  assert.ok(await find.evaluate((field) => field === document.activeElement));
  await press("Escape");
  await focused(3);
  await press("Meta+Shift+Enter");
  await zoom.waitFor({ state: "detached" });
  await focused(3);

  // The exit of one pane of a split closes that pane only, without a
  // question, and the keyboard goes to the pane beside it.
  await end(3);
  await pane(3).waitFor({ state: "detached" });
  await focused(2);
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.deepEqual(await ids(), [1, 2]);

  // A key that the person presses while a tab that is not in view closes
  // is not lost: the split opens when that close ends.
  await page.evaluate(() => window.canopyDesk.holdClose());
  await end(1);
  await page.waitForFunction(() => window.canopyDesk.closeWaits());
  await press("Meta+d");
  await page.evaluate(() => window.canopyDesk.releaseClose());
  await groups(1);
  await focused(5);
  assert.deepEqual(await ids(), [2, 5]);
  await end(5);
  await pane(5).waitFor({ state: "detached" });
  await focused(2);
  await strip.waitFor({ state: "detached" });
  assert.deepEqual(await ids(), [2]);

  // A pane that never had the keys shows where its cursor is, as an
  // outline.
  const beside = await page.evaluate(() => window.canopyDesk.restoreBeside());
  await pane(beside).locator(".xterm-cursor-outline").waitFor();
  await focused(2);
  await end(beside);
  await pane(beside).waitFor({ state: "detached" });

  // A session that had ended before the window opened it stays, and says
  // so. It closes without a question.
  const restored = await page.evaluate(() => window.canopyDesk.restoreEnded());
  await strip
    .locator('[role="tab"][aria-description*="Session ended"]')
    .waitFor();
  await page.waitForTimeout(1500);
  assert.deepEqual(await ids(), [2, restored]);
  // The pane says that its session ended, so the footer does not say it
  // again. Assistive technology still reads the state.
  await strip
    .locator('[role="tab"][aria-description*="Session ended"]')
    .click();
  const over = page.locator('[role="status"][data-state="Session ended"]');
  await over.waitFor({ state: "attached" });
  assert.equal(await over.textContent(), "Session ended");
  assert.ok((await over.boundingBox())!.width <= 1);
  await page
    .getByRole("button", { name: `Close Terminal ${restored}` })
    .click();
  await groups(1);
  assert.equal(await page.getByRole("dialog").count(), 0);
  await focused(2);

  // One Ctrl+D too many: the tab comes back in its place, with a new shell.
  await press("Meta+t");
  const slip = (await desk()).active;
  await focused(slip);
  // The name tells it from a tab that closed before.
  await strip.getByRole("tab").first().dblclick();
  await page.getByRole("dialog").getByRole("textbox").fill("deploy");
  await press("Enter");
  await focused(2);
  await end(2);
  await groups(1);
  await focused(slip);
  await press("Meta+Shift+t");
  await groups(2);
  const back = (await desk()).active;
  await focused(back);
  assert.deepEqual((await desk()).groups, [back, slip]);
  await strip.getByRole("tab", { name: "deploy" }).waitFor();
  await end(slip);
  await groups(1);

  // The exit of the last shell leaves the window with a way to start again.
  await end(back);
  await page.getByText("No tabs in this window").waitFor();
  // macOS names it as the tab strip does, with its key.
  const create = page.getByRole("button", { name: "New tab ⌘T" });
  assert.ok(await create.evaluate((node) => node === document.activeElement));
  // The buttons sit under the middle of the line above them.
  const off = await page.locator(".empty-window").evaluate((node) => {
    const line = node.querySelector("p")!.getBoundingClientRect();
    const boxes = [...node.querySelectorAll("button")]
      .map((button) => button.getBoundingClientRect())
      .filter((box) => box.width);
    const middle = (boxes[0].left + boxes.at(-1)!.right) / 2;
    return Math.abs(middle - (line.left + line.right) / 2);
  });
  assert.ok(off < 1, `the buttons are ${off}px off the middle`);
  await press("Enter");
  await focused(back + 1);
  // The key for a new tab works there too.
  await end(back + 1);
  await page.getByText("No tabs in this window").waitFor();
  await press("Meta+t");
  await focused(back + 2);
  // A dialog that was open when the last shell ended goes with it. It
  // does not hold the keys, and it does not come back with the next tab.
  await press("Meta+Comma");
  await page.getByRole("dialog", { name: "Settings" }).waitFor();
  await end(back + 2);
  await page.getByText("No tabs in this window").waitFor();
  await press("Meta+t");
  await focused(back + 3);
  assert.equal(await page.getByRole("dialog").count(), 0);

  // Quit in the menu bar asks before it ends every shell. Escape, Cancel
  // and the key that closes a tab all keep Canopy and its tabs.
  const askQuit = () => page.evaluate(() => window.canopyDesk.menu("quit"));
  const quits = () => page.evaluate(() => window.canopyDesk.quits());
  const question = page.getByRole("dialog", { name: "Quit Canopy?" });
  const open = await ids();
  await askQuit();
  await question
    .getByRole("button", { name: "Quit" })
    .and(page.locator(":focus"))
    .waitFor();
  // It names what ends as the question before a close does.
  await question
    .getByText(
      "This ends every terminal and what runs in it. To keep them running, close the window.",
      { exact: true },
    )
    .waitFor();
  await press("Escape");
  await question.waitFor({ state: "detached" });
  await focused(back + 3);
  await askQuit();
  await question.getByRole("button", { name: "Cancel" }).click();
  await question.waitFor({ state: "detached" });
  await focused(back + 3);
  await askQuit();
  await question.waitFor();
  await press("Meta+w");
  await question.waitFor({ state: "detached" });
  await focused(back + 3);
  // A question that comes before anything has the keyboard, as in a
  // window that opens to ask, gives the keyboard to the terminal.
  await page.evaluate(() => (document.activeElement as HTMLElement)!.blur());
  await askQuit();
  await question.waitFor();
  await press("Escape");
  await focused(back + 3);
  // A key for the terminal does not get past the question.
  await askQuit();
  await question.waitFor();
  await press("Meta+t");
  await press("Escape");
  await question.waitFor({ state: "detached" });
  assert.deepEqual(await ids(), open);
  assert.equal(await quits(), 0);
  // It asks on top of a dialog that is open, and Enter quits.
  await press("Meta+Comma");
  await page.getByRole("dialog", { name: "Settings" }).waitFor();
  await askQuit();
  await question.waitFor();
  await press("Enter");
  await page.waitForFunction(() => window.canopyDesk.quits() === 1);
  // A window with no terminal asks too.
  await page.reload();
  await focused(1);
  await end(1);
  await page.getByText("No tabs in this window").waitFor();
  await askQuit();
  await question.getByRole("button", { name: "Quit" }).click();
  await page.waitForFunction(() => window.canopyDesk.quits() === 1);

  // Other platforms keep the ended pane.
  await page.goto(origin + "/index.html#tabs");
  await page.reload();
  await focused(1);
  await press("Control+Shift+t");
  await focused(2);
  await end(2);
  await page.locator('[role="status"][data-state="Session ended"]').waitFor();
  await page.waitForTimeout(1500);
  assert.deepEqual(await ids(), [1, 2]);
  assert.equal(await pane(2).count(), 1);

  // The Quit button of Windows asks before it ends the shells that run. The
  // keyboard goes back to the terminal when the person stays.
  const button = page.locator("footer").getByRole("button", { name: "Quit" });
  await button.click();
  await question.waitFor();
  assert.equal(await quits(), 0);
  await press("Escape");
  await question.waitFor({ state: "detached" });
  await focused(2);
  await press("Control+Shift+q");
  await press("Enter");
  await question
    .getByRole("button", { name: "Quit" })
    .and(page.locator(":focus"))
    .waitFor();
  assert.equal(await quits(), 0);
  await press("Enter");
  await page.waitForFunction(() => window.canopyDesk.quits() === 1);
  await question.waitFor({ state: "detached" });
  // When Canopy cannot quit, it says so and the terminal has the keyboard.
  await page.evaluate(() => window.canopyDesk.holdStep("end"));
  await button.click();
  await question.getByRole("button", { name: "Quit" }).click();
  await page.evaluate(() => window.canopyDesk.letGo("end", true));
  await page.getByRole("alert").filter({ hasText: "Could not quit" }).waitFor();
  await focused(2);
  // A check that fails asks too.
  await page.evaluate(() => window.canopyDesk.holdStep("quit"));
  await button.click();
  await page.evaluate(() => window.canopyDesk.letGo("quit", true));
  await question.getByRole("button", { name: "Cancel" }).click();
  // With every shell ended there is nothing to lose, so it does not ask.
  await end(1);
  await page.waitForFunction(() =>
    window.canopyDesk.state().sessions.every((session) => session.ended),
  );
  await button.click();
  await page.waitForFunction(() => window.canopyDesk.quits() === 2);
  assert.equal(await question.count(), 0);
  // Nor does a window with no tab, where Quit is beside New tab.
  for (const left of [1, 0]) {
    await page.locator('[role="status"][data-state="Session ended"]').waitFor();
    await press("Control+Shift+w");
    await groups(left);
  }
  await page.getByText("No tabs in this window").waitFor();
  await page.getByRole("button", { name: "Quit" }).click();
  await page.waitForFunction(() => window.canopyDesk.quits() === 3);

  console.log("Browser passed a shell exit closing its pane, tab and window");
}
