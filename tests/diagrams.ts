import type { Locator, Page } from "playwright-core";
import assert from "node:assert/strict";

// Mermaid text in the preview is drawn as a diagram, with or without its
// code fence. The drawing is an image, so nothing in it can run.
export async function diagrams(page: Page, origin: string) {
  const dialog = page.getByRole("dialog", { name: "Preview" });
  const figures = dialog.locator(".md-diagram");
  const clipboard = <T = string>() => page.evaluate(() => window.copied as T);
  const show = async (lines: string[]) => {
    await page.goto(origin + "/index.html?platform=mac#tabs");
    await page.reload();
    await page
      .locator('[data-pane="1"][data-focused=true] textarea:focus')
      .waitFor({ state: "attached" });
    await page.evaluate(
      (text: string) => {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            writeText: async (value: string) => void (window.copied = value),
          },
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
  const drawn = (figure: Locator) =>
    figure
      .locator("img")
      .evaluate((img) =>
        (img as HTMLImageElement)
          .decode()
          .then(() => [
            (img as HTMLImageElement).naturalWidth > 0,
            (img as HTMLImageElement).src.slice(0, 5),
          ]),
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
  assert.equal(await figures.count(), 2);
  assert.deepEqual(await drawn(figures.nth(0)), [true, "blob:"]);
  assert.deepEqual(await drawn(figures.nth(1)), [true, "blob:"]);
  assert.deepEqual(
    await figures.evaluateAll((all) => all.map((figure) => figure.ariaLabel)),
    ["Sequence diagram", "Flowchart"],
  );
  assert.equal(await page.locator("script:not([src])").count(), 0);
  assert.equal(await page.evaluate(() => window.pwned), undefined);

  // The enlarged diagram has the other ways to copy it.
  const copySvg = async (from: Locator) => {
    await from.getByRole("button", { name: "More ways to copy" }).click();
    await from.getByRole("menuitem", { name: "Copy SVG" }).click();
    await from.getByRole("button", { name: "Copied SVG" }).waitFor();
  };
  const viewer = page.getByRole("dialog", { name: "Flowchart" });
  await figures.nth(1).getByRole("button", { name: "Enlarge" }).click();
  await copySvg(viewer);
  assert.match(
    (await clipboard())!,
    /^<svg [^>]*class="mermaid mermaid-flowchart"/,
  );
  const wide = Number(/viewBox="\S+ \S+ (\S+)/.exec((await clipboard())!)![1]);
  // As an image it has the background of the dialog, in every corner.
  await page.evaluate(() => {
    navigator.clipboard.write = async ([item]) => {
      const image = await createImageBitmap(await item.getType("image/png"));
      const { width, height } = image;
      const context = Object.assign(document.createElement("canvas"), {
        width,
        height,
      }).getContext("2d");
      context!.drawImage(image, 0, 0);
      const [red, green, blue, alpha] = context!.getImageData(0, 0, 1, 1).data;
      window.copied = { width, corner: [red, green, blue, alpha] };
    };
  });
  await viewer.getByRole("button", { name: "More ways to copy" }).click();
  await viewer.getByRole("menuitem", { name: "Copy image" }).click();
  await viewer.getByRole("button", { name: "Copied image" }).waitFor();
  const image = await clipboard<{ width: number; corner: number[] }>();
  assert.deepEqual(image!.corner, [28, 31, 37, 255]);
  assert.ok(
    Math.abs(image!.width - wide * 2) <= 4,
    `${image!.width} for ${wide}`,
  );
  // The copy key takes the enlarged diagram, and not the document under it.
  await page.keyboard.press("Meta+c");
  await viewer.getByRole("button", { name: "Copied", exact: true }).waitFor();
  assert.match((await clipboard())!, /^flowchart LR\n {4}A\[PTY\]/);
  await page.keyboard.press("Escape");
  await viewer.waitFor({ state: "detached" });
  await figures.nth(0).getByRole("button", { name: "Copy source" }).click();
  await figures.nth(0).getByRole("button", { name: "Copied" }).waitFor();
  assert.equal(
    await clipboard(),
    "sequenceDiagram\n    View->>Session: snapshot()\n    Session-->>View: history",
  );

  // A shell prompt came straight after the bare diagram. It is not drawn.
  await dialog.getByText("demo$ cat flow.md", { exact: true }).waitFor();

  // A diagram with a mistake keeps its source and says what is wrong.
  const broken = dialog.locator(".md-code");
  assert.match(
    (await dialog.getByRole("alert").textContent())!,
    /^Could not draw this diagram\. Error at line 2.*[^.]\. Copy the source and the error, and ask the agent to fix it\.$/,
  );
  await dialog.getByRole("button", { name: "Copy source and error" }).click();
  await broken.getByRole("button", { name: "Copied" }).waitFor();
  assert.match(
    (await clipboard())!,
    /^Could not draw this diagram\. Error at line 2.*\.\n\n```mermaid\nflowchart LR\n {4}A -->\n```$/,
  );
  assert.equal(
    await dialog.locator(".md-code code").textContent(),
    "flowchart LR\n    A -->",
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

  // A selection that is one diagram shows only the diagram, with the whole
  // window for it.
  await show(["  graph TD", "    A[Plan] --> B[Ship]"]);
  const stage = dialog.getByRole("region", { name: "Preview content" });
  await stage.locator("img").waitFor();
  assert.deepEqual(await drawn(stage), [true, "blob:"]);
  assert.equal(await figures.count(), 0);
  assert.equal(await dialog.getByRole("heading").count(), 1);
  await dialog.getByRole("button", { name: "Copy source" }).click();
  assert.equal(await clipboard(), "graph TD\n  A[Plan] --> B[Ship]");

  // One that cannot be drawn is copied with the error, as the message asks,
  // from the header and with the copy key.
  await page.keyboard.press("Escape");
  await show(["flowchart LR", "    A -->"]);
  await dialog.getByRole("alert").waitFor();
  const both =
    /^Could not draw this diagram\. Error at line 2.*\n\n```mermaid\nflowchart LR\n {4}A -->\n```$/;
  const header = dialog.locator("header");
  await header.getByRole("button", { name: "Copy source and error" }).click();
  await header.getByRole("button", { name: "Copied" }).waitFor();
  assert.match((await clipboard())!, both);
  await page.evaluate(() => (window.copied = ""));
  await page.keyboard.press("Meta+c");
  await page.waitForFunction(() => window.copied);
  assert.match((await clipboard())!, both);
  await page.keyboard.press("Escape");
  await show(["  graph TD", "    A[Plan] --> B[Ship]"]);
  await stage.locator("img").waitFor();

  // A small diagram shows at twice its size, and a wide one fits the dialog.
  await copySvg(dialog);
  const own = Number(/viewBox="\S+ \S+ (\S+)/.exec((await clipboard())!)![1]);
  const picture = stage.locator("img");
  const twice = await picture.evaluate(
    (img) => (img as HTMLImageElement).width,
  );
  assert.ok(Math.abs(twice - 2 * own) <= 1, `${twice} for twice ${own}`);
  await show([
    "flowchart LR",
    "  A[Collect the input] --> B[Check each record] --> C[Store the result]",
    "  C --> D[Write the report] --> E[Send the message]",
  ]);
  await picture.waitFor();
  await page.waitForFunction(
    () =>
      (document.querySelector(".picture-stage img") as HTMLImageElement)!.style
        .width,
  );
  const inside = (await picture.boundingBox())!;
  const frame = (await stage.boundingBox())!;
  // The room beside it is the gutter of the header.
  const gutter = inside!.x - frame!.x;
  assert.ok(gutter >= 16 && gutter < 18, `${gutter} beside the diagram`);
  assert.ok(inside!.width > frame!.width - 36, `${inside!.width} wide`);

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
      await (img as HTMLImageElement).decode();
      const canvas = document.createElement("canvas");
      canvas.width = (img as HTMLImageElement).naturalWidth;
      canvas.height = (img as HTMLImageElement).naturalHeight;
      const context = canvas.getContext("2d");
      context!.drawImage(img as HTMLImageElement, 0, 0);
      const { data } = context!.getImageData(0, 0, canvas.width, canvas.height);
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
    (old) =>
      (document.querySelector(".md-diagram img") as HTMLImageElement)!.src !==
      old,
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
