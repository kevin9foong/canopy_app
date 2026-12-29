import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// A person who comes back to an agent sees what they asked it, and goes up
// through their prompts from there.
export async function earlier(
  page: Page,
  origin: string,
  capture: (name: string) => Promise<unknown> = async () => {},
) {
  const pane = page.locator('[data-pane="1"]');
  const rows = pane.locator(".xterm-rows");
  const up = pane.locator(".to-prompt");
  const down = pane.locator(".to-newest");
  const output = (text: string) =>
    page.evaluate((text) => window.canopyDesk.output(1, text), text);
  const named = (name: string) =>
    up.and(page.getByRole("button", { name, exact: true })).waitFor();
  const firstRow = (text: string) =>
    rows.locator("> div").first().filter({ hasText: text }).waitFor();
  const focused = () =>
    page
      .locator('[data-pane="1"][data-focused=true] textarea:focus')
      .waitFor({ state: "attached" });
  const working = "\x1b]7501;state=working:app=claude-code\x07";
  const done = "\x1b]7501;state=done:app=claude-code\x07";
  const field = "\r\n\r\n❯ ";
  const answer = (name: string) =>
    "\r\n\r\n" +
    Array.from({ length: 60 }, (_, i) => `  ${name} ${i + 1}\r\n`).join("") +
    done;
  const second =
    "Now add a test for an expired session, and keep the message the same";

  await page.goto(origin + "/index.html?platform=mac#tabs");
  await page.reload();
  await focused();
  // The output of a shell has no prompts of an agent.
  await output("\r\n" + "line\r\n".repeat(60));
  await rows.getByText("line").first().waitFor();
  await page.waitForTimeout(200);
  assert.equal(await up.count(), 0);

  await output(field + "Fix the login redirect" + working + answer("login"));
  await named("Previous prompt: Fix the login redirect");
  await output(field + second + working + answer("session") + field);
  await named("Previous prompt: " + second);
  assert.equal(
    await up.getAttribute("title"),
    `Previous prompt (⌘↑)\n${second}`,
  );
  await capture("earlier-prompt");

  // Each press goes one prompt up. The words go, so that the rows are free.
  await up.click();
  await firstRow("❯ " + second.slice(0, 20));
  await named("Previous prompt");
  await focused();
  await down.waitFor();
  const [a, b] = [(await up.boundingBox())!, (await down.boundingBox())!];
  assert.equal(a.x + a.width, b.x + b.width);
  assert.equal(a.height, b.height);
  await capture("earlier-jumped");
  await up.click();
  await firstRow("❯ Fix the login redirect");
  await up.waitFor({ state: "detached" });
  await down.click();
  await named("Previous prompt: " + second);

  await page.keyboard.press("Meta+f");
  await up.waitFor({ state: "detached" });
  await page.keyboard.press("Escape");
  await named("Previous prompt: " + second);

  // The agent left, and its prompts are no longer what the terminal does.
  await output("\r\n\x1b]133;A\x07% ");
  await up.waitFor({ state: "detached" });

  // Codex fills the screen and shows its prompt itself. The press goes to it
  // as a click on that row.
  await output(
    "\x1b[?1049h\x1b[?1000;1006h\x1b]7501;state=idle:app=codex\x07" +
      "\x1b[H\x1b[2J› Count to 60\r\n  59\r\n  60",
  );
  await named("Previous prompt");
  await capture("earlier-codex");
  await up.click();
  await page.waitForFunction(() =>
    window.canopyDesk.typed(1).endsWith("\x1b[<0;6;1M\x1b[<0;6;1m"),
  );
  await focused();
  console.log("Browser passed the way up to the prompts of an agent");
}
