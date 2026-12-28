import type { Locator, Page } from "playwright-core";
import assert from "node:assert/strict";

// A link in a document opens another one over it, and Back returns to the
// same place. A link to a heading goes there, and so does Back.
export async function documentLinks(
  page: Page,
  origin: string,
  capture: (name: string) => Promise<unknown>,
) {
  const dialog = page.getByRole("dialog", { name: /^Preview/ });
  const heading = (name: string) =>
    dialog.getByRole("heading", { name, exact: true });
  const link = (name: string) =>
    dialog.getByRole("link", { name, exact: true });
  const back = dialog.getByRole("button", { name: /^Back/ });
  // Where a part of the document is on the screen, once it stays there.
  const place = async (part: Locator) => {
    let last;
    for (;;) {
      const now = Math.round((await part.boundingBox())!.y);
      if (now === last) return now;
      last = now;
      await page.waitForTimeout(120);
    }
  };
  const near = (now: number, then: number, what: string) =>
    assert.ok(Math.abs(now - then) <= 1, `${what} at ${now}, not at ${then}`);
  const text = (about: string) =>
    Array.from({ length: 30 }, (_, at) => `Line ${at} is about ${about}.`).join(
      "\n\n",
    );
  // A drawing gets its height some time after the text around it.
  const drawing = "```mermaid\nflowchart TD\n  A --> B --> C --> D\n```";

  for (const [query, chord, key, label] of [
    ["?platform=mac", "Meta+Shift+R", "Meta+BracketLeft", "⌘["],
    ["", "Control+Shift+R", "Alt+ArrowLeft", "Alt+←"],
  ] as const) {
    await page.goto(origin + "/index.html" + query + "#tabs");
    await page.reload();
    const terminal = page.locator(
      '[data-pane="1"][data-focused=true] textarea:focus',
    );
    await terminal.waitFor({ state: "attached" });
    await page.evaluate(
      ([files, screen]) => {
        for (const [path, content] of files)
          window.canopyDesk.file(path, content);
        window.canopyFixture.reset(screen);
        window.canopyFixture.advance(25);
      },
      [
        [
          [
            "docs/plan.md",
            `# Plan\n\n[Risks](#risks--costs) [Nowhere](#nowhere)\n\n${drawing}\n\n${text("the plan")}\n\n` +
              "Read [the design](design.md), [its limits](design.md#limits-1), " +
              "`docs/notes.md:3`, `beside.md`, `src/main.rs` and [the source](../src/main.rs).\n\n" +
              "The notes are in **docs/notes.md**, not in docs/*.md or …/old.md.\n\n" +
              `${text("the work")}\n\n## Risks & costs\n\n${text("the risks")}\n`,
          ],
          [
            "docs/design.md",
            `# Design\n\n${drawing}\n\n## Limits\n\n${text("the old limits")}\n\n## Limits\n\n${text("the new limits")}\n\nPart of [the plan](plan.md).\n`,
          ],
          ["docs/notes.md", "# Notes\n"],
          ["docs/beside.md", "# Beside\n"],
        ],
        "The plan is in `docs/plan.md`.\r\n",
      ] as const,
    );
    await page.locator(".xterm-rows").filter({ hasText: "plan.md" }).waitFor();
    await page.keyboard.press(chord);
    // An agent names the file that it wrote in code. Nothing is behind the
    // first document.
    assert.equal(await back.count(), 0);
    await link("docs/plan.md").click();
    await heading("Plan").waitFor();
    assert.equal(await dialog.count(), 1);
    const says = async (button: Locator) =>
      (await button.innerText()).replace(/\s+/g, " ").trim();
    const close = dialog.getByRole("button", { name: /^Close/ });
    // Escape goes back here, so its name is on that button and not on Close.
    assert.equal(await says(back), "Back Esc");
    assert.equal(await says(close), "Close");
    assert.equal(await back.getAttribute("title"), `Back (${label})`);

    // The header of a small window has room for the name of the file, and a
    // screen reader hears what the dialog is too.
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: 640, height: 480 });
    const name = dialog.locator("h2 small");
    assert.deepEqual(
      await name.evaluate((name) => {
        const [text, title] = [name, name.closest("h2")].map((part) =>
          part!.getBoundingClientRect(),
        );
        return [
          (name as HTMLElement).innerText,
          text.right <= title.right + 1,
          text.left - title.left < 1,
        ];
      }),
      ["plan.md", true, true],
    );
    await page.getByRole("dialog", { name: "Preview plan.md" }).waitFor();
    // The name has the room of the key marks.
    assert.equal(await dialog.locator("header kbd:visible").count(), 0);
    await page.setViewportSize(size!);

    // A link to a heading of the same document goes there. Back returns.
    const start = await place(link("Risks"));
    await link("Risks").click();
    const top = (await dialog.getByRole("region").boundingBox())!.y;
    const risks = await place(heading("Risks & costs"));
    assert.ok(risks >= top && risks < top + 40, `heading at ${risks - top}`);
    assert.equal(await says(back), `Back ${label}`);
    await page.keyboard.press(key);
    near(await place(link("Risks")), start, "the link to the heading");

    // Another document opens at its top. Back finds the first one as it was.
    await link("the design").scrollIntoViewIfNeeded();
    const before = await place(link("the design"));
    await link("the design").click();
    await heading("Design").waitFor();
    await heading("Plan").waitFor({ state: "hidden" });
    if (capture) await capture("back");
    await link("the plan").click();
    await heading("Plan").waitFor();
    await back.click();
    await heading("Design").waitFor();
    assert.ok(await link("the plan").isVisible());
    await page.keyboard.press(key);
    await heading("Plan").waitFor();
    near(await place(link("the design")), before, "the link");
    // So it does after a link that the keyboard opened, and the link has the
    // keyboard again. This link names a heading, which stays at the top when
    // the drawing above it gets its height.
    await link("its limits").focus();
    await page.keyboard.press("Enter");
    const limits = heading("Limits").nth(1);
    await limits.waitFor();
    await dialog.locator(".md-diagram img").waitFor();
    const at = await place(limits);
    const edge = (await dialog.getByRole("region").boundingBox())!.y;
    assert.ok(at >= edge && at < edge + 40, `heading at ${at - edge}`);
    await page.keyboard.press(key);
    await heading("Plan").waitFor();
    near(await place(link("the design")), before, "the link");
    assert.ok(
      await link("its limits").evaluate((link) => link.matches(":focus")),
    );

    // Code that is a path opens, from the folder of the pane or else of the
    // document. Other code, and a link that Preview cannot follow, look like
    // the text around them.
    for (const [path, title] of [
      ["docs/notes.md:3", "Notes"],
      ["docs/notes.md", "Notes"],
      ["beside.md", "Beside"],
    ]) {
      await link(path).click();
      await heading(title).waitFor();
      await page.keyboard.press(key);
      await heading("Plan").waitFor();
    }
    assert.equal(await link("src/main.rs").count(), 0);
    // A path in the words is a link too, and one that names no file is not.
    assert.equal(await dialog.getByRole("link", { name: "*.md" }).count(), 0);
    assert.equal(await dialog.getByRole("link", { name: "old.md" }).count(), 0);

    // A file that takes long to read says so. A quick one shows no sign.
    const opening = dialog.getByText("Opening notes.md…");
    await page.evaluate(() => {
      window.signs = 0;
      new MutationObserver(() => {
        if (document.querySelector("[data-opening]")) window.signs++;
      }).observe(document.body, { childList: true, subtree: true });
    });
    await link("docs/notes.md").click();
    await heading("Notes").waitFor();
    await page.keyboard.press(key);
    await heading("Plan").waitFor();
    assert.equal(await page.evaluate(() => window.signs), 0);
    await page.evaluate(() => window.canopyDesk.hold("docs/notes.md"));
    await link("docs/notes.md").click();
    await opening.waitFor();
    await page.evaluate(() => window.canopyDesk.unhold("docs/notes.md"));
    await heading("Notes").waitFor();
    assert.equal(await opening.count(), 0);
    await page.keyboard.press(key);
    await heading("Plan").waitFor();
    assert.equal(await link("the source").count(), 0);

    // Escape goes back one file each time, and then closes the first document.
    const shut = async () => {
      await page.locator("dialog").first().waitFor({ state: "detached" });
      await terminal.waitFor({ state: "attached" });
      assert.equal(await page.locator("dialog").count(), 0);
    };
    await link("the design").scrollIntoViewIfNeeded();
    const reading = await place(link("the design"));
    await link("the design").click();
    await heading("Design").waitFor();
    await page.keyboard.press("Escape");
    await heading("Plan").waitFor();
    near(await place(link("the design")), reading, "the link");
    await link("Nowhere").click();
    await dialog
      .getByRole("alert")
      .filter({ hasText: 'This document has no heading "nowhere".' })
      .waitFor();
    await page.keyboard.press("Escape");
    await link("docs/plan.md").waitFor();
    assert.equal(await says(close), "Close Esc");
    await page.keyboard.press("Escape");
    await shut();

    // The same document opens where the person left it, also when a drawing
    // above that place comes late. Close leaves every file at once, and
    // another text opens at its top.
    const ask = async (about: string) => {
      const reply = `${drawing}\n\n${text(about)}`;
      await page.evaluate(
        ([reply, end]) => {
          window.canopyDesk.replies([{ agent: "claude", text: reply }]);
          window.canopyFixture.reset(end);
          window.canopyFixture.advance(25);
        },
        [reply, `⏺ ${reply.split("\n\n").slice(-12).join("\r\n")}\r\n\r\n❯ `],
      );
      await page
        .locator(".xterm-rows")
        .filter({ hasText: `29 is about ${about}.` })
        .waitFor();
      await page.keyboard.press(chord);
      await dialog.locator(".md-diagram img").waitFor();
    };
    const line = dialog.getByText("Line 20 is about the export.");
    await ask("the export");
    await line.evaluate((line) => line.scrollIntoView());
    const reached = await place(line);
    await page.keyboard.press("Escape");
    await shut();
    await page.keyboard.press(chord);
    await dialog.locator(".md-diagram img").waitFor();
    near(await place(line), reached, "the line");
    await close.click();
    await shut();
    await ask("the import");
    assert.equal(
      await dialog.getByRole("region").evaluate((node) => node.scrollTop),
      0,
    );
    await page.keyboard.press("Escape");
    await shut();
  }
  console.log("Browser passed links in a document, headings and Back");
}
