import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// Start with a fresh #splits workspace. The first pane owns canopyFixture.
export async function reader(page: Page) {
  const pane = (id: number) => page.locator(`[data-pane="${id}"]`);
  const focused = (id: number) =>
    pane(id).locator("textarea:focus").waitFor({ state: "attached" });
  const screen = pane(1).locator(".xterm-rows");
  const regions = page.locator(".xterm [aria-live]");
  const trees = page.locator(".xterm-accessibility-tree");
  // The mode is a switch in Settings, and the keyboard reaches it.
  const mode = page.getByRole("switch", { name: "Screen reader mode" });
  async function toggle(enabled: boolean) {
    await page.keyboard.press("Control+Comma");
    await mode.waitFor();
    assert.equal(await mode.isChecked(), !enabled);
    for (let i = 0; i < 14; i++) {
      if (await mode.evaluate((input) => input.matches(":focus"))) break;
      await page.keyboard.press("Tab");
    }
    assert(await mode.evaluate((input) => input.matches(":focus")));
    await page.keyboard.press("Space");
    assert.equal(await mode.isChecked(), enabled);
    await page.keyboard.press("Escape");
    await focused(1);
  }
  async function exposed(id: number, text: string | RegExp) {
    await focused(id);
    const terminal = pane(id).locator(".xterm");
    await terminal
      .getByRole("list")
      .getByRole("listitem")
      .filter({ hasText: text })
      .waitFor({ state: "attached" });
    assert.equal(await trees.count(), 1);
    assert.equal(await regions.count(), 1);
    assert.equal(await terminal.locator("[aria-live=assertive]").count(), 1);
  }

  await focused(1);
  await screen.filter({ hasText: "CANOPY>" }).waitFor();
  assert.equal(await trees.count(), 0);
  assert.equal(await regions.count(), 0);
  await toggle(true);
  await exposed(1, "CANOPY>");
  await page.evaluate(() =>
    window.canopyFixture.output("\r\nreader-output-761\r\nfirst> "),
  );
  await exposed(1, "reader-output-761");
  await page.keyboard.type("abc");
  await exposed(1, /^first> abc\s*$/);

  await page.keyboard.press("Control+Shift+d");
  await exposed(2, "CANOPY>");
  await page.keyboard.type("xyz");
  await exposed(2, /^CANOPY> xyz\s*$/);
  await page.keyboard.press("Alt+ArrowLeft");
  await exposed(1, "reader-output-761");
  await exposed(1, /^first> abc\s*$/);

  // Observe live text even if a redraw removes the region before we inspect it.
  const announcements = await pane(1).evaluateHandle((root) => {
    const messages: (string | null)[] = [];
    const observer = new MutationObserver((records) => {
      for (const { target, addedNodes } of records) {
        if ((target as HTMLElement).matches('[aria-live="assertive"]')) {
          for (const node of addedNodes) messages.push(node.textContent);
        }
      }
    });
    observer.observe(root, { childList: true, subtree: true });
    window.canopyFixture.reset(
      "hidden-secret-762\r\nreplayed-history-763\x1b[2J\x1b[Hrestored> ",
    );
    return () => {
      observer.disconnect();
      return messages.join("");
    };
  });
  await exposed(1, /^restored>\s*$/);
  const rows = await trees.getByRole("listitem").allTextContents();
  assert.deepEqual(rows.map((row) => row.trim()).filter(Boolean), [
    "restored>",
  ]);
  assert.equal((await regions.textContent())!.trim(), "");
  await page.evaluate(() => window.canopyFixture.output("fresh-764 "));
  await regions.filter({ hasText: "fresh-764" }).waitFor({ state: "attached" });
  assert.equal(
    (await announcements.evaluate((finish) => finish())).trim(),
    "fresh-764",
  );
  await announcements.dispose();
  await page.keyboard.type("def");
  await exposed(1, /^restored> fresh-764 def\s*$/);

  await toggle(false);
  await trees.waitFor({ state: "detached" });
  assert.equal(await regions.count(), 0);
  await page.keyboard.type("ghi");
  await screen.filter({ hasText: "restored> fresh-764 defghi" }).waitFor();
  const { requests } = await page.evaluate(() =>
    window.canopyFixture.inspect(),
  );
  assert.equal(
    requests.some((request) => request.kind === "quit"),
    false,
  );
  assert.equal(
    requests
      .filter((request) => request.kind === "input")
      .map((request) => request.data)
      .join(""),
    "abcdefghi",
  );
  console.log(
    "Browser passed screen reader rows, pane focus and input isolation",
  );
}
