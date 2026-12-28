import type { Locator, Page } from "playwright-core";
import assert from "node:assert/strict";

// A person goes through the headings of a long document in Preview.
export async function contents(
  page: Page,
  origin: string,
  capture: (name: string) => Promise<unknown>,
) {
  const dialog = page.getByRole("dialog", { name: "Preview" });
  const body = dialog.getByRole("region", { name: "Preview content" });
  const button = dialog.getByRole("button", { name: "Contents" });
  const menu = page.getByRole("menu", { name: "Contents" });
  const focused = (part: Locator) =>
    part.evaluate((node: Element) => node === document.activeElement);
  const found = page.viewportSize()!;
  await page.goto(origin + "/index.html?platform=mac#tabs");
  await page.reload();
  await page
    .locator('[data-pane="1"][data-focused=true] textarea:focus')
    .waitFor({ state: "attached" });
  const show = async (lines: string[]) => {
    await page.evaluate((text) => {
      window.canopyFixture.output(
        "report\r\n\x1b]133;C\x07" + text + "\r\n\x1b]133;A\x07P> ",
      );
      window.canopyFixture.advance(25);
    }, lines.join("\r\n"));
    await page
      .locator(".xterm-rows")
      .filter({ hasText: lines.at(-1) })
      .waitFor();
    await page.keyboard.press("Meta+Shift+R");
    await body.getByText(lines.at(-1)!, { exact: true }).waitFor();
  };

  // Few headings need no list of them.
  await show(["# One", "", "## Two", "", "## Three", "", "A short document."]);
  assert.equal(await button.count(), 0);
  await page.keyboard.press("c");
  assert.equal(await menu.count(), 0);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });

  const long =
    "Part 12 has a name that is much longer than one line of the menu is wide";
  await show([
    "# The report",
    "",
    ...Array.from({ length: 30 }, (_, at) => [
      at === 11 ? `## ${long}` : `## Part ${at + 1}`,
      "",
      ...Array.from({ length: 6 }, () => ["A line of the part.", ""]).flat(),
    ]).flat(),
    "The end of the report.",
  ]);
  const heading = (name: string) =>
    body.getByRole("heading", { name, exact: true });
  const atTop = async (name: string) => {
    const [top, room] = await Promise.all([
      heading(name).evaluate((node) => node.getBoundingClientRect().top),
      body.evaluate((node) => node.getBoundingClientRect().top),
    ]);
    assert.ok(top - room >= 0 && top - room < 40, `${name}: ${top - room} px`);
  };
  for (const size of [
    { width: 1120, height: 720 },
    { width: 640, height: 480 },
  ]) {
    await page.setViewportSize(size);
    await body.evaluate((node) => (node.scrollTop = 0));
    // By pointer.
    await button.click();
    // It leaves its button free: a double-click would choose a heading.
    const [list, edge] = await Promise.all([
      menu.boundingBox(),
      button.boundingBox(),
    ]);
    assert.ok(list!.y >= edge!.y + edge!.height, "the menu covers its button");
    await menu.getByRole("menuitem", { name: "Part 20" }).click();
    await menu.waitFor({ state: "detached" });
    await atTop("Part 20");
    // The document has the keyboard, so its keys scroll it from there. Chrome
    // can lose a key that comes just after a scroll.
    const place = () => body.evaluate((node) => node.scrollTop);
    const before = await place();
    for (let n = 0; n < 60 && (await place()) <= before; n++) {
      if (n % 10 === 0) await page.keyboard.press("PageDown");
      await page.waitForTimeout(50);
    }
    assert.ok((await place()) > before, "PageDown does not scroll");
    // It scrolls smoothly. The next step starts when that has ended.
    for (let last = -1; last !== (await place());) {
      last = await place();
      await page.waitForTimeout(150);
    }
    // By key. The menu starts at the part that the person reads.
    await heading("Part 11").evaluate((node) => node.scrollIntoView());
    await button.focus();
    await page.keyboard.press("Enter");
    const item = menu.getByRole("menuitem", { name: "Part 11", exact: true });
    assert.ok(await focused(item), "the menu starts at another heading");
    if (capture && size.width === 1120) await capture("contents");
    // All of a long heading can be read, in the window.
    const row = menu.getByRole("menuitem", { name: long });
    await page.keyboard.press("ArrowDown");
    assert.ok(await focused(row));
    assert.ok(
      await row.evaluate(
        (node) =>
          node.scrollWidth <= node.clientWidth &&
          node.scrollHeight <= node.clientHeight,
      ),
      "a long heading is cut",
    );
    // It has room for headings as people write them: this one is on two lines.
    const [one, two] = await Promise.all(
      [item, row].map(async (part) => (await part.boundingBox())!.height),
    );
    assert.ok(two < one * 1.5, `a long heading is ${two} px high, not ${one}`);
    const box = (await menu.boundingBox())!;
    assert.ok(box!.x >= 0 && box!.x + box!.width <= size.width);
    assert.ok(box!.y >= 0 && box!.y + box!.height <= size.height);
    await page.keyboard.press("Enter");
    await atTop(long);
    // Back returns to the place before the jump.
    await page.keyboard.press("Meta+BracketLeft");
    await atTop("Part 11");
    // Esc closes the menu alone.
    await button.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "detached" });
    assert.ok(await focused(button));
    assert.equal(await dialog.count(), 1);
    // One key opens it from the document, which has the keys again after Esc.
    await heading("Part 11").evaluate((node) => node.scrollIntoView());
    await body.focus();
    await page.keyboard.press("c");
    await menu.waitFor();
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "detached" });
    assert.ok(await focused(body));
    await page.keyboard.press("c");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await atTop(long);
  }
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await page.setViewportSize(found!);
  console.log("Browser passed the headings of a long document");
}
