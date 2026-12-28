import type { Desktop } from "../tests/harness.ts";
import assert from "node:assert/strict";

// The installed harness provides a single cmd.exe pane at a fresh CNP> prompt.
export async function verifyFind({
  page,
  send,
  capture,
}: Pick<Desktop, "page" | "send" | "capture">) {
  const pane = page.locator('[data-pane="1"]');
  const screen = pane.locator(".xterm-screen");
  const input = pane.getByRole("textbox", {
    name: "Find terminal",
    exact: true,
  });
  const status = pane.locator(".terminal-find [aria-live=polite]");
  const marks = screen.locator(".terminal-matches .terminal-match");
  const needle = "CanopyNeedle";
  // cmd removes the carets, so the command line itself contributes no match.
  await send("echo Canopy^Needle1&echo Canopy^Needle2");
  for (const line of [/^CanopyNeedle1\s*$/, /^CanopyNeedle2\s*$/])
    await screen
      .locator(".xterm-rows > div")
      .filter({ hasText: line })
      .waitFor();
  await screen
    .locator(".xterm-rows > div:has(.xterm-cursor)")
    .filter({ hasText: /^CNP>\s*$/ })
    .waitFor();

  const navigation: string[] = [];
  async function check(current: number) {
    const count = current + " of 2";
    await status.filter({ hasText: count }).waitFor();
    assert.equal(await status.innerText(), count);
    assert.equal(await marks.count(), 2);
    for (const index of [1, 2]) {
      const mark = marks.nth(index - 1);
      assert(await mark.isVisible());
      assert.equal(
        await mark.evaluate((el) => el.classList.contains("current")),
        index === current,
      );
      const row = screen
        .locator(".xterm-rows > div")
        .filter({ hasText: needle + index });
      const box = (await mark.boundingBox())!;
      const target = (await row.boundingBox())!;
      assert(
        Math.abs(box!.y - target!.y) < 1 && Math.abs(box!.x - target!.x) < 1,
      );
    }
    navigation.push(count);
  }

  await page.keyboard.press("Control+Shift+f");
  await input.waitFor();
  assert(await input.evaluate((el) => el === document.activeElement));
  await page.keyboard.type(needle);
  await check(1);
  await page.keyboard.press("Enter");
  await check(2);
  await capture("search");
  await page.keyboard.press("Enter");
  await check(1);
  await page.keyboard.press("Shift+Enter");
  await check(2);
  await page.keyboard.press("Escape");
  await input.waitFor({ state: "hidden" });
  await pane
    .locator(".xterm-helper-textarea:focus")
    .waitFor({ state: "attached" });
  await screen.locator(".terminal-matches").waitFor({ state: "detached" });
  return {
    navigation,
    visibleMatches: 2,
    currentMatches: 1,
    clearedOnBlur: true,
    terminalFocused: true,
  };
}
