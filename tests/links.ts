import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// A web address in the output opens with the platform's command key held.
export async function links(page: Page, origin: string) {
  const url = "https://example.com/docs_(new)?page=2&sort=asc#intro_(short)";
  const opened = () => page.evaluate(() => window.canopyDesk.opened());
  const centre = () =>
    page.evaluate((needle) => {
      const walker = document.createTreeWalker(
        document.querySelector(".xterm-rows")!,
        NodeFilter.SHOW_TEXT,
      );
      for (let node; (node = walker.nextNode());) {
        const at = (node as Text).data.indexOf(needle);
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + needle.length);
        const box = range.getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      }
    }, "example.com/docs");

  for (const [query, modifier, other] of [
    ["?platform=mac", "Meta", "Control"],
    ["", "Control", "Meta"],
  ] as const) {
    await page.goto(origin + "/index.html" + query + "#tabs");
    await page.reload();
    await page
      .locator('[data-pane="1"][data-focused=true] textarea:focus')
      .waitFor({ state: "attached" });
    await page.evaluate((text) => {
      window.canopyFixture.output(text);
      window.canopyFixture.advance(25);
    }, `\r\n(Docs: ${url}) See also file:///etc/hosts\r\n`);
    await page
      .locator(".xterm-rows")
      .filter({ hasText: "example.com" })
      .waitFor();
    // On a Mac, a click with Control also asks for the pane menu, which can
    // cover the link in a low window. This is about the link alone.
    await page.evaluate(() =>
      addEventListener("contextmenu", (event) => event.stopPropagation(), true),
    );
    const { x, y } = (await centre())!;
    await page.mouse.move(x - 4, y);
    await page.mouse.move(x, y);
    await page.locator(".xterm-cursor-pointer").waitFor();
    assert.match(
      (await page.locator("main").getAttribute("title"))!,
      /-click to open link$/,
    );

    // A plain click and the other platform's key leave the link alone.
    await page.mouse.click(x, y);
    await page.keyboard.down(other);
    await page.mouse.click(x, y);
    await page.keyboard.up(other);
    assert.deepEqual(await opened(), []);

    await page.keyboard.down(modifier);
    await page.mouse.click(x, y);
    await page.keyboard.up(modifier);
    await page.waitForFunction(() => window.canopyDesk.opened().length === 1);
    assert.deepEqual(await opened(), [url]);

    await page.mouse.move(8, y + 80);
    await page.locator(".xterm-cursor-pointer").waitFor({ state: "detached" });
    assert.equal(await page.locator("main").getAttribute("title"), null);
  }

  // A symbol that shells count as two columns takes two columns, so that
  // the cursor is where the shell expects it. The terminal answers the
  // question about the cursor position with the row and the column.
  const asked = () =>
    page.evaluate(() =>
      window.canopyFixture
        .inspect()
        .requests.filter((request) => request.kind === "input")
        .map((request) => request.data)
        .filter((data) => /^\x1b\[\d+;\d+R$/.test(data)),
    );
  assert.deepEqual(await asked(), []);
  await page.evaluate(() => {
    window.canopyFixture.output("\r\n\u26a1\x1b[6n");
    window.canopyFixture.advance(25);
  });
  await page.waitForFunction(() =>
    window.canopyFixture
      .inspect()
      .requests.some(
        (request) => request.kind === "input" && request.data.endsWith("R"),
      ),
  );
  assert.match((await asked())[0], /;3R$/);
  console.log(
    "Browser passed web links with the command key on both platforms, and wide symbols",
  );
}
