import assert from "node:assert/strict";

// Mermaid text in the preview is drawn as a diagram, with or without its
// code fence. The drawing is an image, so nothing in it can run.
export async function diagrams(page, origin) {
  const dialog = page.getByRole("dialog", { name: "Preview" });
  const figures = dialog.locator(".md-diagram");
  const clipboard = () => page.evaluate(() => window.copied);
  const show = async (lines) => {
    await page.goto(origin + "/index.html?platform=mac#tabs");
    await page.reload();
    await page
      .locator('[data-pane="1"][data-focused=true] textarea:focus')
      .waitFor({ state: "attached" });
    await page.evaluate(
      (text) => {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: { writeText: async (value) => void (window.copied = value) },
        });
        window.canopyFixture.reset(text);
        window.canopyFixture.advance(25);
      },
      lines.join("\r\n") + "\r\n",
    );
    await page
      .locator(".xterm-rows")
      .filter({ hasText: lines.at(-1) })
      .waitFor();
    await page.keyboard.press("Meta+a");
    await page.keyboard.press("Meta+Shift+R");
    await dialog.waitFor();
  };
  const drawn = (figure) =>
    figure
      .locator("img")
      .evaluate((img) =>
        img.decode().then(() => [img.naturalWidth > 0, img.src.slice(0, 5)]),
      );

  await show([
    "The restore path:",
    "",
    "sequenceDiagram",
    "    View->>Session: snapshot()",
    "    Session-->>View: history",
    "demo$ cat flow.md",
    "```mermaid",
    "flowchart LR",
    '    A[PTY] --> B["<script>window.pwned = 1</script>"]',
    "```",
    "",
    "```mermaid",
    "flowchart LR",
    "    A -->",
    "```",
    "",
    "pie is not a diagram here",
  ]);

  // The bare diagram and the fenced one are both drawn.
  await figures.locator("img").nth(1).waitFor();
  assert.equal(await figures.count(), 3);
  assert.deepEqual(await drawn(figures.nth(0)), [true, "blob:"]);
  assert.deepEqual(await drawn(figures.nth(1)), [true, "blob:"]);
  assert.deepEqual(
    await figures.locator("figcaption > span:first-child").allTextContents(),
    ["mermaid · sequence", "mermaid · flowchart", "mermaid"],
  );
  assert.equal(await page.locator("script:not([src])").count(), 0);
  assert.equal(await page.evaluate(() => window.pwned), undefined);

  await figures.nth(1).getByRole("button", { name: "Copy SVG" }).click();
  await figures.nth(1).getByRole("button", { name: "Copied" }).waitFor();
  assert.match(
    await clipboard(),
    /^<svg [^>]*class="mermaid mermaid-flowchart"/,
  );
  await figures.nth(0).getByRole("button", { name: "Copy source" }).click();
  await figures.nth(0).getByRole("button", { name: "Copied" }).waitFor();
  assert.equal(
    await clipboard(),
    "sequenceDiagram\n    View->>Session: snapshot()\n    Session-->>View: history",
  );

  // A shell prompt came straight after the bare diagram. It is not drawn.
  await dialog.getByText("demo$ cat flow.md", { exact: true }).waitFor();

  // A diagram with a mistake keeps its source and says what is wrong.
  const broken = figures.nth(2);
  assert.match(
    await broken.getByRole("alert").textContent(),
    /^Could not draw this diagram\. Error at line 2.*[^.]\. Copy the source and the error, and ask the agent to fix it\.$/,
  );
  await broken.getByRole("button", { name: "Copy source and error" }).click();
  await broken.getByRole("button", { name: "Copied" }).waitFor();
  assert.match(
    await clipboard(),
    /^Could not draw this diagram\. Error at line 2.*\.\n\n```mermaid\nflowchart LR\n {4}A -->\n```$/,
  );
  assert.equal(await broken.locator("img").count(), 0);
  assert.equal(
    await broken.locator("code").textContent(),
    "flowchart LR\n    A -->",
  );
  assert.equal(
    await broken.getByRole("button", { name: "Copy SVG" }).count(),
    0,
  );
  await dialog.getByText("pie is not a diagram here").waitFor();

  // One of no known kind says so in plain words.
  await show([
    "```mermaid",
    "flowchrt LR",
    "    A --> B",
    "```",
    "",
    "The end",
  ]);
  await dialog
    .getByText(
      "Could not draw this diagram. Its first line does not name a kind of diagram, such as “flowchart LR”. Copy the source and the error, and ask the agent to fix it.",
      { exact: true },
    )
    .waitFor();

  // A selection that is one diagram shows only the diagram.
  await show(["  graph TD", "    A[Plan] --> B[Ship]"]);
  await figures.locator("img").waitFor();
  assert.equal(await figures.count(), 1);
  assert.deepEqual(await drawn(figures), [true, "blob:"]);
  await dialog
    .locator("header")
    .getByRole("button", { name: "Copy source" })
    .click();
  assert.equal(await clipboard(), "graph TD\n  A[Plan] --> B[Ship]");

  // A small diagram shows at its own size, and a wide one fits the dialog.
  await figures.getByRole("button", { name: "Copy SVG" }).click();
  await figures.getByRole("button", { name: "Copied" }).waitFor();
  const own = Number(/viewBox="\S+ \S+ (\S+)/.exec(await clipboard())[1]);
  const picture = figures.locator("img");
  assert.equal(await picture.evaluate((img) => img.width), Math.round(own));
  await show([
    "flowchart LR",
    "  A[Collect the input] --> B[Check each record] --> C[Store the result]",
    "  C --> D[Write the report] --> E[Send the message] --> F[Close the job]",
  ]);
  await picture.waitFor();
  const inside = await picture.boundingBox();
  const frame = await figures.boundingBox();
  assert.ok(inside.x >= frame.x, `${inside.x} left of ${frame.x}`);
  assert.ok(inside.x + inside.width <= frame.x + frame.width);
  assert.ok(inside.width > frame.width - 4, `${inside.width} wide`);

  // Text after the diagram is laid out as a document.
  await show([
    "flowchart LR",
    "  A --> B",
    "",
    "## Notes",
    "",
    "- **one**",
    "- two",
  ]);
  await figures.locator("img").waitFor();
  assert.equal(await figures.count(), 1);
  await dialog.getByRole("heading", { name: "Notes" }).waitFor();
  assert.deepEqual(await dialog.locator("li").allTextContents(), [
    "one",
    "two",
  ]);
  await dialog.getByRole("button", { name: "Copy Markdown" }).waitFor();

  // The theme of the computer changes under an open document. The drawing
  // takes the new colours.
  const light = () =>
    figures.locator("img").evaluate(async (img) => {
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const context = canvas.getContext("2d");
      context.drawImage(img, 0, 0);
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      // The middle pixel of all that are not clear.
      const seen = [];
      for (let at = 0; at < data.length; at += 4)
        if (data[at + 3] > 200) seen.push(data[at + 1]);
      return seen.sort((a, b) => a - b)[seen.length >> 1] > 128;
    });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() =>
    localStorage.setItem(
      "canopy.settings.v1",
      JSON.stringify({ theme: "system" }),
    ),
  );
  await show([
    "The plan:",
    "",
    "flowchart LR",
    "  A[Plan the work] --> B[Ship the work]",
  ]);
  await figures.locator("img").waitFor();
  assert.equal(await light(), false);
  const old = await figures.locator("img").getAttribute("src");
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForFunction(
    (old) => document.querySelector(".md-diagram img").src !== old,
    old,
  );
  assert.equal(await light(), true);
  await page.emulateMedia({ colorScheme: null });
  await page.evaluate(() => localStorage.clear());

  // A listing is not a diagram because its first name is a diagram word.
  await show(["architecture", "docs", "src"]);
  await dialog.locator("p").filter({ hasText: "architecture" }).waitFor();
  assert.equal(await figures.count(), 0);
  console.log(
    "Browser passed Mermaid diagrams, bare and fenced, as inert images",
  );
}
