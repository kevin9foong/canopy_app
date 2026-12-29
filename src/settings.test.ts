import { expect, test } from "vitest";
import {
  defaultSettings,
  fontName,
  parseSettings,
  terminalOptions,
  type Settings,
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

test("each stored field of a wrong type or an unknown name gets its default", () => {
  const wrong = [null, [], ["16"], {}, "", "no such name", 7, true, "16"];
  const accepts: Record<keyof Settings, unknown[]> = {
    theme: [],
    darkColours: [],
    lightColours: [],
    // Any text can be the name of a font.
    font: ["no such name", "16"],
    fontSize: [7],
    cursor: [],
    cursorBlink: [true],
    keepAwake: [true],
    optionIsMeta: [true],
    screenReader: [true],
  };
  // A field with a good value beside the damaged one keeps it.
  const beside = (field: keyof Settings) =>
    field === "cursor" ? { cursorBlink: true } : { cursor: "bar" as const };
  for (const field of Object.keys(defaultSettings) as (keyof Settings)[])
    for (const value of wrong.filter((v) => !accepts[field].includes(v)))
      expect(
        parseSettings(JSON.stringify({ ...beside(field), [field]: value })),
        field + ": " + JSON.stringify(value),
      ).toEqual({ ...defaultSettings, ...beside(field) });
});

test("the font size stays inside the range a terminal can show", () => {
  const size = (fontSize: unknown) =>
    parseSettings(JSON.stringify({ fontSize })).fontSize;
  expect([-1e9, 3, 8, 15.6, 32, 400, 1e300].map(size)).toEqual([
    8, 8, 8, 16, 32, 32, 32,
  ]);
  // JSON has no NaN: it stores null. A number too large for a double reads
  // as Infinity.
  expect([NaN, Infinity].map(size)).toEqual([14, 14]);
  expect(parseSettings('{"fontSize":1e999}').fontSize).toBe(14);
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

test("named colours stay only for the kind of window they are for", () => {
  const parse = (stored: object) => {
    const { darkColours, lightColours } = parseSettings(JSON.stringify(stored));
    return [darkColours, lightColours];
  };
  expect(
    parse({ darkColours: "dracula", lightColours: "gruvbox-light" }),
  ).toEqual(["dracula", "gruvbox-light"]);
  // A light set in the dark field, an unknown name and a wrong type all
  // give the colours of Canopy.
  expect(
    parse({ darkColours: "gruvbox-light", lightColours: "dracula" }),
  ).toEqual(["", ""]);
  expect(parse({ darkColours: "no such colours", lightColours: 7 })).toEqual([
    "",
    "",
  ]);
});
