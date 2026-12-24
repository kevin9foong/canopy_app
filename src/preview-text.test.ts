import { expect, test } from "vitest";
import { screenText, tidy } from "./preview-text";

test("tidy removes screen padding and the shared indent", () => {
  const text = [
    "",
    "    # Plan   ",
    "    ",
    "    ",
    "    ",
    "    1. Read the code\t",
    "        - nested stays nested",
    "",
  ].join("\r\n");
  expect(tidy(text)).toBe(
    ["# Plan", "", "1. Read the code", "    - nested stays nested"].join("\n"),
  );
});

test("tidy keeps text that has no indent and survives empty input", () => {
  expect(tidy("a\n  b")).toBe("a\n  b");
  expect(tidy("")).toBe("");
  expect(tidy(" \n\t\n")).toBe("");
});

test("screen rows join where the terminal wrapped them", () => {
  expect(
    screenText([
      { text: "a long line that", wrapped: false },
      { text: " wrapped", wrapped: true },
      { text: "next", wrapped: false },
      { text: "", wrapped: false },
    ]),
  ).toBe("a long line that wrapped\nnext\n");
});
