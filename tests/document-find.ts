import type { Page } from "playwright-core";
import assert from "node:assert/strict";

// The Find key of the app looks for a word in the document that Preview
// shows, with the bar and the keys of Find in the terminal.
export async function documentFind(
  page: Page,
  origin: string,
  capture: (name: string) => Promise<unknown>,
) {
  const dialog = page.getByRole("dialog", { name: "Preview" });
  const body = dialog.getByRole("region", { name: "Preview content" });
  const field = dialog.getByLabel("Find in document");
  const button = (name: string) =>
    dialog.getByRole("button", { name, exact: true });
  const press = (keys: string) => page.keyboard.press(keys);
  const fill = Array.from({ length: 12 }, (_, at) => `Row ${at}.\r\n`);
  const text = [
    "# The first needle",
    "",
    ...fill,
    "A nee**dle** in two parts, and one that goes over the end of a line: a long",
    "needle.",
    "",
    ...fill,
    "```sh",
    "echo " + "wide ".repeat(40) + "needle",
    "```",
    "",
    ...fill,
    "| Name | Word |",
    "| --- | --- |",
    "| Last | Needle |",
    "",
    ...fill,
  ].join("\r\n");
  // The count of the bar, the words around the current match, and that a
  // person can see the match: inside the document and not under the bar.
  const at = async (count: string, around?: string) => {
    const read = () =>
      page.evaluate(() => {
        const dialog = document.querySelector("dialog.preview");
        const bar = dialog!.querySelector(".terminal-find");
        const [match] = CSS.highlights.get("preview-current") ?? [];
        const seen = [bar!.querySelector("span")!.textContent];
        if (!match) return seen;
        const { left, right, top, bottom } = (
          match as Range
        ).getBoundingClientRect();
        const clear = [
          [left + 1, top + 2],
          [right - 1, bottom - 2],
        ].every(([x, y]: number[]) => {
          const part = match.startContainer.parentElement;
          const hit = document.elementFromPoint(x, y);
          return hit?.contains(part) || part!.contains(hit);
        });
        const block =
          match.startContainer.parentElement!.closest("h3, h4, p, pre, td");
        return [...seen, clear, block!.textContent.replace(/\s+/g, " ").trim()];
      });
    let seen;
    for (let n = 0; n < 60; n++) {
      seen = await read();
      if (seen[0] === count && seen[1] !== false && !around) return;
      if (
        seen[0] === count &&
        seen[1] &&
        (seen[2] as string)?.endsWith(around!)
      )
        return;
      await page.waitForTimeout(50);
    }
    assert.deepEqual(seen, [count, true, around]);
  };
  const open = async (query: string, chord: string, source = text) => {
    await page.goto(origin + "/index.html" + query + "#tabs");
    await page.reload();
    await page
      .locator('[data-pane="1"][data-focused=true] textarea:focus')
      .waitFor({ state: "attached" });
    await page.evaluate((text) => {
      window.canopyFixture.reset(text);
      window.canopyFixture.advance(25);
    }, source);
    await page
      .locator(".xterm-rows")
      .filter({ hasText: source.trim().split("\r\n").at(-1) })
      .waitFor();
    await press(query ? "Meta+a" : "Control+Shift+a");
    await press(chord);
    await dialog.waitFor();
  };

  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 1120, height: 720 });
  await open("?platform=mac", "Meta+Shift+R");
  assert.equal(await field.isVisible(), false);
  // A button shows that Find is there, and its key.
  assert.equal(
    await button("Find").getAttribute("title"),
    "Find in this document (⌘F)",
  );
  await button("Find").click();
  await field.waitFor();
  await page.keyboard.type("needle");
  // A document is read down: Enter goes to the next match, and the last one
  // leads to the first.
  await at("1 of 5", "The first needle");
  await press("Enter");
  const long =
    "A needle in two parts, and one that goes over the end of a line: a long needle.";
  await at("2 of 5", long);
  await press("Meta+g");
  await at("3 of 5", long);
  await button("Next match").click();
  await at("4 of 5", "wide needle");
  await capture("document-find");
  // Find opens again with the last word and its match.
  await press("Escape");
  await press("Meta+f");
  await at("4 of 5", "wide needle");
  await press("Enter");
  await at("5 of 5", "Needle");
  await press("Enter");
  await at("1 of 5", "The first needle");
  await press("Shift+Enter");
  await at("5 of 5", "Needle");
  await press("Meta+Shift+g");
  await at("4 of 5", "wide needle");
  await button("Previous match").click();
  await at("3 of 5", long);

  // A capital letter asks for the same case.
  await field.fill("Needle");
  await at("1 of 1", "Needle");
  // When only that hides a word, the bar says so in the words of the terminal.
  await field.fill("Echo");
  await at("No matches. Try small letters.");
  await field.fill("Haystack");
  await at("No matches");
  // The words of the page around the document are not in it.
  await field.fill("copy");
  await at("No matches");

  // The search starts where the person reads.
  await press("Escape");
  await body.evaluate((body) => (body.scrollTop = body.scrollHeight));
  await press("Meta+f");
  await field.fill("row 3.");
  await at("4 of 4", "Row 3.");

  // The copy key takes the match. This never reaches the clipboard of the
  // computer.
  await field.evaluate((field) =>
    (field as HTMLInputElement).setSelectionRange(6, 6),
  );
  assert.equal(
    await page.evaluate(() => {
      const event = new ClipboardEvent("copy", {
        clipboardData: new DataTransfer(),
        bubbles: true,
        cancelable: true,
      });
      document.activeElement!.dispatchEvent(event);
      return event.clipboardData!.getData("text/plain");
    }),
    "Row 3.",
  );

  // Escape closes Find, and leaves the document at the match. The next one
  // closes the document.
  const top = await body.evaluate((body) => body.scrollTop);
  await press("Escape");
  await field.waitFor({ state: "hidden" });
  assert.equal(await dialog.isVisible(), true);
  assert.equal(await body.evaluate((body) => body.scrollTop), top);
  assert.equal(
    await body.evaluate((body) => body === document.activeElement),
    true,
  );
  assert.equal(
    await page.evaluate(() => CSS.highlights.has("preview-match")),
    false,
  );
  // A click on the document closes Find too.
  await press("Meta+f");
  await field.waitFor();
  await body.click({ position: { x: 40, y: 200 } });
  await field.waitFor({ state: "hidden" });
  await press("Escape");
  await dialog.waitFor({ state: "detached" });

  // The words of a drawing are found too. It is one match, with a frame, and
  // the words of its source that it does not show are not found.
  const drawing = [
    "# Flow",
    "",
    ...fill,
    ...fill,
    "```mermaid",
    "flowchart LR",
    "  A[Gateway] --> B[Read the pages of the form] --> C[Gateway]",
    "```",
    "",
    "After the gateway.",
    "",
    ...fill,
  ].join("\r\n");
  await open("?platform=mac", "Meta+Shift+R", drawing);
  const drawn = body.locator("img");
  await drawn.waitFor({ state: "attached" });
  await press("Meta+f");
  await page.keyboard.type("gateway");
  await at("1 of 2");
  assert.equal(await drawn.getAttribute("data-found"), "current");
  assert.equal(
    await page.evaluate(() => CSS.highlights.get("preview-current")!.size),
    0,
    "a highlight covers the drawing",
  );
  const [picture, view] = await Promise.all([
    drawn.boundingBox(),
    body.boundingBox(),
  ]);
  assert.ok(
    picture!.y >= view!.y &&
      picture!.y + picture!.height <= view!.y + view!.height,
    "the drawing is out of view",
  );
  await press("Enter");
  await at("2 of 2", "After the gateway.");
  assert.equal(await drawn.getAttribute("data-found"), "");
  // A label that folds in the drawing is whole for a search.
  await field.fill("the pages of the form");
  await at("1 of 1");
  await field.fill("flowchart");
  await at("No matches");
  assert.equal(await drawn.getAttribute("data-found"), null);
  await press("Escape");
  await press("Escape");
  await dialog.waitFor({ state: "detached" });

  // A diagram on its own goes to the label with the word, and frames it. This
  // one is far wider than the window.
  const steps = Array.from({ length: 30 }, (_, at) =>
    [1, 2].map((by) => `  N${at}[Step ${at}] --> N${2 * at + by}`),
  );
  const tree = ["flowchart TD", ...steps.flat(), "  N60[The last step]"];
  await open("?platform=mac", "Meta+Shift+R", tree.join("\r\n"));
  const stage = dialog.locator(".picture-stage");
  const within = dialog.getByLabel("Find in diagram");
  const found = dialog.locator('[data-found="current"]');
  const counts = (text: string) =>
    dialog.locator(".terminal-find").getByText(text, { exact: true }).waitFor();
  const zoom = () => dialog.locator(".zoom-scale").innerText();
  await stage.locator("img").waitFor();
  assert.equal(await zoom(), "100%");
  assert.equal(
    await button("Find").getAttribute("title"),
    "Find in this diagram (⌘F)",
  );
  await press("Meta+f");
  await within.waitFor();
  await page.keyboard.type("step 2");
  await counts("1 of 11");
  await page.keyboard.type("9");
  await counts("1 of 1");
  // A digit is a part of the word, and no key of the zoom.
  await page.keyboard.type("0");
  await counts("No matches");
  await press("Backspace");
  await counts("1 of 1");
  assert.equal(await zoom(), "100%");
  // The frame is in view, and over the box of that step in the drawing.
  const framed = async () => {
    const [mark, seen] = await Promise.all([
      found.boundingBox(),
      stage.boundingBox(),
    ]);
    assert.ok(
      mark!.x >= seen!.x &&
        mark!.y >= seen!.y &&
        mark!.x + mark!.width <= seen!.x + seen!.width &&
        mark!.y + mark!.height <= seen!.y + seen!.height,
      "the label is out of view",
    );
    const sheet = await stage.locator("img").boundingBox();
    return (mark!.x + mark!.width / 2 - sheet!.x) / sheet!.width;
  };
  const place = await framed();
  await button("More ways to copy").click();
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => void (window.copied = text) },
    }),
  );
  await dialog.getByRole("menuitem", { name: "Copy SVG" }).click();
  await page.waitForFunction(() =>
    (window.copied as string | undefined)?.startsWith("<svg"),
  );
  const middle = await page.evaluate(() => {
    const drawing = new DOMParser().parseFromString(
      window.copied as string,
      "image/svg+xml",
    );
    const box = [...drawing.querySelectorAll(".node")].find(
      (node) => node.textContent.trim() === "Step 29",
    );
    const x = /translate\(([\d.]+)/.exec(box!.getAttribute("transform")!)![1];
    const [, , width] = drawing.documentElement
      .getAttribute("viewBox")!
      .split(" ");
    return { part: Number(x) / Number(width), width: Number(width) };
  });
  assert.ok(middle.width > 3000, `the drawing is ${middle.width} px wide`);
  // The image has the size of the drawing, so its boxes are where they were.
  const own = await stage
    .locator("img")
    .evaluate((image) => (image as HTMLImageElement).naturalWidth);
  assert.ok(Math.abs(own - middle.width) <= 1, `the image is ${own} px wide`);
  assert.ok(
    Math.abs(place - middle.part) * middle.width < 2,
    `the frame is at ${place * middle.width} px, and the box at ${middle.part * middle.width} px`,
  );
  // The word is still there, also after the zoom changes. Esc leaves the
  // diagram open, with the keyboard and no frame.
  await press("Meta+f");
  await counts("1 of 1");
  await button("Zoom in").click();
  assert.equal(await zoom(), "125%");
  assert.equal(await found.count(), 1);
  await press("Meta+0");
  await framed();
  await press("Escape");
  await within.waitFor({ state: "hidden" });
  assert.equal(await dialog.locator("[data-found]").count(), 0);
  assert.ok(await stage.evaluate((node) => node === document.activeElement));
  await press("Escape");
  await dialog.waitFor({ state: "detached" });

  // So does a diagram that a person enlarged from a document.
  await open(
    "?platform=mac",
    "Meta+Shift+R",
    "# Steps\r\n\r\n```mermaid\r\nflowchart LR\r\n  A[Plan it] --> B[Ship it]\r\n```\r\n\r\nThe end.",
  );
  await button("Enlarge").click();
  const large = page.getByRole("dialog", { name: "Flowchart" });
  await large.getByRole("button", { name: "Find", exact: true }).click();
  await page.keyboard.type("ship");
  await large.getByText("1 of 1", { exact: true }).waitFor();
  assert.equal(
    await large.locator('[data-found="current"]').getAttribute("data-words"),
    "Ship it",
  );
  for (const open of [large, dialog]) {
    if (open === large) await press("Escape");
    await press("Escape");
    await open.waitFor({ state: "detached" });
  }

  // Ctrl+F is the key of every other app on Windows.
  await open("", "Control+Shift+R");
  await press("Control+f");
  await field.waitFor();
  await press("Escape");
  await press("Control+Shift+f");
  await field.fill("needle");
  await at("1 of 5", "The first needle");
  await button("Close find").click();
  await field.waitFor({ state: "hidden" });
  assert.equal(await dialog.isVisible(), true);
  await press("Escape");
  await dialog.waitFor({ state: "detached" });
  if (size) await page.setViewportSize(size);
  console.log("Browser passed Find in a document");
}
