import { expect, test } from "vitest";
import {
  defaultSettings,
  fontName,
  parseSettings,
  terminalOptions,
} from "./settings";

test("missing and invalid stored fields fall back one by one", () => {
  expect(parseSettings(null)).toEqual(defaultSettings);
  expect(parseSettings("not json")).toEqual(defaultSettings);
  expect(parseSettings("[1]")).toEqual(defaultSettings);
  expect(
    parseSettings(
      JSON.stringify({
        theme: "sepia",
        font: 7,
        fontSize: "big",
        cursor: "bar",
        cursorBlink: "yes",
        optionIsMeta: true,
        screenReader: 1,
        extra: 1,
      }),
    ),
  ).toEqual({ ...defaultSettings, cursor: "bar", optionIsMeta: true });
  expect(parseSettings('{"screenReader":true}').screenReader).toBe(true);
});

test("the font size stays inside the range a terminal can show", () => {
  const size = (fontSize: unknown) =>
    parseSettings(JSON.stringify({ fontSize })).fontSize;
  expect([3, 8, 15.6, 32, 400].map(size)).toEqual([8, 8, 16, 32, 32]);
});

test("a font name cannot break out of the font list", () => {
  expect(fontName("  Fira   Code  ")).toBe("Fira Code");
  expect(fontName('x", serif; } body { color: red')).toBe(
    "x serif body color: red",
  );
  expect(fontName("a".repeat(200))).toHaveLength(80);
});

test("terminal options keep the built-in font as the fallback", () => {
  expect(terminalOptions(defaultSettings)).toMatchObject({
    fontSize: 14,
    cursorStyle: "block",
    cursorBlink: false,
    macOptionIsMeta: false,
  });
  expect(terminalOptions(defaultSettings).fontFamily).toMatch(
    /^"JetBrains Mono"/,
  );
  expect(
    terminalOptions({ ...defaultSettings, font: "Menlo", fontSize: 16 }),
  ).toMatchObject({
    fontFamily: expect.stringMatching(/^"Menlo", "JetBrains Mono"/),
    fontSize: 16,
  });
});
