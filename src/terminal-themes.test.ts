import { expect, test } from "vitest";
import { colourThemes, findColours } from "./terminal-themes";

const luminance = (colour: string) => {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const part = parseInt(colour.slice(at, at + 2), 16) / 255;
    return part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
};

test("every named set has all its colours, and text that reads on its background", () => {
  expect(new Set(colourThemes.map((c) => c.id)).size).toBe(colourThemes.length);
  for (const { id, light, theme } of colourThemes) {
    const values = Object.values(theme);
    expect(values, id).toHaveLength(22);
    for (const value of values) expect(value, id).toMatch(/^#[0-9a-f]{6}$/);
    expect(contrast(theme.foreground, theme.background), id).toBeGreaterThan(
      4.5,
    );
    // A set for a light window has a light background.
    expect(luminance(theme.background) > 0.5, id).toBe(light);
  }
});

test("a set is found only for the kind of window it is for", () => {
  expect(findColours("dracula", false)?.name).toBe("Dracula");
  expect(findColours("dracula", true)).toBeUndefined();
  expect(findColours("", false)).toBeUndefined();
  expect(findColours("canopy", false)).toBeUndefined();
});
