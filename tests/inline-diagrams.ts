import type { Locator, Page } from "playwright-core";
import assert from "node:assert/strict";

const source = [
  "flowchart LR",
  "  A[Agent writes a reply] --> B[The terminal shows its text] --> C{Drawn here}",
  "  C -- Yes --> D[Read it]",
  "  C -- No --> E[Enlarge it]",
].join("\n");
const reply =
  "Look at this:\n\n```mermaid\n" + source + "\n```\n\nThen tell me.";
const block = [
  "    mermaid",
  "    flowchart LR",
  "      A[Agent writes a reply] --> B[The terminal shows its …",
  "      C -- Yes --> D[Read it]",
  "      C -- No --> E[Enlarge it]",
  "     ← ━━━━━━━━━━━━━━━━━━━━━━━━━━━━────── →",
];
const screen = [
  "⏺ Look at this:",
  "",
  ...block,
  "",
  "  Then tell me.",
  "",
  "❯ ",
];

// A diagram that an agent wrote is drawn over its text in the terminal.
export async function inlineDiagrams(
  page: Page,
  origin: string,
  capture: (name: string) => Promise<unknown>,
) {
  const dialog = page.getByRole("dialog", { name: "Preview" });
  const drawing = page.locator(".terminal-diagram");
  const picture = drawing.getByRole("img", { name: "Flowchart" });
  const button = (name: string) =>
    drawing.getByRole("button", { name, exact: true });
  const rows = page.locator('[data-pane="1"] .xterm-rows');
  const asks = () => page.evaluate(() => window.canopyDesk.diagramAsks());
  const print = async (text: string, wait: string) => {
    await page.evaluate((text) => {
      window.canopyFixture.reset(text);
      window.canopyFixture.advance(25);
    }, text);
    await rows.filter({ hasText: wait }).waitFor();
  };
  const show = (lines: string[], wait: string) =>
    print(lines.join("\r\n"), wait);
  const box = (locator: Locator) => locator.boundingBox();
  const row = async (text: string) =>
    box(rows.locator(":scope > div", { hasText: text }).first());

  const before = page.viewportSize()!;
  // Few rows, so that the terminal scrolls.
  await page.setViewportSize({ width: 740, height: 440 });
  await page.goto(origin + "/index.html?platform=mac#tabs");
  await page.reload();
  await page
    .locator('[data-pane="1"][data-focused=true] textarea:focus')
    .waitFor({ state: "attached" });

  // The session file gets the reply only after the screen shows it.
  await show(screen, "Then tell me");
  await page.waitForTimeout(700);
  assert.equal(await drawing.count(), 0);
  await page.evaluate((text) => window.canopyDesk.diagrams([text]), reply);
  await picture.waitFor();
  assert.ok(
    await picture.evaluate((img) =>
      (img as HTMLImageElement).src.startsWith("blob:"),
    ),
  );
  // It covers its own rows, with the label and the scroll bar, and no other.
  const placed = await box(drawing);
  const label = await row("mermaid");
  const bar = await row("←");
  assert.ok(Math.abs(placed!.y - label!.y) < 2, `${placed!.y} ${label!.y}`);
  assert.ok(Math.abs(placed!.y + placed!.height - bar!.y - bar!.height) < 2);
  // A line can take the last column, and none of it shows beside the box.
  const width = (await box(page.locator('[data-pane="1"] .xterm-screen')))!
    .width;
  assert.ok(Math.abs(placed!.x + placed!.width - label!.x - width) < 1);
  await capture?.("inline-diagram");

  // With no room beside the drawing, Source still shows without the pointer.
  const seen = (name: string) =>
    button(name).evaluate((node) => getComputedStyle(node).opacity === "1");
  await page.mouse.move(0, 0);
  assert.ok(await drawing.evaluate((item) => "tight" in item.dataset));
  assert.equal(await seen("Source"), true);
  assert.equal(await seen("Enlarge"), false);
  await picture.hover();
  assert.equal(await seen("Enlarge"), true);

  // Once it is known, nothing asks again.
  const asked = await asks();
  await page.waitForTimeout(1300);
  assert.equal(await asks(), asked);

  // A plain click does nothing. With the command key it opens in Preview.
  await picture.click({ position: { x: 60, y: 30 } });
  assert.equal(await dialog.count(), 0);
  await picture.click({ position: { x: 60, y: 30 }, modifiers: ["Meta"] });
  await dialog.getByRole("img", { name: "Flowchart" }).waitFor();
  assert.equal(await dialog.locator("h2 small").textContent(), "Flowchart");
  await capture?.("inline-diagram-enlarged");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await button("Enlarge").click();
  await dialog.getByRole("img", { name: "Flowchart" }).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });

  // A right-click is for the drawing: it stays, and the menu can enlarge it.
  const menu = page.getByRole("menu", { name: "Pane actions" });
  await picture.click({ position: { x: 60, y: 30 }, button: "right" });
  await menu.waitFor();
  await page.waitForTimeout(200);
  assert.ok(await picture.isVisible(), "the drawing turned to text");
  await menu.getByRole("menuitem", { name: "Enlarge diagram" }).click();
  await dialog.getByRole("img", { name: "Flowchart" }).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  // The menu of the text has no such entry.
  await page
    .locator('[data-pane="1"] .xterm-screen')
    .click({ position: { x: 60, y: 8 }, button: "right" });
  await menu.waitFor();
  assert.equal(await menu.getByText("Enlarge diagram").count(), 0);
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });

  // The text is one click away, and the terminal keeps the keys.
  await page.locator('[data-pane="1"] textarea').focus();
  await button("Source").click();
  await picture.waitFor({ state: "hidden" });
  assert.ok(
    await page
      .locator('[data-pane="1"] textarea')
      .evaluate((area) => area === document.activeElement),
  );
  await capture?.("inline-diagram-source");
  await button("Diagram").click();
  await picture.waitFor();

  // A selection shows the text that it takes.
  await page.keyboard.press("Meta+a");
  await picture.waitFor({ state: "hidden" });
  // Preview of that selection has the diagram whole, without the cut.
  await page.keyboard.press("Meta+Shift+R");
  await dialog.getByRole("img", { name: "Flowchart" }).waitFor();
  assert.equal(await dialog.getByText("…").count(), 0);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await page
    .locator('[data-pane="1"] .xterm-screen')
    .click({ position: { x: 5, y: 5 } });
  await picture.waitFor();

  // So does Find.
  await page.keyboard.press("Meta+f");
  await picture.waitFor({ state: "hidden" });
  await page.keyboard.press("Escape");
  await picture.waitFor();

  // It follows its rows out of the screen and back.
  const top = () => drawing.evaluate((item) => item.getBoundingClientRect().y);
  const above = await top();
  await page.evaluate(() => {
    window.canopyFixture.output("\r\n".repeat(20) + "more");
    window.canopyFixture.advance(25);
  });
  await rows.filter({ hasText: "more" }).waitFor();
  await drawing.waitFor({ state: "detached" });
  await page.keyboard.press("Meta+Home");
  await picture.waitFor();
  assert.ok(Math.abs((await top()) - above) < 2);
  // The wheel over the drawing moves the terminal, and the drawing with it.
  await picture.hover();
  await page.mouse.wheel(0, 60);
  await page.waitForFunction(
    (above) =>
      document.querySelector(".terminal-diagram")!.getBoundingClientRect().y <
      above - 10,
    above,
  );

  // A program with the whole screen shows only its end. The picture is as
  // large as before, and its first rows are above the screen.
  await print(
    "\x1b[?1049h\x1b[H" + [...block.slice(2), "", "  End."].join("\r\n"),
    "End.",
  );
  await page.waitForFunction(() => {
    const item = document.querySelector(".terminal-diagram");
    const figure = item?.querySelector("figure");
    return (
      figure &&
      figure.getBoundingClientRect().y < item!.getBoundingClientRect().y - 20
    );
  });
  await capture?.("inline-diagram-cut");

  // The same words in an editor, which no agent wrote, stay as they are.
  await show(["graph TD", "  X[Mine] --> Y[Too]", "~", "~"], "Mine");
  await page.waitForTimeout(600);
  assert.equal(await drawing.count(), 0);

  // A chart that runs down is turned to the side when that makes it larger.
  // It opens as it is in the terminal, and larger. A copy has the text that
  // the agent wrote.
  const down = [
    "flowchart TD",
    "  A[Plan the work] --> B[Write the test]",
    "  B --> C[Write the code] --> D[Run it all]",
  ];
  await page.evaluate(
    (text: string) => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (value: string) => void (window.copied = value),
        },
      });
      window.canopyDesk.diagrams([text]);
    },
    "```mermaid\n" + down.join("\n") + "\n```",
  );
  await show(
    ["  mermaid", ...down.map((line) => "  " + line), "", "  Drawn."],
    "Drawn.",
  );
  await picture.waitFor();
  const shape = (image: Locator) =>
    image.evaluate(async (img) => {
      await (img as HTMLImageElement).decode();
      const ratio =
        (img as HTMLImageElement).naturalWidth /
        (img as HTMLImageElement).naturalHeight;
      const { width, height } = img.getBoundingClientRect();
      return { ratio, width: Math.min(width, height * ratio) };
    });
  const here = await shape(picture);
  assert.ok(here.ratio > 2, `${here.ratio} times as wide as it is high`);
  await picture.hover();
  await button("Enlarge").click();
  const large = dialog.getByRole("img", { name: "Flowchart" });
  await large.waitFor();
  const opened = await shape(large);
  assert.equal(opened.ratio, here.ratio);
  assert.ok(
    opened.width > here.width * 1.2,
    `${opened.width} from ${here.width}`,
  );
  await dialog.getByRole("button", { name: "Copy source" }).click();
  await page.waitForFunction(
    (text: string) => window.copied === text,
    down.join("\n"),
  );
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });

  // A drawing whose words nobody could read leaves the text in its place, with
  // the way to the picture over it. The person can still ask for the drawing.
  const services = [
    "architecture-beta",
    "  group api(cloud)[Export service]",
    "  service db(database)[Responses] in api",
    "  service disk(disk)[Object store] in api",
    "  service server(server)[Worker] in api",
    "  db:L -- R:server",
    "  disk:T -- B:server",
  ];
  await page.evaluate(
    (text: string) => window.canopyDesk.diagrams([text]),
    "```mermaid\n" + services.join("\n") + "\n```",
  );
  await show(
    ["  mermaid", ...services.map((line) => "  " + line), "", "  Built."],
    "Built.",
  );
  await button("Diagram").waitFor();
  const small = drawing.locator("img");
  assert.equal(await small.isVisible(), false);
  assert.equal(await seen("Enlarge"), true);
  await button("Diagram").click();
  await small.waitFor();
  await button("Source").click();
  await small.waitFor({ state: "hidden" });
  await button("Enlarge").click();
  await dialog.getByRole("img", { name: "Architecture diagram" }).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });

  // A diagram that cannot be drawn stays as text.
  const broken = "flowchart LR\n    A -->";
  await page.evaluate(
    (text: string) => window.canopyDesk.diagrams([text]),
    "```mermaid\n" + broken + "\n```",
  );
  await show(
    ["  mermaid", "  flowchart LR", "      A -->", "", "  Done."],
    "Done.",
  );
  await page.waitForTimeout(800);
  assert.equal(await drawing.count(), 0);
  await page.setViewportSize(before!);
}
