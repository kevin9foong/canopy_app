import { expect, test } from "vitest";
import { fenceDiagrams, isDiagram, screenText, tidy } from "./preview-text";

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

test("the prompt at the cursor is not part of the screen text", () => {
  const rows = [
    { text: "# Report", wrapped: false },
    { text: "", wrapped: false },
    { text: "Done.", wrapped: false },
    {
      text: "user@host a-long-folder-name % git commit -m 'a mess",
      wrapped: false,
    },
    { text: "age that wraps'", wrapped: true },
    { text: "", wrapped: false },
  ];
  // The cursor is on the second row of the prompt, or on its first row.
  expect(screenText(rows, 4)).toBe("# Report\n\nDone.");
  expect(screenText(rows, 3)).toBe("# Report\n\nDone.");
  // A screen that holds only the prompt has no text.
  expect(screenText(rows.slice(3), 0)).toBe("");
  // Text below the cursor: a program moved the cursor up, so all of it stays.
  expect(screenText(rows, 0)).toBe(screenText(rows));
  expect(screenText(rows, 2)).toBe(screenText(rows));
  // The cursor is not on these rows, as when the person scrolled up.
  expect(screenText(rows, 9)).toBe(screenText(rows));
});

test("a bare diagram gets its fence back", () => {
  const text = [
    "Here is the flow:",
    "",
    "flowchart LR",
    "  A --> B",
    "",
    "  B --> C",
    "",
    "Then the sequence.",
  ].join("\n");
  expect(fenceDiagrams(text)).toBe(
    [
      "Here is the flow:",
      "",
      "```mermaid bare",
      "flowchart LR",
      "  A --> B",
      "",
      "  B --> C",
      "```",
      "",
      "Then the sequence.",
    ].join("\n"),
  );
});

test("fenced code, prose and a lone keyword are left alone", () => {
  const fenced = "```mermaid\nsequenceDiagram\n  A->>B: hi\n```";
  expect(fenceDiagrams(fenced)).toBe(fenced);
  const shell = "```sh\ngantt\n  not a diagram\n```";
  expect(fenceDiagrams(shell)).toBe(shell);
  const prose = "graph theory is fun\npie is tasty\n\ngantt\n\nnext";
  expect(fenceDiagrams(prose)).toBe(prose);
});

test("a selection that starts with a diagram header is a diagram", () => {
  expect(isDiagram("\n  graph TD;\n  A-->B")).toBe(true);
  expect(isDiagram('pie title Pets\n  "Dogs" : 3')).toBe(true);
  expect(isDiagram("# graph TD")).toBe(false);
  expect(isDiagram("")).toBe(false);
});
