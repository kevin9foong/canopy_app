import { crc32, deflateSync } from "node:zlib";
import assert from "node:assert/strict";

// A PNG that does not compress: grey noise under a red band.
function noisePng(width, height) {
  const chunk = (type, data) => {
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
export async function files(page, origin, capture) {
  const dialog = page.getByRole("dialog", { name: /^Preview/ });
  const read = () => page.evaluate(() => window.canopyDesk.read());
  const focused = () =>
    page
      .locator('[data-pane="1"][data-focused=true] textarea:focus')
      .waitFor({ state: "attached" });
  const centre = (needle) =>
    page.evaluate((needle) => {
      const walker = document.createTreeWalker(
        document.querySelector(".xterm-rows"),
        NodeFilter.SHOW_TEXT,
      );
      for (let node; (node = walker.nextNode());) {
        const at = node.data.indexOf(needle);
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + needle.length);
        const box = range.getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      }
    }, needle);
  const click = async (needle, modifier) => {
    const { x, y } = await centre(needle);
    await page.mouse.move(x - 4, y);
    await page.mouse.move(x, y);
    await page.locator(".xterm-cursor-pointer").waitFor();
    if (modifier) await page.keyboard.down(modifier);
    await page.mouse.click(x, y);
    if (modifier) await page.keyboard.up(modifier);
  };
  const close = async () => {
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
  ]) {
    await page.goto(origin + "/index.html" + query + "#tabs");
    await page.reload();
    await focused();
    await page.evaluate(() => {
      window.copied = undefined;
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text) => void (window.copied = text),
          write: async ([item]) => {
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
      await page.locator("main").getAttribute("title"),
      /-click to open link$/,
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
    const { x, y } = await centre("docs/plan.md");
    await page.mouse.move(x, y);
    await page.keyboard.down(modifier);
    await page.mouse.down();
    await page.mouse.up();
    await page.keyboard.up(modifier);
    await dialog.getByRole("heading", { name: "Release plan" }).waitFor();
    await close();

    // A Mermaid file shows as a drawing, with its source to copy.
    await click("flow.mmd", modifier);
    const drawing = dialog.locator(".md-diagram img");
    await drawing.waitFor();
    assert.match(await drawing.getAttribute("src"), /^blob:/);
    await dialog.getByRole("button", { name: "Copy source" }).first().waitFor();
    await close();

    // An image shows at its own size and copies as a PNG.
    await click("out/chart.png", modifier);
    const image = dialog.locator("img.preview-image");
    await image.waitFor();
    await page.waitForFunction(
      () => document.querySelector("img.preview-image").naturalWidth === 1,
    );
    assert.match(await image.getAttribute("src"), /^blob:/);
    assert.equal(await image.getAttribute("alt"), "chart.png");
    await dialog.getByRole("button", { name: "Copy image" }).click();
    await dialog.getByRole("button", { name: "Copied" }).waitFor();
    assert.equal(await page.evaluate(() => window.copied), "image/png 1x1");
    await close();

    // A vector image is drawn to a PNG for the clipboard.
    await click("report/trend.svg", modifier);
    await page.waitForFunction(
      () => document.querySelector("img.preview-image")?.naturalWidth === 320,
    );
    await page.evaluate(() => (window.copied = undefined));
    await dialog.getByRole("button", { name: "Copy image" }).click();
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

    // A path that folds over two rows is one link, from either row.
    await page.evaluate(() => {
      const { cols } = window.canopyFixture
        .inspect()
        .requests.findLast((request) => request.kind === "resize");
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
      .filter({ hasText: "Could not show bad.png" })
      .waitFor();
    assert.equal(await dialog.locator("img").count(), 0);
    assert.ok(
      await dialog.getByRole("button", { name: "Copy image" }).isDisabled(),
    );
    await close();
    await click("bad.md", modifier);
    await dialog.getByText("Could not show bad.png").waitFor();
    await dialog.getByText("Image: Chart of sales").waitFor();
    assert.equal(await dialog.locator("img").count(), 0);
    await close();

    // A vector image with no size of its own copies as large as it shows.
    await click("box.svg", modifier);
    await image.waitFor();
    const { width, height } = await image.evaluate((img) =>
      img.decode().then(() => ({ width: img.width, height: img.height })),
    );
    assert.ok(width > 600, `shown ${width} pixels wide`);
    await page.evaluate(() => (window.copied = undefined));
    await dialog.getByRole("button", { name: "Copy image" }).click();
    await dialog.getByRole("button", { name: "Copied" }).waitFor();
    assert.equal(
      await page.evaluate(() => window.copied),
      `image/png ${width}x${height}`,
    );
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
          "![Gone](img/gone.png) ![Logo](https://example.com/logo.png)\n\n" +
          "See the [Plan](plan.md#ship) and the [Source](../src/main.rs).\n\n" +
          "[Lost](lost.md) [Step](plan.md:3)\n",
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
          (image) => image.naturalWidth === 1,
        ).length === 2,
    );
    const shown = dialog.locator("img.md-image");
    assert.deepEqual(
      await shown.evaluateAll((all) => all.map((image) => image.alt)),
      ["Red", "Again"],
    );
    assert.match(await shown.first().getAttribute("src"), /^blob:/);
    await dialog.getByText("Image: Gone").waitFor();
    await dialog.getByText("Could not show gone.png").waitFor();
    await dialog.getByText("Image: Logo").waitFor();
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
    // A linked file that cannot be read says so, and the document stays.
    await dialog.getByRole("link", { name: "Lost" }).click();
    await dialog
      .getByRole("alert")
      .filter({ hasText: "Could not open lost.md" })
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
      await page.evaluate(() => document.activeElement.className),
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
        document.querySelector('.preview img.md-image[alt="Chart"]')
          ?.naturalWidth === 1,
    );
    assert.equal((await read()).at(-1), "1 out/chart.png");
    await close();

    // A program draws a picture in the pane with the inline image sequence
    // of iTerm2, or as a sixel image. A reset takes the picture away.
    const say = (text) =>
      page.evaluate((text) => {
        window.canopyFixture.output(text);
        window.canopyFixture.advance(25);
      }, text);
    const red = (shown) =>
      page.waitForFunction((shown) => {
        const layer = document.querySelector("canvas.xterm-image-layer");
        if (!layer?.width) return !shown;
        const { data } = layer
          .getContext("2d")
          .getImageData(0, 0, layer.width, layer.height);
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
    const parts = (args, data) =>
      `\x1b]1337;MultipartFile=${args}\x07` +
      data.replace(/.{1,200}/g, "\x1b]1337;FilePart=$&\x07") +
      "\x1b]1337;FileEnd\x07";
    const place = async (text) => {
      await say("\x1bc");
      await red(false);
      await say("ab" + text + "end");
      await red(true);
      await page.locator(".xterm-rows").filter({ hasText: "end" }).waitFor();
      return page.evaluate(() => [
        document.querySelector("canvas.xterm-image-layer").toDataURL(),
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

    // Claude Code puts a picture in its text: it sends the file under a
    // number, in parts, and writes cells whose colour is that number.
    const painted = (left, top, right, bottom) =>
      page.waitForFunction(
        (box) => {
          const layer = document.querySelector("canvas.placeholder-layer");
          const screen = document.querySelector(".xterm-screen");
          const row = document.querySelector(".xterm-rows > div");
          if (!layer?.width) return !box[2];
          const high = row.getBoundingClientRect().height;
          // The width of one character, from a full row of the terminal.
          const wide = screen.clientWidth / window.columns;
          const dense = layer.width / screen.clientWidth;
          const { data } = layer
            .getContext("2d")
            .getImageData(0, 0, layer.width, layer.height);
          const seen = [Infinity, Infinity, 0, 0];
          for (let at = 0; at < data.length; at += 4)
            if (data[at] > 200 && data[at + 1] < 50 && data[at + 3] === 255) {
              const x = (at / 4) % layer.width;
              const y = Math.floor(at / 4 / layer.width);
              seen[0] = Math.min(seen[0], x);
              seen[1] = Math.min(seen[1], y);
              seen[2] = Math.max(seen[2], x + 1);
              seen[3] = Math.max(seen[3], y + 1);
            }
          if (!box[2]) return !seen[2];
          return box.every(
            (edge, n) =>
              Math.abs(seen[n] - edge * (n % 2 ? high : wide) * dense) <= 2,
          );
        },
        [left, top, right, bottom],
      );
    await say("\x1bc");
    await page.evaluate(() => {
      window.columns = window.canopyFixture
        .inspect()
        .requests.findLast((r) => r.kind === "resize").cols;
    });
    // Two rows of cells. A cell has a mark for its row and its column.
    const mark = [..."\u0305\u030d\u030e\u0310\u0312\u033d"];
    const cells = (columns) =>
      [0, 1]
        .map(
          (row) =>
            "|\x1b[38;2;1;2;3m" +
            mark
              .slice(0, columns)
              .map((column) => "\u{10EEEE}" + mark[row] + column)
              .join("") +
            "\x1b[39m|",
        )
        .join("\r\n");
    const number = 0x010203;
    const sent = (placed) =>
      `\x1b_Ga=T,U=1,q=2,f=100,i=${number},${placed},m=1;${png.slice(0, 40)}\x1b\\` +
      `\x1b_Gm=0,q=2;${png.slice(40)}\x1b\\`;
    // The picture is square, so it is as wide as its two rows are high.
    const square = await page.evaluate(() => {
      const row = document.querySelector(".xterm-rows > div");
      const wide =
        document.querySelector(".xterm-screen").clientWidth / window.columns;
      return (2 * row.getBoundingClientRect().height) / wide;
    });
    const from = 1 + (6 - square) / 2;
    assert(square < 6);
    await say(sent("c=6,r=2") + cells(6) + "\r\nbelow");
    await painted(from, 0, from + square, 2);
    // The text after the picture stays in its column, as in a row of text.
    const edge = (text) =>
      page.evaluate((text) => {
        const row = [...document.querySelectorAll(".xterm-rows > div")].find(
          (row) => row.textContent.replace(/[^|x]/gu, "") === text,
        );
        const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        for (let node; (node = walker.nextNode());) {
          const at = node.data.lastIndexOf("|");
          if (at < 0) continue;
          range.setStart(node, at);
          range.setEnd(node, at + 1);
        }
        return range.getBoundingClientRect().left;
      }, text);
    await say("\r\n|xxxxxx|");
    await page.locator(".xterm-rows").filter({ hasText: "|xxxxxx|" }).waitFor();
    assert(Math.abs((await edge("||")) - (await edge("|xxxxxx|"))) < 1);
    // The picture goes where its text goes.
    await say("\x1b[H\x1b[3L");
    await painted(from, 3, from + square, 5);
    // The program takes the picture away, and shows another in its place.
    await say(`\x1b_Ga=d,d=I,i=${number},q=2\x1b\\`);
    await painted(0, 0, 0, 0);
    await say(sent("c=6,r=2"));
    await painted(from, 3, from + square, 5);
    // A visit to another tab keeps it.
    await page.keyboard.press("Meta+2");
    await page.locator('[data-pane="2"][data-focused=true]').waitFor();
    await page.keyboard.press("Meta+1");
    await focused();
    await painted(from, 3, from + square, 5);
    // A file that is no picture shows nothing, and the next one shows.
    await say(`\x1b_Ga=T,U=1,f=100,i=${number},c=6,r=2;bm90IGEgcG5n\x1b\\`);
    await painted(0, 0, 0, 0);
    await say(sent("c=6,r=2"));
    await painted(from, 3, from + square, 5);
    await say("\x1b[2J\x1b[H");
    await painted(0, 0, 0, 0);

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

    // On a display with two device pixels for each point, the picture
    // layer has the device pixels and shows at the size of the screen. A
    // picture is as large on the screen as on a display with one.
    const size = page.viewportSize();
    const device = await page.context().newCDPSession(page);
    await device.send("Emulation.setDeviceMetricsOverride", {
      ...size,
      deviceScaleFactor: 2,
      mobile: false,
    });
    try {
      await page.reload();
      await focused();
      // The width and height of the red part of the layer, in device pixels.
      const redBox = async () =>
        (
          await page.waitForFunction(() => {
            const layer = document.querySelector("canvas.xterm-image-layer");
            if (!layer?.width) return false;
            const { data } = layer
              .getContext("2d")
              .getImageData(0, 0, layer.width, layer.height);
            let left = layer.width;
            let top = layer.height;
            let right = -1;
            let bottom = -1;
            for (let at = 0; at < data.length; at += 4)
              if (data[at] > 200 && data[at + 1] < 50 && data[at + 3] > 200) {
                const x = (at / 4) % layer.width;
                const y = Math.floor(at / 4 / layer.width);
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
      const [wide, high] = await redBox();
      const { cell, row, canvas, shown, screen } = await page.evaluate(() => {
        const layer = document.querySelector("canvas.xterm-image-layer");
        const screen = document.querySelector(".xterm-screen");
        return {
          cell: screen.clientWidth / window.canopyFixture.inspect().cols,
          row: document
            .querySelector(".xterm-rows > div")
            .getBoundingClientRect().height,
          canvas: layer.width,
          shown: layer.getBoundingClientRect().width,
          screen: screen.clientWidth,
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
              /^\x1b\[\?2;0;(\d+);\d+S$/.exec(request.data ?? ""),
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
