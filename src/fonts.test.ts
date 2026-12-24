import { expect, test } from "vitest";
import { loadFonts } from "./fonts";

function fontSet(fail: (font: string) => boolean) {
  const requested: string[] = [];
  const fonts = {
    load(font: string) {
      requested.push(font);
      return fail(font)
        ? Promise.reject(Error("missing"))
        : Promise.resolve([]);
    },
  } as unknown as FontFaceSet;
  return { fonts, requested };
}

test("loads every terminal face before the terminal measures a cell", async () => {
  const { fonts, requested } = fontSet(() => false);
  await loadFonts(fonts);
  expect(requested).toEqual([
    '400 14px "JetBrains Mono"',
    '700 14px "JetBrains Mono"',
    'italic 400 14px "JetBrains Mono"',
    'italic 700 14px "JetBrains Mono"',
    '14px "Symbols Nerd Font Mono"',
  ]);
});

test("still resolves when a face fails, so the app can start", async () => {
  const { fonts } = fontSet((font) => font.includes("italic"));
  await expect(loadFonts(fonts)).resolves.toBeUndefined();
});
