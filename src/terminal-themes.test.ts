import { expect, test } from "vitest";
import { colourThemes, contrast, findColours } from "./terminal-themes";

test("every named set has all its colours, and text that reads on its background", () => {
  expect(new Set(colourThemes.map((c) => c.id)).size).toBe(colourThemes.length);
  for (const { id, light, theme } of colourThemes) {
    const values = Object.values(theme);
    expect(values, id).toHaveLength(22);
    for (const value of values) expect(value, id).toMatch(/^#[0-9a-f]{6}$/);
    expect(contrast(theme.foreground, theme.background), id).toBeGreaterThan(
      4.5,
    );
    // The character under a block cursor reads on the cursor.
    expect(contrast(theme.cursorAccent!, theme.cursor!), id).toBeGreaterThan(3);
    // A set for a light window has a light background.
    expect(contrast(theme.background, "#000000") > 10, id).toBe(light);
  }
});

test("a set is found only for the kind of window it is for", () => {
  expect(findColours("dracula", false)?.name).toBe("Dracula");
  expect(findColours("dracula", true)).toBeUndefined();
  expect(findColours("", false)).toBeUndefined();
  expect(findColours("canopy", false)).toBeUndefined();
});
