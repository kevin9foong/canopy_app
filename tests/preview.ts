import type { Locator, Page } from "playwright-core";
import assert from "node:assert/strict";

// Terminal text opens as a document: Markdown is laid out, each code block
// copies on its own, and nothing in the text runs as HTML.
export async function preview(page: Page, origin: string) {
  const dialog = page.getByRole("dialog", { name: "Preview" });
  const body = dialog.getByRole("region", { name: "Preview content" });
  const lines = [
    "    # Migration plan   ",
    "",
    "    The **scheduler** moves. See the [design note](https://example.com/design)",
    "    and the [local file](src/main.rs).",
    "",
    "    1. Add the `queue_v2` table",
    "    2. Remove the old path",
    "",
    "    - [x] Schema reviewed",
    "    - [ ] Rollback tested",
    "",
    "    | Step | Risk |",
    "    | ---- | ---: |",
    "    | 1    |  low |",
    "",
    "    ```sh",
    "    cargo test --workspace",
    "      node dev.ts check",
    "    ```",
    "",
    '    <img src=x onerror="window.pwned = 1"> <script>window.pwned = 1</script>',
    "",
    "    AT&amp;T &#169; 5 &lt; 6",
  ];
  const clipboard = <T = string>() => page.evaluate(() => window.copied as T);
  // Each kind of data of the one item that a rich copy writes.
  const mockClipboard = () =>
    page.evaluate(() =>
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (value: string) => void (window.copied = value),
          write: async ([item]: ClipboardItem[]) => {
            window.copied = Object.fromEntries(
              await Promise.all(
                item.types.map(async (type) => [
                  type,
                  await (await item.getType(type)).text(),
                ]),
              ),
            );
          },
        },
      }),
    );
  const copyFor = async (app: string) => {
    await page.evaluate(() => (window.copied = undefined));
    const top = (await body.boundingBox())!.y;
    // A diagram on its own has more than the apps in this menu.
    await dialog
      .getByRole("button", {
        name: /^(Copy for another app|More ways to copy)$/,
      })
      .click();
    await dialog.getByRole("menuitem", { name: "Copy for " + app }).click();
    await dialog.getByRole("button", { name: "Copied for " + app }).waitFor();
    // The answer moves nothing under the header.
    assert.equal((await body.boundingBox())!.y, top);
    assert.equal(await dialog.getByRole("menu").count(), 0);
    return clipboard<Record<string, string>>();
  };
  const terminal = () =>
    page
      .locator('[data-pane="1"][data-focused=true] textarea:focus')
      .waitFor({ state: "attached" });

  for (const [query, chord, select] of [
    ["?platform=mac", "Meta+Shift+R", "Meta+a"],
    ["", "Control+Shift+R", "Control+Shift+A"],
  ]) {
    await page.goto(origin + "/index.html" + query + "#tabs");
    await page.reload();
    await terminal();
    // The prompt that the shell prints after the text is not part of it.
    await page.evaluate(() => {
      window.canopyFixture.reset("Report done.\r\nuser@host project % ");
      window.canopyFixture.advance(25);
    });
    await page
      .locator(".xterm-rows")
      .filter({ hasText: "user@host" })
      .waitFor();
    await page.keyboard.press(chord);
    await body.getByText("Report done.", { exact: true }).waitFor();
    assert.equal(await body.getByText("user@host").count(), 0);
    // The document has the keyboard, and draws a ring only after Tab.
    const ring = () =>
      body.evaluate((body) => [
        body === document.activeElement,
        getComputedStyle(body).outlineStyle,
      ]);
    assert.deepEqual(await ring(), [true, "none"]);
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    assert.deepEqual(await ring(), [true, "solid"]);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await terminal();
    // The pane menu opens the same document, for a person who does not
    // know the key. The menu shows the key.
    await page.getByRole("button", { name: "Pane actions" }).click();
    const item = page.getByRole("menuitem", { name: "Preview output" });
    assert.match(await item.innerText(), query ? /⇧⌘R$/ : /Ctrl\+Shift\+R$/);
    await item.click();
    await body.getByText("Report done.", { exact: true }).waitFor();
    assert.equal(await body.getByText("user@host").count(), 0);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await terminal();
    // Select All takes every row of the screen. The copied text ends at
    // the last line that has text: by the copy of the webview, and by the
    // copy of the page where the key is not the one of the webview. On
    // Windows the terminal ends each copied line with a return and a line
    // feed.
    const text = "Report done.\nuser@host project % ";
    await page.keyboard.press(select);
    assert.equal(
      await page.evaluate(() => {
        const event = new ClipboardEvent("copy", {
          clipboardData: new DataTransfer(),
          bubbles: true,
          cancelable: true,
        });
        document.activeElement!.dispatchEvent(event);
        return event
          .clipboardData!.getData("text/plain")
          .replaceAll("\r\n", "\n");
      }),
      text,
    );
    if (!query) {
      await mockClipboard();
      await page.keyboard.press("Control+Shift+C");
      await page.waitForFunction(
        (text: string) =>
          (window.copied as string | undefined)?.replaceAll("\r\n", "\n") ===
          text,
        text,
      );
    }
    await mockClipboard();
    await page.evaluate(
      (text: string) => {
        window.canopyFixture.reset(text);
        window.canopyFixture.advance(25);
      },
      lines.join("\r\n") + "\r\n",
    );
    await page.locator(".xterm-rows").filter({ hasText: "Rollback" }).waitFor();

    // With nothing selected the preview shows the screen.
    await page.keyboard.press(chord);
    await dialog.waitFor();
    assert.equal(await dialog.locator("h2 small").textContent(), "Screen");
    await body.getByText("AT&T © 5 < 6", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await terminal();

    await page.keyboard.press(select);
    await page.keyboard.press(chord);
    await dialog.waitFor();
    assert.equal(await dialog.locator("h2 small").textContent(), "Selection");

    // The four-space indent of the screen does not make this a code block.
    await body.getByRole("heading", { name: "Migration plan" }).waitFor();
    assert.equal(await body.locator("strong").textContent(), "scheduler");
    assert.deepEqual(await body.locator("ol > li").allTextContents(), [
      "Add the queue_v2 table",
      "Remove the old path",
    ]);
    assert.deepEqual(
      await body
        .locator("li.md-task input")
        .evaluateAll((boxes) =>
          boxes.map((box) => (box as HTMLInputElement).checked),
        ),
      [true, false],
    );
    assert.deepEqual(await body.locator("th").allTextContents(), [
      "Step",
      "Risk",
    ]);
    const risk = body.locator("td").nth(1);
    assert.equal(await risk.textContent(), "low");
    assert.equal(
      await risk.evaluate((cell) => getComputedStyle(cell).textAlign),
      "right",
    );

    // Tags in the text stay text. Character references read as characters.
    assert.equal(await body.locator("img, script").count(), 0);
    assert.equal(await page.evaluate(() => window.pwned), undefined);
    await body.getByText('<img src=x onerror="window.pwned = 1">').waitFor();
    await body.getByText("AT&T © 5 < 6", { exact: true }).waitFor();

    // A code block copies its own text, with its inner indent.
    const code = body.locator(".md-code");
    await code.getByRole("button", { name: "Copy" }).click();
    await code.getByRole("button", { name: "Copied" }).waitFor();
    assert.equal(
      await clipboard(),
      "cargo test --workspace\n  node dev.ts check",
    );
    const [copyLine, closeLine] = await Promise.all(
      ["Copy Markdown", "Close"].map((name) =>
        dialog
          .getByRole("button", { name })
          .evaluate((button) => getComputedStyle(button).borderTopColor),
      ),
    );
    assert.equal(copyLine, closeLine);
    await dialog.getByRole("button", { name: "Copy Markdown" }).click();
    await dialog.getByRole("button", { name: "Copied" }).first().waitFor();
    const copied = await clipboard();
    assert.ok(copied!.startsWith("# Migration plan\n\nThe **scheduler**"));
    assert.ok(copied!.endsWith("AT&amp;T &#169; 5 &lt; 6"));
    const slack = await copyFor("Slack");
    assert.equal(slack!["text/plain"], copied);
    const html = slack!["text/html"];
    assert.ok(html.startsWith("<p><strong>Migration plan</strong></p>"), html);
    assert.ok(html.includes("<li>☑ Schema reviewed</li>"), html);
    assert.ok(
      html.includes("<pre>Step | Risk\n-----|-----\n1    |  low</pre>"),
    );
    assert.ok(html.includes("&lt;script&gt;"), html);
    assert.doesNotMatch(html, /<(script|img|table|h\d)/);
    assert.equal(await copyFor("Notion"), copied);

    // The copy key takes the whole text, and leaves the key to text that a
    // person selected.
    const copyKey = query.includes("mac") ? "Meta+c" : "Control+c";
    const main = dialog.locator('.dialog-header [aria-keyshortcuts$="+C"]');
    await page.evaluate(() => {
      window.copied = undefined;
      getSelection()!.selectAllChildren(
        document.querySelector(".md-code code")!,
      );
    });
    await page.keyboard.press(copyKey);
    assert.equal(await clipboard(), undefined);
    await page.evaluate(() => getSelection()!.empty());
    await page.keyboard.press(copyKey);
    await main.getByText("Copied").waitFor();
    assert.equal(await clipboard(), copied);

    // A web link opens in the browser. A link to a file that Preview does
    // not show is plain text.
    assert.equal(await body.locator("a").count(), 1);
    await body.getByRole("link", { name: "design note" }).click();
    await page.waitForFunction(() => window.canopyDesk.opened().length === 1);
    assert.deepEqual(await page.evaluate(() => window.canopyDesk.opened()), [
      "https://example.com/design",
    ]);
    assert.equal(
      await body.locator(".md-link").getAttribute("title"),
      "src/main.rs\nPreview does not open .rs files. It opens Markdown, Mermaid and image files.",
    );

    // One click opens one page: an image in a link is part of the link. A
    // character reference in an address reads as its character, and none
    // of them makes an address that Preview opens but does not show.
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await page.evaluate(
      (text: string) => {
        window.canopyFixture.reset(text);
        window.canopyFixture.advance(25);
      },
      [
        "[![npm](https://example.com/npm.svg)](https://example.com/package)",
        "",
        "[query](https://example.com/?a=1&amp;b=2)",
        "",
        "[one](javascript&#58;alert`1`//a.md) [two](&#9;vbscript:x//a.md)",
        "[three](data&#58;text/html,a.md) [four](file&#58;///etc/a.md)",
      ].join("\r\n") + "\r\n",
    );
    await page.locator(".xterm-rows").filter({ hasText: "four" }).waitFor();
    await page.keyboard.press(chord);
    await body.getByText("Image: npm").click();
    await body.getByRole("link", { name: "query" }).click();
    for (const name of ["one", "two", "three", "four"])
      await body.getByText(name, { exact: true }).click();
    assert.deepEqual(
      (await page.evaluate(() => window.canopyDesk.opened())).slice(1),
      ["https://example.com/package", "https://example.com/?a=1&b=2"],
    );
    assert.equal(await body.locator("a").count(), 2);
    assert.deepEqual(await page.evaluate(() => window.canopyDesk.read()), []);

    // Workspace shortcuts wait while the preview is open.
    await page.keyboard.press(query ? "Meta+t" : "Control+Shift+T");
    await page.getByRole("button", { name: /Close/ }).click();
    await dialog.waitFor({ state: "detached" });
    await terminal();
    assert.equal(
      (await page.evaluate(() => window.canopyDesk.state())).groups.length,
      1,
    );

    // A shell that marks its commands: the preview is all that the last
    // command printed, also the part that scrolled away, and neither the
    // command line nor the prompt. zsh ends an output that has no end of
    // line with a reversed "%", fills the row with spaces and starts the
    // prompt on the next row. These are the bytes that zsh 5.9 sends.
    const printed = [
      "# Long report",
      "",
      ...Array.from({ length: 40 }, (_, row) => "- item " + (row + 1)),
      "",
      "Last line",
    ];
    await page.evaluate((text) => {
      const { cols } = window.canopyFixture.inspect();
      window.canopyFixture.reset(
        Array.from({ length: 30 }, (_, row) => "old line " + (row + 1)).join(
          "\r\n",
        ) +
          "\r\n\x1b]133;A\x07P> cat report.md\r\n\x1b]133;C\x07" +
          text +
          "\x1b[1m\x1b[7m%\x1b[27m\x1b[1m\x1b[0m" +
          " ".repeat(cols - 1) +
          "\r \r\r\x1b[0m\x1b[27m\x1b[24m\x1b[J\x1b]133;A\x07P> ",
      );
      window.canopyFixture.advance(25);
    }, printed.join("\r\n"));
    await page.locator(".xterm-rows").filter({ hasText: "item 40" }).waitFor();
    await page.keyboard.press(chord);
    await dialog.waitFor();
    assert.equal(
      await dialog.locator("h2 small").textContent(),
      "Last command",
    );
    await body.getByRole("heading", { name: "Long report" }).waitFor();
    assert.equal(await body.locator("li").count(), 40);
    assert.equal(await body.getByText("cat report.md").count(), 0);
    await dialog.getByRole("button", { name: "Copy Markdown" }).click();
    await page.waitForFunction(
      (text: string) => window.copied === text,
      printed.join("\n"),
    );
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await terminal();

    // What a program prints line by line stays on lines of its own. Prose
    // that is folded has no break in its middle.
    const results = [
      "PASS tests/export.test.ts",
      "reads in pages (12 ms)",
      "PASS tests/mail.test.ts",
    ];
    await page.evaluate((text) => {
      window.canopyFixture.output(
        "npm test\r\n\x1b]133;C\x07" + text + "\r\n\x1b]133;A\x07P> ",
      );
      window.canopyFixture.advance(25);
    }, results.join("\r\n"));
    await page.locator(".xterm-rows").filter({ hasText: "mail" }).waitFor();
    await page.keyboard.press(chord);
    await dialog.waitFor();
    assert.equal(await body.innerText(), results.join("\n"));
    await dialog.getByRole("button", { name: "Copy Markdown" }).click();
    await page.waitForFunction(
      (text: string) => window.copied === text,
      results.join("\n"),
    );
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await terminal();

    // Selected text of the document holds no label and no button. A table
    // with many columns keeps its words whole and scrolls sideways.
    const columns =
      "Component Description Owner Priority Status Dependencies Estimate Milestone Reviewer Environment Notes".split(
        " ",
      );
    await page.evaluate(
      (text: string) => {
        window.canopyFixture.output(
          "report\r\n\x1b]133;C\x07" + text + "\r\n\x1b]133;A\x07P> ",
        );
        window.canopyFixture.advance(25);
      },
      [
        "Before text",
        "",
        "```sh",
        "npm test",
        "```",
        "",
        "After text",
        "",
        "| " + columns.join(" | ") + " |",
        "|" + " --- |".repeat(columns.length),
        "| " + columns.join(" | ").toLowerCase() + " |",
      ].join("\r\n"),
    );
    await page.locator(".xterm-rows").filter({ hasText: "After" }).waitFor();
    await page.keyboard.press(chord);
    await dialog.waitFor();
    const selected = () =>
      page.evaluate(() => getSelection()!.toString().replace(/\n+/g, "\n"));
    const from = await body.getByText("Before text").boundingBox();
    const to = await body.getByText("After text").boundingBox();
    await page.mouse.move(from!.x + 1, from!.y + 8);
    await page.mouse.down();
    await page.mouse.move(to!.x + 90, to!.y + 10, { steps: 6 });
    await page.mouse.up();
    assert.equal(await selected(), "Before text\nnpm test\nAfter text");
    // Select all has the key of the host that runs the browser.
    if (query) {
      await page.keyboard.press("ControlOrMeta+a");
      const all = await selected();
      assert.ok(all.startsWith("Before text\nnpm test\nAfter text\n"), all);
    }
    const table = body.locator(".md-table");
    assert.deepEqual(
      await table.locator("th").evaluateAll((cells) =>
        cells
          .filter((cell) => {
            const range = document.createRange();
            range.selectNodeContents(cell);
            return range.getClientRects().length > 1;
          })
          .map((cell) => cell.textContent),
      ),
      [],
    );
    assert.ok(await body.evaluate((all) => all.scrollWidth <= all.clientWidth));
    await table.hover();
    await page.mouse.wheel(4000, 0);
    await page.waitForFunction(() => {
      const table = document.querySelector(".md-table");
      const last = table!.querySelector("th:last-child");
      return (
        table!.scrollLeft > 0 &&
        last!.getBoundingClientRect().right <=
          table!.getBoundingClientRect().right + 1
      );
    });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await terminal();

    // Scrolled back above the last command, the preview is the screen that
    // the person reads.
    await page.keyboard.press(query ? "Meta+Home" : "Control+Shift+Home");
    await page
      .locator(".xterm-rows")
      .getByText("old line 1", { exact: true })
      .waitFor();
    await page.keyboard.press(chord);
    await dialog.waitFor();
    assert.equal(await dialog.locator("h2 small").textContent(), "Screen");
    await body.getByText("old line 1 ", { exact: false }).first().waitFor();
    assert.equal(await body.getByText("Long report").count(), 0);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await terminal();
    await page.keyboard.press(query ? "Meta+End" : "Control+Shift+End");
    await page
      .locator(".xterm-rows")
      .filter({ hasText: "Last line" })
      .waitFor();

    // While a command runs, the preview is the screen.
    await page.evaluate(() => {
      window.canopyFixture.output("make\r\n\x1b]133;C\x07Building\r\n");
      window.canopyFixture.advance(25);
    });
    await page.locator(".xterm-rows").filter({ hasText: "Building" }).waitFor();
    await page.keyboard.press(chord);
    await dialog.waitFor();
    assert.equal(await dialog.locator("h2 small").textContent(), "Screen");
    await body.getByText("Building").waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await terminal();
  }

  const print = async (text: string, last: string) => {
    await page.evaluate((text) => {
      window.canopyFixture.reset(text);
      window.canopyFixture.advance(25);
    }, text);
    await page.locator(".xterm-rows").filter({ hasText: last! }).waitFor();
  };
  const ran = (lines: string[]) =>
    "\x1b]133;A\x07P> agent\r\n\x1b]133;C\x07" +
    lines.join("\r\n") +
    "\r\n\x1b]133;A\x07P> ";
  const close = async () => {
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await terminal();
  };

  // Code copies with every blank line, and a fence inside a longer fence is
  // a part of the code.
  const code = [
    "def a():",
    "    return 1",
    "",
    "",
    "```mermaid",
    "flowchart LR",
    "  A --> B",
    "```",
  ];
  await print(
    ran(["Write this:", "", "````markdown", ...code, "````"]),
    "````markdown",
  );
  await page.keyboard.press("Control+Shift+R");
  await body.getByRole("button", { name: "Copy", exact: true }).click();
  await body.getByRole("button", { name: "Copied" }).waitFor();
  assert.equal(await clipboard(), code.join("\n"));
  await close();

  // A table with many columns gets a wider dialog, and the text around it
  // keeps the length of its lines. All of its columns are in view, and none
  // has one word on each line.
  const wide = [
    "| Component | Module | Owner | Current p50 (ms) | Current p99 (ms) | Target p99 (ms) | Risk | Notes |",
    "| --- | --- | --- | ---: | ---: | ---: | --- | --- |",
    "| Snapshot copy | `src/session/ring.rs` | runtime | 0.4 | 3.1 | 1.0 | low | Copies 256 KiB under the lock, so the reader waits |",
    "| Sequence read | `src/session/seq.rs` | runtime | 0.1 | 0.2 | 0.2 | high | Must move inside the same lock as the copy |",
  ];
  const prose =
    "This paragraph is long enough to fold, and its lines are as long as the lines of a document that has no table, because a longer line is hard to read.";
  const narrow = page.viewportSize()!;
  const fitted = await page.locator(".xterm-rows > div").count();
  await page.setViewportSize({ width: 1120, height: 720 });
  await print(ran([prose, "", ...wide]), "seq.rs");
  await page.keyboard.press("Control+Shift+R");
  const table = body.locator(".md-table");
  await table.waitFor();
  const cells = await table.evaluate((table) => {
    const edge = table.getBoundingClientRect().right;
    return {
      hidden: [...table.querySelectorAll("th")]
        .filter((cell) => cell.getBoundingClientRect().right > edge + 1)
        .map((cell) => cell.textContent),
      lines: Math.max(
        ...[...table.querySelectorAll("td")].map((cell) => {
          const text = document.createRange();
          text.selectNodeContents(cell);
          const tops = [...text.getClientRects()].map((line) => line.bottom);
          return new Set(tops.map((bottom) => Math.round(bottom / 9))).size;
        }),
      ),
    };
  });
  assert.deepEqual(cells.hidden, []);
  assert.ok(cells.lines <= 3, `${cells.lines} lines in a cell`);
  const line = await body.getByText(prose).boundingBox();
  assert.ok(line!.width <= 668, `a line ${line!.width} wide`);
  // The table copies as a table, and as its Markdown for a plain text field.
  await body.getByRole("button", { name: "Copy", exact: true }).click();
  await body.getByRole("button", { name: "Copied" }).waitFor();
  const sheet = await clipboard<Record<string, string>>();
  assert.equal(sheet!["text/plain"], wide.join("\n"));
  assert.deepEqual(
    await page.evaluate((html) => {
      const [table] = new DOMParser().parseFromString(html, "text/html").body
        .children;
      return [...(table as HTMLTableElement).rows].map(
        (row) => row.cells[7].textContent,
      );
    }, sheet!["text/html"]),
    [
      "Notes",
      "Copies 256 KiB under the lock, so the reader waits",
      "Must move inside the same lock as the copy",
    ],
  );
  await close();
  // In a small window the table is wider than the dialog. It fades out at
  // the side where it goes on, and nowhere else.
  await page.setViewportSize({ width: 640, height: 480 });
  await page.keyboard.press("Control+Shift+R");
  await table.waitFor();
  // The colour of one pixel of the page.
  const colour = async (x: number, y: number) => {
    const shot = await page.screenshot({
      clip: { x, y, width: 1, height: 1 },
    });
    return page.evaluate(async (png) => {
      const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
      const canvas = new OffscreenCanvas(1, 1).getContext("2d");
      canvas!.drawImage(await createImageBitmap(new Blob([bytes])), 0, 0);
      return [...canvas!.getImageData(0, 0, 1, 1).data];
    }, shot.toString("base64"));
  };
  const same = (one: number[], other: number[]) =>
    one.every((part: number, at: number) => Math.abs(part - other[at]) < 3);
  const faded = async () => {
    // The dialog is not see-through any more.
    await dialog.evaluate((dialog) =>
      Promise.all(dialog.getAnimations().map(({ finished }) => finished)),
    );
    const box = await table
      .locator("th")
      .first()
      .evaluate((cell) => {
        // The first column stays in view, and the others go under it.
        const { top, height, right: left } = cell.getBoundingClientRect();
        const { left: edge, right } = cell
          .closest(".md-table")!
          .getBoundingClientRect();
        return { edge, left, right, y: top + height - 6 };
      });
    // The fill of the header row, after the first column and at the right.
    const outside = await colour(box.edge - 4, box.y);
    const gone = async (x: number) => same(await colour(x, box.y), outside);
    return { left: await gone(box.left + 3), right: await gone(box.right - 3) };
  };
  assert.deepEqual(await faded(), { left: false, right: true });
  await table.hover();
  await page.mouse.wheel(150, 0);
  await page.waitForFunction(
    () => document.querySelector(".md-table")!.scrollLeft === 150,
  );
  assert.deepEqual(await faded(), { left: true, right: true });
  await page.mouse.wheel(4000, 0);
  await page.waitForFunction(() => {
    const table = document.querySelector(".md-table");
    return table!.scrollLeft + table!.clientWidth >= table!.scrollWidth - 1;
  });
  assert.deepEqual(await faded(), { left: true, right: false });
  // With the keyboard in it, the ring is whole: the cells that stay in view
  // do not cover its left side.
  await table.focus();
  await page.keyboard.press("ArrowLeft");
  const { x: left, y: top, height: tall } = (await table.boundingBox())!;
  assert.ok(
    !same(
      await colour(left - 1, top + tall / 2),
      await colour(left - 6, top + tall / 2),
    ),
    "the ring has no left side",
  );
  await close();

  // Beside a wide table, code and diagrams have the whole width too, and the
  // text keeps its own. A drawing makes the dialog wider as a table does, and
  // code does not.
  await page.setViewportSize({ width: 1120, height: 720 });
  const parts = [
    prose,
    "",
    "```",
    "\u2588".repeat(300),
    "```",
    "",
    "```mermaid",
    "flowchart LR",
    "  A[Collect the input] --> B[Check each record] --> C[Store the result]",
    "  C --> D[Write the report] --> E[Send the message]",
    "```",
  ];
  const widths = async (lines: string[], end: string) => {
    await print(ran([...lines, "", end]), end);
    await page.keyboard.press("Control+Shift+R");
    await body.locator(".md-diagram img").waitFor();
    const width = async (part: Locator) => (await part.boundingBox())!.width;
    return {
      dialog: await width(dialog),
      room: await body.evaluate((node) => {
        const { paddingLeft, paddingRight } = getComputedStyle(node);
        return (
          node.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight)
        );
      }),
      text: await width(body.getByText(prose)),
      code: await width(body.locator(".md-code").first()),
      drawing: await width(body.locator(".md-diagram")),
    };
  };
  const chart = await widths(parts, "After the parts.");
  assert.ok(chart.drawing > 800, `a drawing ${chart.drawing} px wide`);
  assert.ok(chart.text <= 668, `a line ${chart.text} px wide`);
  await close();
  const small = [...parts.slice(0, 8), "  A[Read] --> B[Write]", "```"];
  const without = await widths(small, "After the small one.");
  assert.ok(without.dialog < 720, `a dialog ${without.dialog} px wide`);
  await close();
  const beside = await widths([...wide, "", ...parts], "After the table.");
  assert.ok(beside.room > 800, `${beside.room} px`);
  assert.ok(beside.text <= 668, `a line ${beside.text} px wide`);
  for (const part of ["code", "drawing"])
    assert.ok(
      Math.abs(beside[part as keyof typeof beside] - beside.room) <= 1,
      `${part}: ${beside[part as keyof typeof beside]} of ${beside.room} px`,
    );
  // A line of code that goes on fades at that side.
  const code300 = body.locator(".md-code pre").first();
  await code300.scrollIntoViewIfNeeded();
  await dialog.evaluate((dialog) =>
    Promise.all(dialog.getAnimations().map(({ finished }) => finished)),
  );
  // A line of full blocks: as bright at a side as in the middle, or not.
  const dims = async (side: string) => {
    const { x, y, width } = (await code300.boundingBox())!;
    const at = (from: number) => colour(from, y + 18);
    const [middle] = await at(x + width / 2);
    const [end] = await at(side === "right" ? x + width - 2 : x + 2);
    const [fill] = await colour(x + 2, y + 4);
    return Math.abs(end - fill) < Math.abs(middle - fill) / 4;
  };
  assert.equal(await dims("right"), true, "code that goes on has no fade");
  await code300.evaluate((node) => (node.scrollLeft = 200));
  await code300.locator("xpath=self::*[@data-before]").waitFor();
  assert.equal(await dims("left"), true, "code that began has no fade");
  await close();

  // A line break in a cell is a line. Every other tag is text.
  await print(
    ran([
      "| Step | Work |",
      "| --- | --- |",
      "| 1 | Read the form<br>Write the page<br/>Send it<br />Then <b>rest</b> |",
    ]),
    "Then",
  );
  await page.keyboard.press("Control+Shift+R");
  await table.waitFor();
  assert.equal(
    await table.locator("td").nth(1).innerText(),
    "Read the form\nWrite the page\nSend it\nThen <b>rest</b>",
  );
  await close();
  await page.setViewportSize({ width: 640, height: 480 });
  // A small table is as wide as its words, and it has nothing to fade.
  await print(
    ran(["| Step | Risk |", "| --- | --- |", "| 1 | tiny |"]),
    "tiny",
  );
  await page.keyboard.press("Control+Shift+R");
  await table.waitFor();
  assert.ok((await table.boundingBox())!.width < 200);
  assert.deepEqual(await faded(), { left: false, right: false });
  await close();

  // A person far down a table still reads the names of its columns, and far
  // to the right the names of its rows.
  const rows = (cells: (at: number) => string) =>
    Array.from({ length: 30 }, (_, at) => `| row-${at} | ${cells(at)} |`);
  const shows = async (lines: string[], end: string) => {
    await print(ran([...lines, "", end]), end);
    await page.keyboard.press("Control+Shift+R");
    await table.waitFor();
    // Two frames, for the table to take its size.
    await page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done)),
        ),
    );
  };
  const seen = (text: string) =>
    table.getByText(text, { exact: true }).evaluate((cell) => {
      const { left, right, top, bottom } = cell.getBoundingClientRect();
      return [
        [left + 4, top + 4],
        [right - 4, bottom - 4],
      ].every(([x, y]: number[]) => document.elementFromPoint(x, y) === cell);
    });
  // One that fits goes with the document and has no scroll of its own.
  await shows(
    ["| Name | Work |", "| --- | --- |", ...rows((at) => `Reads page ${at}`)],
    "After the pages.",
  );
  const page29 = table.getByText("Reads page 29", { exact: true });
  await page29.scrollIntoViewIfNeeded();
  assert.ok(await seen("Work"), "the names of the columns are out of view");
  assert.deepEqual(
    await table.evaluate((table) => [table.scrollTop, table.tabIndex]),
    [0, -1],
  );
  assert.ok(await body.evaluate((body) => body.scrollTop > 100));
  await close();
  // A wide one goes to the side in a box of its own, and up and down with the
  // document. Its short cells do not fold.
  const names =
    "Region,Median,Slowest,Requests,Errors,Memory,Runbook,Person,Last".split(
      ",",
    );
  await shows(
    [
      `| Name | ${names.join(" | ")} |`,
      `| ---${" | ---".repeat(names.length)} |`,
      ...rows(
        (at) =>
          `ap-southeast-1 | ${at} ms | 210 ms | ${1200 + at} | 0.02% | 104 MB of 2 GB | docs/run-${at}.md | person-${at} | after ${at} days`,
      ),
    ],
    "After the regions.",
  );
  // Page Down passes no row, and the names of the columns stay at the top.
  const past = new Set();
  for (let top = -1; top !== (await body.evaluate((body) => body.scrollTop));) {
    top = await body.evaluate((body) => body.scrollTop);

    for (const row of await body.evaluate((body) => {
      const view = body.getBoundingClientRect();
      const names = body
        .querySelector(".md-names, thead")!
        .getBoundingClientRect();
      return [...body.querySelectorAll("tbody tr")]
        .filter((row) => {
          const { top, bottom } = row.getBoundingClientRect();
          return top >= names.bottom - 2 && bottom <= view.bottom + 1;
        })
        .map((row) => (row as HTMLTableRowElement).cells[0].textContent);
    }))
      past.add(row);
    if (top > 200) {
      const { y } = (await body.locator(".md-names").boundingBox())!;
      const edge = (await body.boundingBox())!.y;
      assert.ok(Math.abs(y - edge) <= 1, `the names are at ${y - edge} px`);
    }
    await page.keyboard.press("PageDown");
    await page.waitForTimeout(250);
  }
  assert.equal(past.size, 30, `Page Down shows ${past.size} of 30 rows`);
  await body.evaluate((body) => (body.scrollTop = 200));
  await table.hover();
  await page.mouse.wheel(4000, 0);
  await page.waitForFunction(() => {
    const { scrollLeft, clientWidth, scrollWidth } =
      document.querySelector(".md-table")!;
    return scrollLeft && scrollLeft + clientWidth >= scrollWidth - 1;
  });
  await body.evaluate((body) => (body.scrollTop = body.scrollHeight));
  for (const text of ["row-29", "after 29 days"])
    assert.ok(await seen(text), text + " is out of view");
  // Each name is over its column, also with the table at its far side.
  assert.deepEqual(
    await body.evaluate((body) => {
      const lefts = (part: string) =>
        [...body.querySelectorAll(part + " th")].map((cell) =>
          Math.round(cell.getBoundingClientRect().left),
        );
      const [names, own] = [".md-names", ".md-table"].map(lefts);
      return names.length === 10 && names.map((left, at) => left - own[at]);
    }),
    Array(10).fill(0),
  );
  // The scroll bar at the end of the view moves the table.
  await body.locator(".md-table-bar").evaluate((bar) => (bar.scrollLeft = 120));
  await page.waitForFunction(
    () => document.querySelector(".md-table")!.scrollLeft === 120,
  );
  const height = (text: string) =>
    table
      .getByText(text, { exact: true })
      .evaluate((cell) => (cell as HTMLElement).offsetHeight);
  assert.ok((await height("row-29")) < 40, "a short cell folds");
  await close();
  // With the end of the table at the top, the names cover none of what is
  // after it.
  await shows(
    [
      `| Name | ${names.join(" | ")} |`,
      `| ---${" | ---".repeat(names.length)} |`,
      ...rows(() => names.map((name) => `${name} of the export`).join(" | ")),
      "",
      "## The next part",
      ...Array(40).fill("\nIt has text of its own."),
    ],
    "After the next part.",
  );
  const part = body.getByRole("heading", { name: "The next part" });
  await part.evaluate((heading) => heading.scrollIntoView());
  await page.waitForTimeout(250);
  const { x, y, height: high } = (await part.boundingBox())!;
  const picture = () =>
    page.screenshot({ clip: { x, y, width: 200, height: high } });
  const covered = await picture();
  await body
    .locator(".md-names")
    .evaluate((names) => (names.style.visibility = "hidden"));
  assert.ok(covered.equals(await picture()), "the names cover the heading");
  await close();
  await page.setViewportSize(narrow!);
  // A new size takes away a selection, so the terminal must have it first.
  await page.waitForFunction(
    (count: number) =>
      document.querySelectorAll(".xterm-rows > div").length === count,
    fitted,
  );

  // Drags from the first visible character of one text to the end of
  // another, and opens the selection.
  const drag = async (from: string, to: string) => {
    const [start, end] = await page.evaluate(
      ([from, to]) =>
        [from, to].map((text) => {
          const walk = document.createTreeWalker(
            document.querySelector(".xterm-rows")!,
            NodeFilter.SHOW_TEXT,
          );
          while (walk.nextNode()) {
            const at = (walk.currentNode as Text).data.indexOf(text);
            if (at < 0) continue;
            const range = document.createRange();
            range.setStart(walk.currentNode, at);
            range.setEnd(walk.currentNode, at + text.length);
            const { left, right, top, height } = range.getBoundingClientRect();
            return { left: left + 1, right: right - 1, y: top + height / 2 };
          }
        }),
      [from, to],
    );
    await page.mouse.move(start!.left, start!.y);
    await page.mouse.down();
    await page.mouse.move(end!.right, end!.y, { steps: 5 });
    await page.mouse.up();
    await page.keyboard.press("Control+Shift+R");
    await dialog.waitFor();
    assert.equal(await dialog.locator("h2 small").textContent(), "Selection");
  };
  await print(
    "    # Plan\r\n\r\n    Text\r\n\r\n    - one\r\n    - two\r\n",
    "- two",
  );
  await drag("# Plan", "- two");
  await body.getByRole("heading", { name: "Plan" }).waitFor();
  assert.deepEqual(await body.locator("li").allTextContents(), ["one", "two"]);
  assert.equal(await body.locator(".md-code").count(), 0);
  await close();
  // The same drag over text that has no indent to give back.
  await print("Steps:\r\n\r\n    cargo build\r\n", "cargo build");
  await drag("Steps:", "cargo build");
  assert.equal(
    await body.locator(".md-code code").textContent(),
    "cargo build",
  );
  await close();

  // A long output shows its end and says that its start is cut. The second
  // one is also longer than what the terminal keeps.
  for (const count of [5200, 12000]) {
    await print(
      ran([
        "# Top",
        "",
        ...Array.from({ length: count }, (_, row) => "row " + (row + 1)),
        "",
        `## Totals ${count}`,
      ]),
      `## Totals ${count}`,
    );
    await page.keyboard.press("Control+Shift+R");
    await body
      .getByText("The start of this output is cut.", { exact: false })
      .waitFor();
    assert.equal(
      await dialog.locator("h2 small").textContent(),
      "Last command",
    );
    assert.deepEqual(await body.getByRole("heading").allTextContents(), [
      `Totals ${count}`,
    ]);
    await dialog.getByRole("button", { name: "Copy Markdown" }).click();
    await dialog.getByRole("button", { name: "Copied" }).waitFor();
    assert.equal((await clipboard())!.split("\n")[0], `row ${count - 4997}`);
    await close();
  }
  // An agent draws its reply without the Markdown that it wrote: the code
  // has no fence and the diagram is a few plain lines. Preview shows the
  // reply as the agent wrote it, from the agent's own session file.
  const reply = [
    "## Retry plan",
    "",
    "1. Read `src/main.rs`",
    "",
    "```rust",
    "fn main() {",
    '    println!("hello from the agent");',
    "}",
    "```",
    "",
    "```mermaid",
    "flowchart LR",
    "  A[Edit] --> B[Test] --> C[Ship]",
    "```",
    "",
    "Run `cargo test --workspace` when you are ready.  ",
    "Then tell me.",
  ].join("\n");
  // The screen of Claude Code 2.1 after that reply.
  const drawn = [
    "❯ Write the plan",
    "",
    "⏺ Retry plan",
    "",
    "  1. Read src/main.rs",
    "",
    "  fn main() {",
    '      println!("hello from the agent");',
    "  }",
    "",
    "  mermaid",
    "  flowchart LR",
    "    A[Edit] --> B[Test] --> C[Ship]",
    "",
    "  Run cargo test --workspace when you are ready.",
    "  Then tell me.",
    "",
    "✻ Sautéed for 1s",
    "",
    "❯ ",
  ].join("\r\n");
  const replies = (
    list: Parameters<Window["canopyDesk"]["replies"]>[0],
    delay?: number,
  ) =>
    page.evaluate(([list, delay]) => window.canopyDesk.replies(list!, delay), [
      list,
      delay,
    ] as const);
  const other = {
    agent: "codex",
    text: "Another session wrote this reply, and it is not on the screen.",
  };
  await replies([other, { agent: "claude", text: reply }]);
  await print(drawn, "Sautéed");
  await page.keyboard.press("Control+Shift+R");
  await body.getByRole("heading", { name: "Retry plan" }).waitFor();
  assert.equal(await dialog.locator("h2 small").textContent(), "Last reply");
  assert.equal(
    await body.locator("pre code").first().textContent(),
    'fn main() {\n    println!("hello from the agent");\n}',
  );
  await body.locator("figure img").waitFor();
  assert.equal(await body.getByText("Sautéed").count(), 0);
  await dialog.getByRole("button", { name: "Copy Markdown" }).click();
  await dialog.getByRole("button", { name: "Copied" }).waitFor();
  assert.equal(await clipboard(), reply);
  await close();
  // An answer that comes late does not change what the person reads, and
  // Preview does not wait for it: the next key is for Preview.
  await replies([{ agent: "claude", text: reply }], 1400);
  await page.keyboard.press("Control+Shift+R");
  await page.keyboard.press("Control+Comma");
  await dialog.locator("h2 small").filter({ hasText: "Screen" }).waitFor();
  // Until then a line says that Canopy looks for the reply, and the answer
  // takes its place: the text under it stays where it is.
  await body.getByText("Looking for the last reply…").waitFor();
  const reading = body.getByText("Run cargo test", { exact: false }).first();
  const { y: before } = (await reading.boundingBox())!;
  await page.waitForTimeout(1600);
  assert.equal((await reading.boundingBox())!.y, before);
  assert.equal(await dialog.locator("h2 small").textContent(), "Screen");
  assert.equal(await page.getByRole("dialog").count(), 1);
  // It says that the reply is there, one press away.
  await body.getByText("The last reply is ready now.").waitFor();
  await body.getByRole("button", { name: "Show last reply" }).click();
  await body.getByRole("heading", { name: "Retry plan" }).waitFor();
  assert.equal(await dialog.locator("h2 small").textContent(), "Last reply");
  await close();
  // A reply that comes after Preview closed does not open it again.
  await replies([{ agent: "claude", text: reply }], 400);
  await page.keyboard.press("Control+Shift+R");
  await dialog.waitFor();
  await close();
  await page.waitForTimeout(700);
  assert.equal(await dialog.count(), 0);
  await replies([other, { agent: "claude", text: reply }]);
  // The agent went on after that reply: a new question and a tool at work.
  // The reply is no longer the last thing on the screen.
  await print(
    drawn +
      "Now run the tests\r\n\r\n⏺ Bash(cargo test --workspace)\r\n" +
      Array.from(
        { length: 8 },
        (_, row) => `  step ${row} of the build is done and counted`,
      ).join("\r\n"),
    "step 7",
  );
  await page.keyboard.press("Control+Shift+R");
  await body.getByText("step 6 of", { exact: false }).first().waitFor();
  assert.equal(await dialog.locator("h2 small").textContent(), "Screen");
  // Preview says so, and the reply is one press away, by key too. The
  // document then has the keyboard.
  await body.getByText("The last reply is further up.").waitFor();
  const last = body.getByRole("button", { name: "Show last reply" });
  await page.keyboard.press("Tab");
  assert.ok(await last.evaluate((node) => node === document.activeElement));
  await page.keyboard.press("Enter");
  await body.getByRole("heading", { name: "Retry plan" }).waitFor();
  assert.equal(await dialog.locator("h2 small").textContent(), "Last reply");
  assert.equal(await last.count(), 0);
  assert.ok(await body.evaluate((node) => node === document.activeElement));
  await close();
  // The same reply again, under a line that the screen did not have, so
  // that the wait is for this screen and not for the one before it.
  await print(drawn.replace("Sautéed for 1s", "Brewed for 2s"), "Brewed");
  // No session ends with what the screen shows: Preview shows the screen.
  await replies([other]);
  await page.keyboard.press("Control+Shift+R");
  await body.getByText("Then tell me", { exact: false }).first().waitFor();
  assert.equal(await dialog.locator("h2 small").textContent(), "Screen");
  // It says so, and offers no reply that it is not sure of.
  await body
    .getByText("This is the whole screen, not only the last reply.")
    .waitFor();
  assert.equal(await last.count(), 0);
  await close();
  // With nothing on the screen, it says what a person can preview.
  await page.evaluate(() => {
    window.canopyFixture.reset("");
    window.canopyFixture.advance(25);
  });
  await page.waitForFunction(
    () => !document.querySelector(".xterm-rows")!.textContent.trim(),
  );
  await page.keyboard.press("Control+Shift+R");
  await body
    .getByText(
      "Nothing to preview. Select text in the terminal, or Ctrl+click the path of a file. Preview opens Markdown, Mermaid and image files.",
    )
    .waitFor();
  await close();
  await print(drawn.replace("Sautéed for 1s", "Brewed for 3s"), "Brewed");
  // An app that cannot say what agents wrote still shows the screen.
  await page.evaluate(() => window.canopyDesk.replies(undefined));
  await page.keyboard.press("Control+Shift+R");
  await body.getByText("Then tell me", { exact: false }).first().waitFor();
  await body.getByText("Could not read the last reply.").waitFor();
  assert.equal(await dialog.locator("h2 small").textContent(), "Screen");
  await close();
  await replies([{ agent: "claude", text: reply }]);
  // What a command printed is that command's document, also when it is
  // the words of an agent.
  await print(ran(drawn.split("\r\n")), "P> ");
  await page.keyboard.press("Control+Shift+R");
  await body.getByText("Then tell me", { exact: false }).first().waitFor();
  assert.equal(await dialog.locator("h2 small").textContent(), "Last command");
  await close();
  // A selection is what the person chose: it comes before the reply.
  await page.keyboard.press("Control+Shift+A");
  await page.keyboard.press("Control+Shift+R");
  await dialog.locator("h2 small").filter({ hasText: "Selection" }).waitFor();
  await close();
  // The words of a column stand under its name, as in the terminal.
  await print(
    ran([
      "CONTAINER ID   IMAGE         NAMES",
      "4c1a09f3b2d1   postgres:16   db",
      "9ee71c2aa010   redis:7       cache",
    ]),
    "redis",
  );
  await page.keyboard.press("Control+Shift+R");
  await body.getByText("redis", { exact: false }).waitFor();
  const starts = await body.evaluate((node) => {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    const found = [];
    while (walker.nextNode())
      for (const { index } of (walker.currentNode as Text).data.matchAll(
        /NAMES|db|cache/g,
      )) {
        range.setStart(walker.currentNode, index);
        range.setEnd(walker.currentNode, index + 1);
        found.push(Math.round(range.getBoundingClientRect().x));
      }
    return found;
  });
  assert.equal(starts.length, 3);
  assert.equal(new Set(starts).size, 1, `the column starts at ${starts}`);
  await close();
  // Columns that need more room than text get it, up to that of the window.
  {
    const windowBefore = page.viewportSize()!;
    const screenRows = page.locator(".xterm-rows > div");
    const rowsBefore = await screenRows.count();
    await page.setViewportSize({ width: 1120, height: 720 });
    while (
      windowBefore!.height !== 720 &&
      (await screenRows.count()) === rowsBefore
    )
      await page.waitForTimeout(20);
    const inColumns = (...words: string[]) =>
      words
        .map((word) => word.padEnd(34))
        .join("")
        .trimEnd();
    await print(
      ran([
        inColumns("CONTAINER", "IMAGE", "PORTS", "NAMES"),
        inColumns(
          "71fe02bb9c46",
          "postgres:16",
          "0.0.0.0:5432->5432/tcp",
          "db",
        ),
        inColumns("c07d5e18f3aa", "redis:7", "0.0.0.0:6379->6379/tcp", "cache"),
      ]),
      "c07d5e18f3aa",
    );
    await page.keyboard.press("Control+Shift+R");
    await body.getByText("c07d5e18f3aa", { exact: false }).waitFor();
    const [seen, needed] = await body
      .locator("pre")
      .evaluate((node) => [node.clientWidth, node.scrollWidth]);
    assert.ok(needed > 670, `${needed} px of columns`);
    assert.equal(seen, needed);
    await close();
    // So does a table that a program drew with lines. It can be copied.
    const rule = (left: string, between: string, right: string) =>
      left + Array(4).fill("─".repeat(28)).join(between) + right;
    const row = (...cells: string[]) =>
      `│${cells.map((cell) => ` ${cell}`.padEnd(28)).join("│")}│`;
    const table = [
      rule("┌", "┬", "┐"),
      row("CONTAINER", "IMAGE", "PORTS", "NAMES"),
      rule("├", "┼", "┤"),
      row("5be1f0a7d233", "nginx:1.27", "0.0.0.0:80->80/tcp", "proxy"),
      rule("└", "┴", "┘"),
    ];
    await print(ran(table), "5be1f0a7d233");
    await page.keyboard.press("Control+Shift+R");
    const drawn = body.locator("pre", { hasText: "5be1f0a7d233" });
    await drawn.waitFor();
    assert.deepEqual(
      await drawn.evaluate((node) => [
        node.scrollWidth - node.clientWidth,
        node.tabIndex,
      ]),
      [0, 0],
    );
    await body.getByRole("button", { name: "Copy", exact: true }).click();
    await body.getByRole("button", { name: "Copied" }).waitFor();
    assert.equal(await clipboard(), table.join("\n"));
    await close();
    await page.setViewportSize(windowBefore!);
  }
  // A diagram alone is copied with the fence that other apps need. In
  // the narrowest window each button shows whole, clear of the others and of
  // a long name, also while it says what it copied.
  await print(ran(["flowchart LR", "  A --> B"]), "A --> B");
  await page.keyboard.press("Control+Shift+R");
  await body.locator("img").waitFor();
  const fenced = "```mermaid\nflowchart LR\n  A --> B\n```";
  assert.equal(await copyFor("Notion"), fenced);
  assert.equal((await copyFor("Slack"))!["text/plain"], fenced);
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 450, height: size!.height });
  await copyFor("Slack");
  assert.deepEqual(
    await dialog.locator("header").evaluate((header) => {
      header.querySelector("small")!.textContent = "long-name-".repeat(20);
      const name = header.querySelector("h2");
      const whole = header.getBoundingClientRect();
      const boxes = [name, ...header.querySelectorAll("button")].map((part) =>
        part!.getBoundingClientRect(),
      );
      const outside = boxes.filter(
        (box) => box.left < whole.left || box.right > whole.right,
      ).length;
      const overlaps = boxes.filter((a, at) =>
        boxes
          .slice(at + 1)
          .some(
            (b) =>
              a.left < b.right &&
              b.left < a.right &&
              a.top < b.bottom &&
              b.top < a.bottom,
          ),
      ).length;
      const short = name!.scrollWidth > name!.clientWidth;
      return { outside, overlaps, short };
    }),
    { outside: 0, overlaps: 0, short: true },
  );
  if (process.env.CANOPY_HEADER_SHOT)
    await dialog.screenshot({ path: process.env.CANOPY_HEADER_SHOT });
  await page.setViewportSize(size!);
  // The menu works from the keyboard. Escape closes the menu and leaves the
  // document open, and a second press on the arrow closes the menu too.
  const arrow = dialog.getByRole("button", { name: "More ways to copy" });
  const menu = dialog.getByRole("menu");
  await arrow.press("Enter");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  assert.equal(
    await page.evaluate(() => document.activeElement!.textContent),
    "Copy for Slack",
  );
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  assert(await arrow.evaluate((button) => button.matches(":focus")));
  await arrow.click();
  await menu.waitFor();
  await arrow.click();
  await menu.waitFor({ state: "detached" });
  await arrow.click();
  await body.click({ position: { x: 4, y: 4 } });
  await menu.waitFor({ state: "detached" });
  await close();
  console.log("Browser passed the Markdown preview, code copy and inert HTML");
}
