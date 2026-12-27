import { expect, test } from "vitest";
import {
  diagramsIn,
  findDiagrams,
  restoreDiagrams,
  unknownDiagram,
} from "./diagram-rows";
import { sideways } from "./inline-diagrams";

const source = [
  "flowchart TD",
  "    A[Agent writes a reply with a diagram] --> B[Terminal shows it as plain text]",
  "    B --> C{Press the key}",
  "    C -- Yes --> D[Draw it]",
  "    C -- No --> E[Leave it]",
].join("\n");
// Claude Code 2.1 in a narrow pane: the label, a cut line and a scroll bar.
const block = [
  "    mermaid",
  "    flowchart TD",
  "        A[Agent writes a reply with a diagram] --> B[Terminal shows it as plain …",
  "        B --> C{Press the key}",
  "        C -- Yes --> D[Draw it]",
  "        C -- No --> E[Leave it]",
  "     ← ━━━━━━━━━━━━━━━━━━━━━━━━━━━━────── →",
];
const screen = [
  "⏺ Press the key in this pane:",
  "",
  ...block,
  "",
  "  Then tell me.",
  "",
  "────────────────────",
  "❯ ",
];

test("the diagrams of replies are read from their fences, each one time", () => {
  const reply = "Look:\n\n```mermaid\n" + source + "\n```\n\n```sh\nls\n```";
  const listed = "- step\n\n  ```mermaid\n  graph LR\n    A --> B\n  ```";
  expect(diagramsIn([reply, reply, listed])).toEqual([
    source,
    "graph LR\n  A --> B",
  ]);
});

test("a diagram whose long line the agent cut is found whole", () => {
  expect(findDiagrams(screen, [source])).toEqual([
    { source, first: 2, last: 8, above: 0, below: 0, indent: 4 },
  ]);
});

test("a line that goes on in the next row is one line", () => {
  const rows = [
    "  flowchart TD",
    "    A[Agent writes a reply with a diagram] -->",
    "  B[Terminal shows it as plain text]",
    "    B --> C{Press the key}",
    "    C -- Yes --> D[Draw it]",
    "    C -- No --> E[Leave it]",
  ];
  expect(findDiagrams(rows, [source])).toMatchObject([{ first: 0, last: 5 }]);
});

test("the mark of a reply above a diagram stays in view", () => {
  const rows = ["⏺ mermaid", ...block.slice(1)];
  expect(findDiagrams(rows, [source])).toMatchObject([{ first: 1, last: 6 }]);
});

test("a diagram that is partly out of the screen is found", () => {
  expect(findDiagrams(screen.slice(5), [source])).toMatchObject([
    { first: 0, last: 3, above: 2, below: 0 },
  ]);
  // The input box of the agent covers its end.
  const under = [...block.slice(0, 4), "────────────────────", "❯ "];
  expect(findDiagrams(under, [source])).toMatchObject([
    { first: 0, last: 3, above: 0, below: 2 },
  ]);
});

test("a diagram that goes on another way is not the older one", () => {
  const changed = screen.map((row) => row.replace("Leave it", "Ask again"));
  expect(findDiagrams(changed, [source])).toEqual([]);
  // The agent still writes the new one, above its own status line.
  const writing = [...block.slice(0, 5), "", "✶ Thinking…", "", "─".repeat(20)];
  expect(findDiagrams(writing, [source])).toEqual([]);
});

test("the longest of two diagrams that start the same is taken", () => {
  const short = source.split("\n").slice(0, 3).join("\n");
  expect(findDiagrams(screen, [short, source])).toMatchObject([
    { source, first: 2 },
  ]);
});

test("two diagrams on a screen are both found", () => {
  const found = findDiagrams([...block, "", ...block], [source]);
  expect(found.map(({ first, last }) => [first, last])).toEqual([
    [0, 6],
    [8, 14],
  ]);
});

test("only a diagram with no known source is asked for", () => {
  expect(unknownDiagram(screen, findDiagrams(screen, [source]))).toBe("");
  expect(unknownDiagram(screen, [])).not.toBe("");
  const plain = ["timeline", "block", "a mermaid sat here", "$ ls", ""];
  expect(unknownDiagram(plain, [])).toBe("");
});

test("a chart that runs down can run to the right", () => {
  expect(sideways("graph TD\n  A --> B")).toBe("graph LR\n  A --> B");
  expect(sideways("%% plan\nflowchart TB;\n  A --> B")).toContain("chart LR;");
  expect(sideways("flowchart LR\n  A --> B")).toBeUndefined();
  expect(sideways("sequenceDiagram\n  A->>B: graph TD")).toBeUndefined();
});

test("a screen gets its diagrams back as the agent wrote them", () => {
  const text = restoreDiagrams(screen.join("\n"), [source]);
  expect(text).toContain("\n```mermaid\n" + source + "\n```\n");
  expect(text).not.toContain("…");
  expect(text).not.toContain("━");
  expect(restoreDiagrams("no diagram", [source])).toBe("no diagram");
});
