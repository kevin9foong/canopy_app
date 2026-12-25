import { expect, test } from "vitest";
import { installedFonts } from "./installed-fonts";

// A computer with Menlo, where the monospace fallback is Menlo itself.
const width = (font: string) =>
  font.startsWith('"Menlo"') || font === "monospace"
    ? 700
    : font.startsWith('"Fira Code"')
      ? 720
      : font.endsWith("serif")
        ? 640
        : 700;

test("a family that draws with both fallbacks is not installed", () => {
  expect(installedFonts(["Menlo", "No Such Font", "Fira Code"], width)).toEqual(
    ["Menlo", "Fira Code"],
  );
});

test("the family of the monospace fallback itself counts as installed", () => {
  expect(installedFonts(["Menlo"], width)).toEqual(["Menlo"]);
});
