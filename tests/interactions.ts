import type { Desktop } from "./harness.ts";
import assert from "node:assert/strict";
import { copyFileSync } from "node:fs";
import { join } from "node:path";

export async function interactions({
  page,
  grid,
  prompt,
  send,
  until,
  native,
  capture,
  dir,
}: Desktop & { native(action: string): Buffer }) {
  copyFileSync("tests/interactive.cjs", join(dir, "i.cjs"));
  await prompt();
  const size = async () => {
    await send("cls");
    await until(
      "previous grid cleared",
      async () =>
        !(await grid()).lines.some((line) => line.startsWith("Grid ")),
    );
    await send("node i.cjs");
    const g = await until("grid dimensions", async () => {
      const g = await grid();
      return g.lines.some((line) => /^Grid \d+x\d+$/.test(line)) && g;
    });
    const [, cols, rows] = g.lines
      .find((line) => line.startsWith("Grid "))!
      .match(/^Grid (\d+)x(\d+)$/)!;
    assert.equal(Number(rows), g.lines.length);
    await prompt();
    return { cols: Number(cols), rows: Number(rows) };
  };
  const initial = await size();
  await send("node i.cjs paste");
  const ready = await until("raw input", async () => {
    const g = await grid();
    return g.lines.includes("Raw input ready") && g;
  });
  assert.deepEqual(ready.lines.filter(Boolean), [
    "CNP>node i.cjs",
    `Grid ${initial.cols}x${initial.rows}`,
    "CNP>node i.cjs paste",
    "Copy [Canopy]",
    "Unicode  café  東京  λ",
    "Raw input ready",
  ]);
  // Confine the clipboard to this fresh WebView, including browser defaults.
  await page.evaluate(() => {
    let value = "";
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text: string) => {
          value = text;
        },
        readText: async () => value,
      },
    });
    for (const type of ["copy", "paste"])
      window.addEventListener(
        type,
        (event) => {
          event.preventDefault();
          event.stopImmediatePropagation();
        },
        true,
      );
  });
  const screen = page.locator(".xterm-screen");
  const box = (await screen.boundingBox())!;
  const cell = box!.width / initial.cols;
  const y =
    box!.y +
    ((ready.lines.indexOf("Copy [Canopy]") + 0.5) * box!.height) / initial.rows;
  await page.mouse.move(box!.x + 6 * cell, y);
  await page.mouse.down();
  await page.mouse.move(box!.x + 12 * cell, y, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.press("Control+Shift+c");
  await until("selected word copied", () =>
    page.evaluate(
      async () => (await navigator.clipboard.readText()) === "Canopy",
    ),
  );
  await capture("selection");
  await page.evaluate(async () => {
    await navigator.clipboard.writeText(
      (await navigator.clipboard.readText()) + "\nsecond line\r\nEND",
    );
    const read = navigator.clipboard.readText;
    navigator.clipboard.readText = () =>
      new Promise((resolve) => {
        window.finishPaste = () => resolve(read());
      });
  });
  await page.keyboard.press("Control+Shift+v");
  await page.keyboard.press("Enter");
  await page.evaluate(() => window.finishPaste());
  // This program does not ask for bracketed paste, so Canopy asks first.
  await page
    .getByRole("dialog", { name: "Paste 3 lines?" })
    .getByRole("button", { name: "Paste", exact: true })
    .click();
  assert((await prompt()).lines.includes("Paste verified"));
  console.log(
    "Unicode, mouse selection, in-memory copy and multiline raw paste passed",
  );

  const font = () =>
    page
      .locator(".xterm-rows")
      .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  const baseline = await font();
  const refit = async (
    key: string | null,
    change: (font: number, rows: number) => boolean,
  ) => {
    if (key) await page.keyboard.press("Control+" + key);
    else native("resize");
    await until("terminal refit " + key, async () =>
      change(await font(), (await grid()).lines.length),
    );
    return size();
  };
  const larger = await refit("=", (f) => f > baseline);
  assert(larger.cols < initial.cols);
  await capture("zoom");
  assert.deepEqual(await refit("-", (f) => f === baseline), initial);
  const smaller = await refit("-", (f) => f < baseline);
  assert(smaller.cols > initial.cols);
  assert.deepEqual(await refit("0", (f) => f === baseline), initial);
  const resized = await refit(null, (_, rows) => rows !== initial.rows);
  assert.notEqual(resized.cols, initial.cols);
  console.log("Font zoom and native refit", {
    initial,
    larger,
    smaller,
    resized,
  });

  await send("node i.cjs scroll");
  await until("record 300", async () =>
    (await grid()).lines.includes("Record 300"),
  );
  const bottom = await prompt();
  const bounds = (await screen.boundingBox())!;
  await page.mouse.move(
    bounds!.x + bounds!.width / 2,
    bounds!.y + bounds!.height / 2,
  );
  await page.mouse.wheel(0, -480);
  const earlier = await until("earlier records", async () => {
    const { lines } = await grid();
    return (
      lines[0] !== bottom.lines[0] &&
      !lines.includes("Record 300") &&
      lines.every((l) => /^Record \d+$/.test(l)) &&
      lines
    );
  });
  const start = Number(earlier[0].split(" ")[1]);
  assert(start < Number(bottom.lines[0].split(" ")[1]));
  assert.deepEqual(
    earlier,
    earlier.map((_, i) => "Record " + (start + i)),
  );
  await capture("scrollback");
  await page.mouse.wheel(0, 1200);
  assert.deepEqual((await prompt()).lines, bottom.lines);
  console.log("Wheel scroll and return verified", earlier[0], bottom.lines[0]);
}
