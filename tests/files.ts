import type { Page } from "playwright-core";
import { crc32, deflateSync } from "node:zlib";
import assert from "node:assert/strict";

// A PNG that does not compress: grey noise under a red band.
function noisePng(width: number, height: number) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const frame = Buffer.alloc(body.length + 8);
    frame.writeUInt32BE(data.length, 0);
    body.copy(frame, 4);
    frame.writeUInt32BE(crc32(body), body.length + 4);
    return frame;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = 1 + width * 3;
  const pixels = Buffer.alloc(row * height);
  let seed = 1;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width * 3; x++) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      seed >>>= 0;
      pixels[y * row + 1 + x] = y < 20 ? (x % 3 ? 0 : 255) : 60 + (seed % 120);
    }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// A path to a document or an image in the output opens in Preview when the
// person clicks it with the platform's command key held.
export async function files(
  page: Page,
  origin: string,
  capture: (name: string) => Promise<unknown>,
) {
  const dialog = page.getByRole("dialog", { name: /^Preview/ });
  const read = () => page.evaluate(() => window.canopyDesk.read());
  const focused = () =>
    page
      .locator('[data-pane="1"][data-focused=true] textarea:focus')
      .waitFor({ state: "attached" });
  const centre = (needle: string) =>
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
    }, needle);
  const click = async (needle: string, modifier?: string) => {
    const { x, y } = (await centre(needle))!;
    await page.mouse.move(x - 4, y);
    await page.mouse.move(x, y);
    await page.locator(".xterm-cursor-pointer").waitFor();
    if (modifier) await page.keyboard.down(modifier);
    await page.mouse.click(x, y);
    if (modifier) await page.keyboard.up(modifier);
  };
  // Escape goes back from a file that a link opened, and then closes.
  const close = async () => {
    for (let open = await page.locator("dialog").count(); open; open--)
      await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await focused();
  };
  // One red pixel.
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

  for (const [query, modifier] of [
    ["", "Control"],
    ["?platform=mac", "Meta"],
  ] as const) {
    await page.goto(origin + "/index.html" + query + "#tabs");
    await page.reload();
    await focused();
    await page.evaluate(() => {
      window.copied = undefined;
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => void (window.copied = text),
          write: async ([item]: ClipboardItem[]) => {
            const blob = await item.getType("image/png");
            const { width, height } = await createImageBitmap(blob);
            window.copied = `${blob.type} ${width}x${height}`;
          },
        },
      });
    });
    await page.evaluate((png) => {
      const desk = window.canopyDesk;
      desk.file(
        "docs/plan.md",
        "# Release plan\n\n- [x] Build\n- [ ] Ship\n\n```sh\nnpm test\n```\n",
      );
      desk.file("flow.mmd", "flowchart LR\n  A[Plan] --> B[Ship]\n");
      desk.file("deep.md", ">".repeat(5000) + " the last word\n");
      desk.file("nested.md", ">".repeat(300) + " the last word\n");
      desk.file(
        "lists.md",
        Array.from(
          { length: 12 },
          (_, level) => "  ".repeat(level) + "- level " + level,
        ).join("\n") + "\n",
      );
      desk.file("out/chart.png", png, true);
      desk.file(
        "report/trend.svg",
        `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="160" viewBox="0 0 320 160">
          <rect width="320" height="160" rx="8" fill="#1c1f25"/>
          <path d="M20 130 L80 96 L140 104 L200 58 L260 66 L300 24" fill="none" stroke="#83d4ac" stroke-width="4"/>
          <path d="M20 140 H300" stroke="#525a68"/>
          <text x="20" y="28" fill="#c2cad6" font-family="sans-serif" font-size="14">Tests passed per week</text>
        </svg>`,
      );
      window.canopyFixture.output(
        "\r\nWrote docs/plan.md, flow.mmd and out/chart.png. Not gone.md\r\n" +
          "Chart saved to report/trend.svg and notes to deep.md nested.md lists.md\r\n",
      );
      window.canopyFixture.advance(25);
    }, png);
    await page.locator(".xterm-rows").filter({ hasText: "plan.md" }).waitFor();

    // A plain click reads nothing.
    await click("docs/plan.md");
    assert.match(
      (await page.locator("main").getAttribute("title"))!,
      /-click to open in Preview$/,
    );
    assert.deepEqual(await read(), []);

    // A Markdown file shows as a document.
    await click("docs/plan.md", modifier);
    await dialog.getByRole("heading", { name: "Release plan" }).waitFor();
    assert.deepEqual(await read(), ["1 docs/plan.md"]);
    // This host is a Mac, where Control-click also opens the pane menu.
    // The Windows keys are checked up to here.
    if (modifier === "Control") continue;
    assert.equal(await dialog.locator("h2 small").innerText(), "plan.md");
    assert.equal(await dialog.locator("pre code").innerText(), "npm test");
    // The pointer goes to the document and comes back to the cell that it
    // left. The same link opens again.
    await dialog.getByRole("button", { name: "Copy Markdown" }).hover();
    await close();
    const { x, y } = (await centre("docs/plan.md"))!;
    await page.mouse.move(x, y);
    await page.keyboard.down(modifier);
    await page.mouse.down();
    await page.mouse.up();
    await page.keyboard.up(modifier);
    await dialog.getByRole("heading", { name: "Release plan" }).waitFor();
    await close();

    // A Mermaid file shows as a drawing, with its source to copy.
    await click("flow.mmd", modifier);
    const drawing = dialog.locator(".picture-stage img");
    await drawing.waitFor();
    assert.match((await drawing.getAttribute("src"))!, /^blob:/);
    await dialog.getByRole("button", { name: "Copy source" }).first().waitFor();
    await close();

    // An image copies as a PNG.
    await click("out/chart.png", modifier);
    const image = dialog.locator(".picture-stage img");
    await image.waitFor();
    await page.waitForFunction(
      () =>
        (document.querySelector(".picture-stage img") as HTMLImageElement)!
          .naturalWidth === 1,
    );
    assert.match((await image.getAttribute("src"))!, /^blob:/);
    assert.equal(await image.getAttribute("alt"), "chart.png");
    await dialog.getByRole("button", { name: "Copy image" }).click();
    await dialog.getByRole("button", { name: "Copied" }).waitFor();
    assert.equal(await page.evaluate(() => window.copied), "image/png 1x1");
    await close();

    // A vector image is drawn to a PNG for the clipboard.
    await click("report/trend.svg", modifier);
    await page.waitForFunction(
      () =>
        (document.querySelector(".picture-stage img") as HTMLImageElement)
          ?.naturalWidth === 320,
    );
    await page.evaluate(() => (window.copied = undefined));
    await page.keyboard.press(modifier + "+c");
    await dialog.getByRole("button", { name: "Copied" }).waitFor();
    assert.equal(await page.evaluate(() => window.copied), "image/png 320x160");
    if (capture) await capture("files");
    await close();

    // A file that cannot be read says so and opens nothing.
    await click("gone.md", modifier);
    await page
      .getByRole("alert")
      .filter({ hasText: "Could not open gone.md" })
      .waitFor();
    assert.equal(await dialog.count(), 0);

    // A file of a type that Preview does not open looks like text, and a press
    // on it says so. So does a file that a program linked.
    await page.evaluate(() => {
      window.canopyFixture.output(
        "\r\nEdited src/reader.ts and \x1b]8;;file:///code/app/run.py\x1b\\[Runner]\x1b]8;;\x1b\\\r\n",
      );
      window.canopyFixture.advance(25);
    });
    await page.locator(".xterm-rows").filter({ hasText: "Runner" }).waitFor();
    for (const [needle, type, cursor, path] of [
      ["src/reader.ts", ".ts", 0, "src/reader.ts"],
      ["[Runner]", ".py", 1, "/code/app/run.py"],
    ] as const) {
      const { x, y } = (await centre(needle))!;
      await page.mouse.move(x - 4, y);
      await page.mouse.move(x, y);
      await page.keyboard.down(modifier);
      await page.mouse.click(x, y);
      await page.keyboard.up(modifier);
      await page
        .getByRole("alert")
        .getByText(
          `Preview does not open ${type} files. Copy the path to open it in another app.`,
        )
        .waitFor();
      assert.equal(await page.locator(".xterm-cursor-pointer").count(), cursor);
      assert.equal(await dialog.count(), 0);
      // Its menu has the path, and no Preview that would not open it.
      await page.mouse.click(x, y, { button: "right" });
      const menu = page.getByRole("menu", { name: "Pane actions" });
      await menu
        .getByRole("menuitem", { name: "Copy path", exact: true })
        .waitFor();
      assert.equal(await menu.getByText("Open in Preview").count(), 0);
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });
      // The message has the button that it asks for.
      await page
        .locator("footer")
        .getByRole("button", { name: "Copy path", exact: true })
        .click();
      await page.waitForFunction(
        (path: string) => window.copied === path,
        path,
      );
      await page
        .locator(".xterm textarea:focus")
        .waitFor({ state: "attached" });
    }

    // A path that folds over two rows is one link, from either row.
    await page.evaluate(() => {
      const { cols } = window.canopyFixture
        .inspect()
        .requests.findLast((request) => request.kind === "resize")!;
      window.canopyDesk.file("folded/notes.md", "# Folded\n");
      window.canopyFixture.output(
        "\r\n" + "#".repeat(cols - 10) + " folded/notes.md\r\n",
      );
      window.canopyFixture.advance(25);
    });
    await page.locator(".xterm-rows").filter({ hasText: "tes.md" }).waitFor();
    await click("tes.md", modifier);
    await dialog.getByRole("heading", { name: "Folded" }).waitFor();
    assert.equal((await read()).at(-1), "1 folded/notes.md");
    await close();

    // Text that nests too deep to lay out shows as it was written.
    await click("deep.md", modifier);
    await dialog.locator("pre.md-plain").waitFor();
    assert.match(
      (await dialog.locator("pre.md-plain").innerText()).trim(),
      /^>{5000} the last word$/,
    );
    await close();
    // So does text that an engine can lay out, but that nests too deep to
    // read: each level moves the text to the right, and out of the dialog.
    await click("nested.md", modifier);
    await dialog.locator("pre.md-plain").waitFor();
    assert.match(
      (await dialog.locator("pre.md-plain").innerText()).trim(),
      /^>{300} the last word$/,
    );
    assert.equal(await dialog.locator("blockquote").count(), 0);
    await close();
    // A list of twelve levels is one that a person writes. It is a list.
    await click("lists.md", modifier);
    await dialog.getByText("level 11").waitFor();
    assert.equal(await dialog.locator("ul").count(), 12);
    await close();

    // An @ before a path can be a part of the name of a folder, or the
    // mark of a mention. The file with the @ opens if there is one, and
    // the file without it if not.
    await page.evaluate(() => {
      window.canopyDesk.file("@app/notes.md", "# Scoped notes\n");
      window.canopyFixture.output(
        "\r\nSee @app/notes.md and @docs/plan.md\r\n",
      );
      window.canopyFixture.advance(25);
    });
    await page.locator(".xterm-rows").filter({ hasText: "@app" }).waitFor();
    await click("@app/notes.md", modifier);
    await dialog.getByRole("heading", { name: "Scoped notes" }).waitFor();
    await close();
    await click("@docs/plan.md", modifier);
    await dialog.getByRole("heading", { name: "Release plan" }).waitFor();
    assert.equal(await dialog.locator("h2 small").innerText(), "plan.md");
    await close();

    // The front matter of a document is no heading. Its text shows, and the
    // copy is the file as it is.
    const skill =
      "---\nname: deploy\ndescription: Use this skill when the user asks to " +
      "deploy the app to staging or production, or to roll it back.\n---\n\n" +
      "# Deploy\n\nText.\n";
    await page.evaluate((skill) => {
      const desk = window.canopyDesk;
      desk.file("SKILL.md", skill);
      // What "echo text > old.md" writes in Windows PowerShell 5.1.
      const text = "\ufeff# Gr\u00fc\u00dfe\r\n";
      const units = Uint16Array.from(text, (unit) => unit.charCodeAt(0));
      desk.file(
        "old.md",
        btoa(String.fromCharCode(...new Uint8Array(units.buffer))),
        true,
      );
      desk.file("bad.png", "<html>404 not found</html>");
      desk.file("bad.md", "# Sales\n\n![Chart of sales](bad.png)\n");
      desk.file(
        "box.svg",
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 200"><rect width="800" height="200" fill="red"/></svg>',
      );
      window.canopyFixture.output(
        "\r\nWrote SKILL.md, old.md, bad.png, bad.md and box.svg\r\n",
      );
      window.canopyFixture.advance(25);
    }, skill);
    await page.locator(".xterm-rows").filter({ hasText: "box.svg" }).waitFor();
    await click("SKILL.md", modifier);
    await dialog
      .getByRole("heading", { name: "Deploy", exact: true })
      .waitFor();
    assert.deepEqual(
      await dialog
        .locator(".preview-body")
        .getByRole("heading")
        .allInnerTexts(),
      ["Deploy"],
    );
    const matter = dialog.locator("pre").filter({ hasText: "name: deploy" });
    assert.match(
      await matter.innerText(),
      /^name: deploy\ndescription: Use .*$/,
    );
    // A long description folds, so that all of it can be read.
    assert.ok(
      await matter.evaluate((pre) => pre.scrollWidth <= pre.clientWidth),
    );
    await dialog.getByRole("button", { name: "Copy Markdown" }).click();
    await page.waitForFunction((skill) => window.copied === skill, skill);
    await close();

    // A UTF-16 file reads as text.
    await click("old.md", modifier);
    await dialog.getByRole("heading", { name: "Gr\u00fc\u00dfe" }).waitFor();
    await close();

    // A file that is no image says so, alone and in a document, and there is
    // nothing to copy.
    await click("bad.png", modifier);
    await dialog
      .getByRole("alert")
      .filter({
        hasText:
          "Could not show bad.png. The file is damaged or is not an image. Ask the agent to make it again.",
      })
      .waitFor();
    assert.equal(await dialog.locator("img").count(), 0);
    assert.equal(
      await dialog.getByRole("button", { name: "Copy image" }).count(),
      0,
    );
    await close();
    await click("bad.md", modifier);
    await dialog.getByText("Could not show bad.png").waitFor();
    await dialog.getByText("Image: Chart of sales").waitFor();
    // A link to it would only fail again.
    assert.equal(await dialog.getByRole("link").count(), 0);
    assert.equal(await dialog.locator("img").count(), 0);
    await close();

    // A vector image with no size of its own is not small, in the dialog or
    // as a copy.
    await click("box.svg", modifier);
    await image.waitFor();
    await page.waitForFunction(
      () =>
        (document.querySelector(".picture-stage img") as HTMLImageElement)!
          .width > 600,
    );
    await page.evaluate(() => (window.copied = undefined));
    await dialog.getByRole("button", { name: "Copy image" }).click();
    await dialog.getByRole("button", { name: "Copied" }).waitFor();
    assert.equal(await page.evaluate(() => window.copied), "image/png 800x200");
    await close();

    // A document shows the images that it names. A path that is not whole
    // starts at the folder of the document. An image that is not there,
    // and one on the web, stay as their names.
    await page.evaluate((png) => {
      const desk = window.canopyDesk;
      desk.file("docs/img/red.png", png, true);
      desk.file(
        "docs/report.md",
        "# Report\n\n![Red](img/red.png) ![Again](img/red.png)\n\n" +
          "![Gone](img/gone.png). ![Logo](https://example.com/logo.png)\n\n" +
          "See the [Plan](plan.md#ship) and the [Source](../src/main.rs).\n\n" +
          "[Lost](lost.md) [Step](plan.md:3)\n\n" +
          "It is in `src/export/stream.ts:12`, and out/rows.csv has the rows.\n",
      );
      window.canopyFixture.output("\r\nReport in docs/report.md\r\n");
      window.canopyFixture.advance(25);
    }, png);
    await page
      .locator(".xterm-rows")
      .filter({ hasText: "report.md" })
      .waitFor();
    const before = (await read()).length;
    await click("docs/report.md", modifier);
    await dialog
      .getByRole("heading", { name: "Report", exact: true })
      .waitFor();
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll(".preview img.md-image")].filter(
          (image) => (image as HTMLImageElement).naturalWidth === 1,
        ).length === 2,
    );
    const shown = dialog.locator("img.md-image");
    assert.deepEqual(
      await shown.evaluateAll((all) =>
        all.map((image) => (image as HTMLImageElement).alt),
      ),
      ["Red", "Again"],
    );
    assert.match((await shown.first().getAttribute("src"))!, /^blob:/);
    await dialog.getByText("Image: Gone").waitFor();
    // Each says why.
    await dialog
      .getByText("Could not show gone.png. It is not in /code/app/docs/img.")
      .waitFor();
    await dialog
      .getByText("Ask the agent where it is.", { exact: false })
      .waitFor();
    // The text goes on after it with one full stop. The name is no link: the
    // file would be missing there too.
    assert.doesNotMatch(
      await dialog.locator(".preview-body").innerText(),
      /\.\./,
    );
    assert.equal(await dialog.getByRole("link", { name: "Gone" }).count(), 0);
    await dialog.getByText("Image: Logo").waitFor();
    await dialog.getByText("(not loaded from the web)").waitFor();
    // Each file is read one time, and the web address is not read.
    assert.deepEqual((await read()).slice(before).sort(), [
      "1 docs/img/gone.png",
      "1 docs/img/red.png",
      "1 docs/report.md",
    ]);
    // A link to another document opens it in the same dialog. A link to
    // a file that Preview does not show stays as text.
    await dialog.getByText("Source", { exact: true }).waitFor();
    assert.equal(await dialog.getByRole("link", { name: "Source" }).count(), 0);
    // A press on it says why, in the words of the terminal. So does a press on
    // a path, and one beside a path does not.
    const elsewhere = (type: string, end: string) =>
      dialog
        .getByRole("alert")
        .getByText(
          `Preview does not open ${type} files. Copy the path to open it in another app${end}`,
          { exact: true },
        );
    const pathLine = dialog.getByText("It is in", { exact: false });
    await dialog.getByText("Source", { exact: true }).click();
    // A person sees that it is a link. Its path works from the folder of the
    // pane, and not from the one of the document.
    assert.equal(
      await dialog
        .getByText("Source", { exact: true })
        .evaluate((link) => getComputedStyle(link).textDecorationStyle),
      "dotted",
    );
    await elsewhere(".rs", ": src/main.rs").waitFor();
    await dialog.getByRole("button", { name: "Copy path" }).click();
    const copied = dialog.getByRole("button", { name: "Copied" });
    await copied.waitFor();
    assert.equal(await page.evaluate(() => window.copied), "src/main.rs");
    // It worked, so it is not in the colour of the failure around it.
    const colour = (node: Element) => getComputedStyle(node).color;
    assert.notEqual(
      await copied.evaluate(colour),
      await dialog.getByRole("alert").evaluate(colour),
    );
    await pathLine.locator("code").click();
    await elsewhere(".ts", ".").waitFor();
    // The path is one press away, and the keyboard stays with the document.
    await dialog.getByRole("button", { name: "Copy path" }).click();
    await dialog.getByRole("button", { name: "Copied" }).waitFor();
    assert.equal(
      await page.evaluate(() => window.copied),
      "src/export/stream.ts",
    );
    assert.ok(
      await dialog
        .getByRole("region")
        .evaluate((node) => node === document.activeElement),
    );
    const words = await pathLine.evaluate((line) => {
      const text = line.lastChild;
      const range = document.createRange();
      range.setStart(text!, (text as Text).data.indexOf("out/"));
      range.setEnd(text!, (text as Text).data.indexOf(" has"));
      const { x, y, width, height } = range.getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2 };
    });
    await page.mouse.click(words.x, words.y);
    await elsewhere(".csv", ".").waitFor();
    await dialog.getByRole("link", { name: "Lost" }).click();
    await dialog.getByText("Could not open lost.md").waitFor();
    await pathLine.click({ position: { x: 4, y: 8 } });
    await dialog.getByRole("heading", { name: "Report", exact: true }).click();
    assert.equal(await dialog.getByText("Preview does not open").count(), 0);
    // A linked file that arrives after Preview closed does not open it
    // again.
    await page.evaluate(() => window.canopyDesk.hold("docs/plan.md"));
    await dialog.getByRole("link", { name: "Plan" }).click();
    await page.waitForFunction(
      () => window.canopyDesk.read().at(-1) === "1 docs/plan.md",
    );
    await close();
    await page.evaluate(async () => {
      window.canopyDesk.unhold("docs/plan.md");
      // Two frames: time for a wrong dialog to open.
      for (let frame = 0; frame < 2; frame++)
        await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    assert.equal(await dialog.count(), 0);
    // The terminal looks for a link again when the pointer comes from
    // another cell.
    await page.mouse.move(40, 300);
    await click("docs/report.md", modifier);
    await dialog
      .getByRole("heading", { name: "Report", exact: true })
      .waitFor();
    // A linked file that cannot be read says why, and the document stays.
    await dialog.getByRole("link", { name: "Lost" }).click();
    await dialog
      .getByRole("alert")
      .filter({
        hasText: "Could not open lost.md. It is not in /code/app/docs.",
      })
      .waitFor();
    await dialog
      .getByRole("heading", { name: "Report", exact: true })
      .waitFor();
    await dialog.getByRole("link", { name: "Plan" }).click();
    await dialog.getByRole("heading", { name: "Release plan" }).waitFor();
    assert.equal(await dialog.locator("h2 small").innerText(), "plan.md");
    assert.equal((await read()).at(-1), "1 docs/plan.md");
    assert.equal(await dialog.getByRole("alert").count(), 0);
    await close();

    // The message lies over a long document, and moves none of its text. A
    // click beside the document leaves the keys with it. Only the first 24
    // images show, and the next one says so.
    await page.evaluate((png) => {
      // The time that a message stays ends when the scenario says so.
      const start = window.setTimeout;
      (window as Window).setTimeout = (run, ms, ...rest) => {
        if (ms !== 8000) return start(run, ms, ...rest);
        window.endMessage = run as () => void;
        return 0;
      };
      const row = (word: string) => `|${` ${word} |`.repeat(14)}\n`;
      const names = Array.from({ length: 25 }, (_, at) => `${at + 1}.png`);
      for (const name of names) window.canopyDesk.file(name, png, true);
      window.canopyDesk.file(
        "long.md",
        `# Long\n\n${"A line.\n\n".repeat(40)}[Lost](lost.md)\n\n` +
          "A line.\n\n".repeat(40) +
          row("Requests") +
          row("---") +
          row("1200") +
          "\n" +
          names.map((name) => `![${name}](${name})`).join(" ") +
          "\n\nThe end.\n",
      );
      window.canopyDesk.file("empty.mmd", "\n");
      window.canopyFixture.output("\r\nWrote long.md and empty.mmd\r\n");
      window.canopyFixture.advance(25);
    }, png);
    await page
      .locator(".xterm-rows")
      .filter({ hasText: "empty.mmd" })
      .waitFor();
    await click("long.md", modifier);
    await dialog
      .getByText("Could not show 25.png. Preview shows the first 24 images")
      .waitFor();
    await dialog.locator("img").nth(23).waitFor();
    const lost = dialog.getByRole("link", { name: "Lost" });
    await lost.scrollIntoViewIfNeeded();
    const spot = (await lost.boundingBox())!;
    await lost.click();
    await dialog.getByRole("alert").waitFor();
    assert.deepEqual(await lost.boundingBox(), spot);
    // Chrome can lose a key that comes while the last one still scrolls.
    const goes = async (key: string, there: (body: Element) => boolean) => {
      for (let n = 0; n < 60; n++) {
        if (n % 10 === 0) await page.keyboard.press(key);
        await page.waitForTimeout(50);
        if (await dialog.locator(".preview-body").evaluate(there)) return;
      }
      assert.fail(`${key} does not scroll the document`);
    };
    for (const [x, y] of [
      // The shade, and the title.
      [4, 4],
      await dialog
        .locator("h2")
        .boundingBox()
        .then((box) => [box!.x + 4, box!.y + 4]),
    ]) {
      await goes("Home", (body) => body.scrollTop === 0);
      await page.mouse.click(x, y);
      await goes(
        "End",
        (body) => body.scrollTop + body.clientHeight >= body.scrollHeight - 1,
      );
    }
    // The last line is above the message.
    const [end, message] = await Promise.all([
      dialog.getByText("The end.").boundingBox(),
      dialog.getByRole("alert").boundingBox(),
    ]);
    assert.ok(end!.y + end!.height <= message!.y + 1);
    // It is as wide as the document, also where a table makes that wide.
    const viewport = page.viewportSize()!;
    await page.setViewportSize({ ...viewport, width: 1120 }!);
    const [inside, whole] = await dialog
      .getByRole("alert")
      .evaluate((node) => [
        node.closest(".preview-body")!.clientWidth,
        (node as HTMLElement).offsetWidth,
      ]);
    assert.ok(Math.abs(whole - inside) <= 1, `${whole} of ${inside} px`);
    await page.setViewportSize(viewport!);
    // It goes away by itself.
    await page.evaluate(() => window.endMessage());
    await dialog.getByRole("alert").waitFor({ state: "detached" });
    await close();

    // A diagram file with nothing in it is an empty file.
    await click("empty.mmd", modifier);
    await dialog.getByText("This file is empty.").waitFor();
    await close();

    // A link can name a line of the file.
    await page.mouse.move(40, 300);
    await click("docs/report.md", modifier);
    await dialog.getByRole("link", { name: "Step" }).click();
    await dialog.getByRole("heading", { name: "Release plan" }).waitFor();
    await close();

    // A link opened with the keyboard takes its document away. The
    // keyboard stays in the dialog, so the arrow keys scroll the new one.
    await page.mouse.move(40, 300);
    await click("docs/report.md", modifier);
    await dialog.getByRole("link", { name: "Plan" }).focus();
    await page.keyboard.press("Enter");
    await dialog.getByRole("heading", { name: "Release plan" }).waitFor();
    assert.equal(
      await page.evaluate(() => document.activeElement!.className),
      "preview-body",
    );
    await close();

    // The file of the last click shows. One that arrives after it does not
    // take its place.
    await page.evaluate(() => {
      window.canopyDesk.file("slow.md", "# Slow\n");
      window.canopyDesk.file("fast.md", "# Fast\n");
      window.canopyDesk.hold("slow.md");
      window.canopyDesk.hold("fast.md");
      window.canopyFixture.output("\r\nWrote slow.md and fast.md\r\n");
      window.canopyFixture.advance(25);
    });
    await page.locator(".xterm-rows").filter({ hasText: "fast.md" }).waitFor();
    for (const first of ["slow.md", "fast.md"]) {
      await page.mouse.move(40, 300);
      await click("slow.md", modifier);
      await page.mouse.move(40, 300);
      await click("fast.md", modifier);
      // The footer says so while the file takes long to read.
      const footer = page.locator("footer");
      await footer.getByText("Opening fast.md…").waitFor();
      await page.evaluate(
        async (paths) => {
          for (const path of paths) {
            window.canopyDesk.unhold(path);
            // Two frames: time for a wrong document to show.
            for (let frame = 0; frame < 2; frame++)
              await new Promise((resolve) => requestAnimationFrame(resolve));
          }
        },
        [first, first === "slow.md" ? "fast.md" : "slow.md"],
      );
      assert.deepEqual(await dialog.getByRole("heading").allTextContents(), [
        "Preview fast.md",
        "Fast",
      ]);
      await close();
      assert.equal(await footer.getByText("Opening").count(), 0);
      await page.evaluate(() => {
        window.canopyDesk.hold("slow.md");
        window.canopyDesk.hold("fast.md");
      });
    }

    // Text from the screen shows its images too, from the folder of the
    // pane.
    await page.evaluate(() => {
      window.canopyFixture.output("\r\n![Chart](out/chart.png)\r\n");
      window.canopyFixture.advance(25);
    });
    await page.locator(".xterm-rows").filter({ hasText: "![Chart]" }).waitFor();
    await page.keyboard.press("Meta+Shift+R");
    await page.waitForFunction(
      () =>
        (
          document.querySelector(
            '.preview img.md-image[alt="Chart"]',
          ) as HTMLImageElement
        )?.naturalWidth === 1,
    );
    assert.equal((await read()).at(-1), "1 out/chart.png");
    await close();

    // A program draws a picture in the pane with the inline image sequence
    // of iTerm2, or as a sixel image. A reset takes the picture away.
    const say = (text: string) =>
      page.evaluate((text) => {
        window.canopyFixture.output(text);
        window.canopyFixture.advance(25);
      }, text);
    const red = (shown: boolean) =>
      page.waitForFunction((shown) => {
        const layer = document.querySelector("canvas.xterm-image-layer");
        if (!(layer as HTMLCanvasElement)?.width) return !shown;
        const { data } = (layer as HTMLCanvasElement)
          .getContext("2d")!
          .getImageData(
            0,
            0,
            (layer as HTMLCanvasElement).width,
            (layer as HTMLCanvasElement).height,
          );
        for (let at = 0; at < data.length; at += 4)
          if (data[at] > 200 && data[at + 1] < 50 && data[at + 3] === 255)
            return shown;
        return !shown;
      }, shown);
    await red(false);
    await say(
      `\x1b]1337;File=inline=1;size=${atob(png).length};width=4;height=2;preserveAspectRatio=0:${png}\x07`,
    );
    await red(true);
    await say("\x1bc");
    await red(false);
    // The size of the file is optional in the sequence. A program that
    // leaves it out, as a short script does, still gets its picture.
    await say(
      `\x1b]1337;File=inline=1;width=4;height=2;preserveAspectRatio=0:${png}\x07`,
    );
    await red(true);
    // So does one whose header ends with a semicolon.
    await say("\x1bc");
    await red(false);
    await say(
      `\x1b]1337;File=inline=1;width=4;height=2;preserveAspectRatio=0;:${png}\x07`,
    );
    await red(true);
    await say("\x1bc");
    await red(false);
    // A picture of the size of a screen capture: 300 KB.
    const large = noisePng(400, 300).toString("base64");
    assert.ok(large.length > 300_000);
    await say(
      `\x1b]1337;File=inline=1;size=${atob(large).length}:${large}\x07`,
    );
    await red(true);
    // The imgcat of iTerm2 sends a picture in parts of 200 characters. It
    // takes the same cells as the picture in one sequence.
    const parts = (args: string, data: string) =>
      `\x1b]1337;MultipartFile=${args}\x07` +
      data.replace(/.{1,200}/g, "\x1b]1337;FilePart=$&\x07") +
      "\x1b]1337;FileEnd\x07";
    const place = async (text: string) => {
      await say("\x1bc");
      await red(false);
      await say("ab" + text + "end");
      await red(true);
      await page.locator(".xterm-rows").filter({ hasText: "end" }).waitFor();
      return page.evaluate(() => [
        (document.querySelector(
          "canvas.xterm-image-layer",
        ) as HTMLCanvasElement)!.toDataURL(),
        [...document.querySelectorAll(".xterm-rows > div")].map(
          (row) => row.textContent,
        ),
      ]);
    };
    for (const [args, data] of [
      ["width=4;height=2;preserveAspectRatio=0", png],
      ["width=6;height=1;preserveAspectRatio=1", png],
      ["width=30px;height=50%;preserveAspectRatio=0", png],
      ["name=YS5wbmc=", large],
    ])
      for (const size of ["", `;size=${atob(data).length}`]) {
        const whole = `inline=1${size};${args}`;
        assert.deepEqual(
          await place(parts(whole, data)),
          await place(`\x1b]1337;File=${whole}:${data}\x07`),
          whole,
        );
      }
    // The parts come in two writes that split them at any character.
    const small = parts("inline=1;width=4;height=2", png);
    for (let at = 1; at < small.length; at += 7) {
      await say("\x1bc");
      await red(false);
      await say(small.slice(0, at));
      await say(small.slice(at));
      await red(true);
    }
    // A picture that is not for the screen, one that lost a part and parts
    // that no picture began show nothing. The next picture shows.
    await say("\x1bc");
    await red(false);
    const sized = `inline=1;size=${atob(large).length}`;
    for (const text of [
      parts("inline=0;width=4", png),
      parts("width=4", png),
      parts(sized, large).replace(/\x1b]1337;FilePart=[^\x07]*\x07/, ""),
      parts("inline=1", png).replace(/^[^\x07]*\x07/, ""),
    ])
      await say(text);
    await say("after the pictures");
    await page
      .locator(".xterm-rows")
      .filter({ hasText: "after the pictures" })
      .waitFor();
    await red(false);
    await say(small);
    await red(true);
    await say("\x1bc");
    await red(false);
    await say('\x1bPq"1;1;12;12#0;2;100;0;0#0!12~-!12~\x1b\\');
    await red(true);
    // The picture is still there after a visit to another tab.
    await page.keyboard.press("Meta+t");
    await page.locator('[data-pane="2"][data-focused=true]').waitFor();
    await page.keyboard.press("Meta+1");
    await focused();
    await red(true);

    // A path that a program writes on the row that the pointer is on is a
    // link, also when the pointer stays on that row.
    await say("\x1bcWriting the plan");
    await page.locator(".xterm-rows").filter({ hasText: "the plan" }).waitFor();
    const resting = await centre("Writing");
    await page.mouse.move(resting!.x - 9, resting!.y);
    await page.mouse.move(resting!.x, resting!.y);
    await say(" to docs/plan.md");
    await page.locator(".xterm-rows").filter({ hasText: "plan.md" }).waitFor();
    await click("docs/plan.md", modifier);
    await dialog.getByRole("heading", { name: "Release plan" }).waitFor();
    await close();
    // So is the path under a pointer that rests while the pane gets another
    // size.
    const under = await centre("docs/plan.md");
    await page.mouse.move(under!.x - 9, under!.y);
    await page.mouse.move(under!.x, under!.y);
    await page.locator(".xterm-cursor-pointer").waitFor();
    const roomy = page.viewportSize()!;
    const sizes = () =>
      page.evaluate(
        () =>
          window.canopyFixture
            .inspect()
            .requests.filter((request) => request.kind === "resize").length,
      );
    const count = await sizes();
    await page.setViewportSize({ ...roomy, width: roomy!.width - 80 }!);
    while ((await sizes()) === count) await page.waitForTimeout(20);
    await page.locator(".xterm-cursor-pointer").waitFor();
    await page.keyboard.down(modifier);
    await page.mouse.click(under!.x, under!.y);
    await page.keyboard.up(modifier);
    await dialog.getByRole("heading", { name: "Release plan" }).waitFor();
    await close();
    await page.setViewportSize(roomy!);

    // The text of a link to an image opens the image in Preview.
    await say(
      "\x1b]8;;file:///pictures/2.png\x1b\\[Image #2]\x1b]8;;\x1b\\ " +
        "\x1b]8;;file:///bin/run.sh\x1b\\[Script]\x1b]8;;\x1b\\\r\n",
    );
    await page.evaluate(
      (png) => window.canopyDesk.file("/pictures/2.png", png, true),
      png,
    );
    await page.locator(".xterm-rows").filter({ hasText: "[Script]" }).waitFor();
    const reads = (await read()).length;
    await click("[Script]", modifier);
    // The space in a link is drawn as another character, so look past it.
    await click("#2]");
    assert.equal((await read()).length, reads);
    await click("#2]", modifier);
    await dialog.waitFor();
    assert.equal((await read()).at(-1), "1 /pictures/2.png");
    await close();

    // Codex names the computer in its links and reads the mouse. A click on
    // an image opens Preview, and Codex does not hear of it: its own panel
    // cannot draw the image.
    await page.evaluate(() => (window.canopyComputer = "Work-Mac"));
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="32"><rect width="64" height="32" fill="red"/></svg>',
    ).toString("base64");
    await page.evaluate(
      (svg) => window.canopyDesk.file("/pictures/dash.svg", svg, true),
      svg,
    );
    await say(
      "\x1bc\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h" +
        "\r\n".repeat(6) +
        "\x1b]8;;file://work-mac/pictures/2.png\x1b\\HeroLink\x1b]8;;\x1b\\ " +
        "\x1b]8;;file://work-mac/pictures/dash.svg\x1b\\DashLink\x1b]8;;\x1b\\ " +
        "\x1b]8;;file://work-mac/docs/plan.md\x1b\\PlanLink\x1b]8;;\x1b\\ " +
        "\x1b]8;;file://other/pictures/2.png\x1b\\FarLink\x1b]8;;\x1b\\\r\n",
    );
    await page.locator(".xterm-rows").filter({ hasText: "FarLink" }).waitFor();
    // The presses that the program heard of.
    const presses = () =>
      page.evaluate(
        () =>
          window.canopyFixture
            .inspect()
            .requests.filter(
              (request) =>
                request.kind === "input" &&
                /\x1b\[<(?:0|8|16);\d+;\d+M/.test(request.data),
            ).length,
      );
    const heard = await presses();
    for (const [needle, path, key] of [
      ["HeroLink", "/pictures/2.png"],
      ["DashLink", "/pictures/dash.svg"],
      ["DashLink", "/pictures/dash.svg", modifier],
    ] as const) {
      await click(needle, key);
      await dialog.locator("img").waitFor();
      assert.equal((await read()).at(-1), "1 " + path);
      await close();
      // The pointer did not leave the cell, and a click opens it again.
      const { x, y } = (await centre(needle))!;
      await page.mouse.move(x + 1, y);
      await page.mouse.click(x, y);
      await dialog.locator("img").waitFor();
      await close();
    }
    assert.equal(await presses(), heard);
    // Every other link is for the program.
    const opened = (await read()).length;
    for (const needle of ["PlanLink", "FarLink"]) await click(needle);
    await page.waitForTimeout(100);
    assert.equal(await presses(), heard + 2);
    assert.equal((await read()).length, opened);
    assert.equal(await dialog.count(), 0);
    await say("\x1bc");

    // Claude Code writes the marker of a pasted image with no link, and it
    // reads the mouse. It breaks a line at the space in the marker.
    if (modifier === "Meta") {
      await page.evaluate(() => {
        window.canopyDesk.paste(1, 7, "/pictures/2.png");
        window.canopyDesk.paste(1, 8, "/pictures/2.png");
      });
      await say(
        "\x1bc\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h" +
          // A message over the panes lies on the first rows.
          "\r\n".repeat(6) +
          "look at [Image #7] and [Image\r\n  #8] but [Image #9]\r\n",
      );
      await page.locator(".xterm-rows").filter({ hasText: "#9]" }).waitFor();
      const count = (await read()).length;
      await click("#7]");
      assert.equal((await read()).length, count);
      for (const part of ["#7]", "#8]"]) {
        await click(part, modifier);
        await dialog.waitFor();
        assert.equal((await read()).at(-1), "1 /pictures/2.png");
        await close();
      }
      assert.equal((await read()).length, count + 2);
      await click("#9]", modifier);
      await page
        .getByRole("alert")
        .filter({ hasText: "Could not find image 9" })
        .waitFor();
      await page.evaluate(() => window.canopyDesk.oldApp(true));
      await click("#7]", modifier);
      await page
        .getByRole("alert")
        .filter({ hasText: "Restart Canopy to open pasted images" })
        .waitFor();
      await page.evaluate(() => window.canopyDesk.oldApp(false));
      assert.equal(await dialog.count(), 0);
      await say("\x1bc");
    }

    // On a display with two device pixels for each point, the picture
    // layer has the device pixels and shows at the size of the screen. A
    // picture is as large on the screen as on a display with one.
    const size = page.viewportSize()!;
    const device = await page.context().newCDPSession(page);
    await device.send(
      "Emulation.setDeviceMetricsOverride",
      {
        ...size,
        deviceScaleFactor: 2,
        mobile: false,
      }!,
    );
    try {
      await page.reload();
      await focused();
      // The width and height of the red part of the layer, in device pixels.
      const redBox = async () =>
        (
          await page.waitForFunction(() => {
            const layer = document.querySelector("canvas.xterm-image-layer");
            if (!(layer as HTMLCanvasElement)?.width) return false;
            const { data } = (layer as HTMLCanvasElement)
              .getContext("2d")!
              .getImageData(
                0,
                0,
                (layer as HTMLCanvasElement).width,
                (layer as HTMLCanvasElement).height,
              );
            let left = (layer as HTMLCanvasElement).width;
            let top = (layer as HTMLCanvasElement).height;
            let right = -1;
            let bottom = -1;
            for (let at = 0; at < data.length; at += 4)
              if (data[at] > 200 && data[at + 1] < 50 && data[at + 3] > 200) {
                const x = (at / 4) % (layer as HTMLCanvasElement).width;
                const y = Math.floor(
                  at / 4 / (layer as HTMLCanvasElement).width,
                );
                left = Math.min(left, x);
                right = Math.max(right, x);
                top = Math.min(top, y);
                bottom = Math.max(bottom, y);
              }
            return right < 0 ? false : [right - left + 1, bottom - top + 1];
          })
        ).jsonValue();
      // Four cells wide: the picture is made that wide in device pixels.
      await say(
        `\x1b]1337;File=inline=1;size=${atob(png).length};width=4;height=2;preserveAspectRatio=0:${png}\x07`,
      );
      const [wide, high] = (await redBox()) as number[];
      const { cell, row, canvas, shown, screen } = await page.evaluate(() => {
        const layer = document.querySelector("canvas.xterm-image-layer");
        const screen = document.querySelector(".xterm-screen");
        return {
          cell: screen!.clientWidth / window.canopyFixture.inspect().cols,
          row: document
            .querySelector(".xterm-rows > div")!
            .getBoundingClientRect().height,
          canvas: (layer as HTMLCanvasElement)!.width,
          shown: layer!.getBoundingClientRect().width,
          screen: screen!.clientWidth,
        };
      });
      assert.equal(canvas, screen * 2);
      assert.equal(shown, screen);
      assert.ok(Math.abs(wide - 4 * cell * 2) <= 2, `${wide} of ${cell}`);
      assert.ok(Math.abs(high - 2 * row * 2) <= 2, `${high} of ${row}`);
      // Forty pixels wide, and twelve sixel pixels wide: each is that many
      // points on the screen, as on a display with one pixel for each.
      await say("\x1bc");
      await red(false);
      await say(
        `\x1b]1337;File=inline=1;size=${atob(png).length};width=40px;height=20px;preserveAspectRatio=0:${png}\x07`,
      );
      assert.deepEqual(await redBox(), [80, 40]);
      // No size: the one pixel of the file is one point.
      await say("\x1bc");
      await red(false);
      await say(`\x1b]1337;File=inline=1;size=${atob(png).length}:${png}\x07`);
      assert.deepEqual(await redBox(), [2, 2]);
      await say("\x1bc");
      await red(false);
      await say('\x1bPq"1;1;12;12#0;2;100;0;0#0!12~-!12~\x1b\\');
      assert.deepEqual(await redBox(), [24, 24]);
      // A program that asks for the size of the sixel area gets points.
      await say("\x1b[?2;1;0S");
      const answer = await page.waitForFunction(
        () =>
          window.canopyFixture
            .inspect()
            .requests.map((request) =>
              /^\x1b\[\?2;0;(\d+);\d+S$/.exec(
                ("data" in request && request.data) || "",
              ),
            )
            .find(Boolean)?.[1],
      );
      assert.equal(Number(await answer.jsonValue()), screen);
    } finally {
      await device.send("Emulation.clearDeviceMetricsOverride");
      await device.detach();
    }
  }
  console.log(
    "Browser passed Markdown, Mermaid and image files in Preview, and pictures in a pane",
  );
}
