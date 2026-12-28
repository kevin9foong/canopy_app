import { expect, test } from "vitest";
import {
  diagramName,
  fenceDiagrams,
  headingNames,
  replyAbove,
  replyOnScreen,
  isDiagram,
  keepLines,
  outputEnd,
  outputLimit,
  screenText,
  selectionText,
  tidy,
} from "./preview-text";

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
    [
      "# Plan",
      "",
      "",
      "",
      "1. Read the code",
      "    - nested stays nested",
    ].join("\n"),
  );
});

test("tidy keeps every blank line inside code", () => {
  const code = "```python\na = 1\n\n\nb = 2\n```";
  expect(tidy(code)).toBe(code);
});

test("a selection from the first character gets its indent back", () => {
  const plan = (text: string, indent: number) =>
    tidy(selectionText(text, indent));
  expect(plan("# Plan\r\n\r\n    - one\r\n      - two", 4)).toBe(
    "# Plan\n\n- one\n  - two",
  );
  expect(plan("  # Plan\n    - one", 2)).toBe("# Plan\n- one");
  expect(plan("one line", 4)).toBe("one line");
  // From the first column nothing was left out, so the code stays code.
  const steps = "Steps:\n\n    cargo build";
  expect(plan(steps, 0)).toBe(steps);
  // A column selection has no indent in the lines below.
  expect(plan("one\ntwo", 4)).toBe("one\ntwo");
});

test("a long output keeps its end and says that its start is cut", () => {
  const lines = Array.from({ length: outputLimit }, (_, row) => "row " + row);
  const whole = lines.join("\n");
  expect(outputEnd(whole)).toEqual({ text: whole, cut: false });
  expect(outputEnd("# Top\n" + whole)).toEqual({ text: whole, cut: true });
  // A cut inside a code block leaves a code block.
  expect(outputEnd("# Top\n```sh\n" + whole).text).toBe("```sh\n" + whole);
  expect(outputEnd("```sh\nls\n```\n" + whole).text).toBe(whole);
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

const bare = ["flowchart LR", "  A --> B"];
const drawn = ["```mermaid bare", ...bare, "```"];
const fences = (...lines: string[]) =>
  fenceDiagrams(lines.join("\n")).split("\n");

test("a fence inside a longer or another fence is text", () => {
  for (const [open, close] of [
    ["````markdown", "````"],
    ["~~~markdown", "~~~"],
  ]) {
    const doc = [open, "```mermaid", ...bare, "```", ...bare, close, ""];
    expect(fences(...doc, ...bare)).toEqual([...doc, ...drawn]);
  }
});

test("a fence on a list bullet ends with its mark or its item", () => {
  const item = ["- ```sh", "  npm test"];
  expect(fences(...item, "  ```", "", ...bare)).toEqual([
    ...item,
    "  ```",
    "",
    ...drawn,
  ]);
  expect(fences(...item, "", ...bare)).toEqual([...item, "", ...drawn]);
});

test("a bare diagram in a file with other line ends gets its fence", () => {
  expect(fenceDiagrams("# T\r\n\r\n" + bare.join("\r\n") + "\r\n")).toBe(
    ["# T", "", ...drawn, ""].join("\n"),
  );
  expect(fences("sequenceDiagram  ", "  A->>B: hi")).toEqual([
    "```mermaid bare",
    "sequenceDiagram  ",
    "  A->>B: hi",
    "```",
  ]);
});

test("a text with more than its diagram is not a diagram", () => {
  for (const rest of [
    ["", "## Notes", "", "- one"],
    ["## Notes"],
    ["", "This shows **how** it starts."],
  ]) {
    expect(isDiagram([...bare, ...rest].join("\n"))).toBe(false);
    expect(fences(...bare, ...rest)).toEqual([...drawn, ...rest]);
  }
});

test("prose after a diagram and a blank line is not a part of it", () => {
  for (const prose of [
    "npm --version prints the **version**.",
    "Totals: 3 passed, 2 failed, 5",
    "Wait... that is old",
  ])
    expect(isDiagram("flowchart LR\n  A --> B\n\n" + prose), prose).toBe(false);
});

test("a diagram without an indent goes on after a blank line", () => {
  for (const text of [
    "sequenceDiagram\nparticipant A\n\nA->>B: hi\n\nNote over A: done",
    "flowchart LR\nA[Plan it] --> B\n\nB -.-> C",
    "erDiagram\nA {\n}\n\nCUSTOMER ||--o{ ORDER : places",
    'classDiagram\nclass A\n\nA "1" *-- "n" B',
    "stateDiagram-v2\n\n[*] --> Idle",
    "flowchart LR\nsubgraph one\nA --> B\n\nend",
    "sankey-beta\n\nA,B,10",
  ])
    expect(isDiagram(text), text).toBe(true);
});

test("a listing that starts with a diagram word is not a diagram", () => {
  const listing = "architecture\ndocs\nsrc";
  expect(isDiagram(listing)).toBe(false);
  expect(fenceDiagrams(listing)).toBe(listing);
  expect(isDiagram('pie\n"Dogs" : 3')).toBe(true);
  expect(isDiagram("mindmap\n  root\n    leaf")).toBe(true);
});

test("a selection that starts with a diagram header is a diagram", () => {
  expect(isDiagram("\n  graph TD;\n  A-->B")).toBe(true);
  expect(isDiagram('pie title Pets\n  "Dogs" : 3')).toBe(true);
  expect(isDiagram("# graph TD")).toBe(false);
  expect(isDiagram("")).toBe(false);
});

const wrote = [
  "## Retry plan",
  "",
  "| Step | Owner |",
  "| --- | --- |",
  "| Build | CI |",
  "",
  "```rust",
  "fn main() {}",
  "```",
  "",
  "Run `cargo test --workspace` when you are ready, and read the [guide](https://example.com/guide).",
].join("\n");
// The same reply as Claude Code draws it in 44 columns.
const drew = [
  "⏺ Retry plan",
  "",
  "  ┌───────┬───────┐",
  "  │ Step  │ Owner │",
  "  ├───────┼───────┤",
  "  │ Build │ CI    │",
  "  └───────┴───────┘",
  "",
  "  fn main() {}",
  "",
  "  Run cargo test --workspace when you are",
  "  ready, and read the guide",
  "  (https://example.com/guide).",
  "",
  "❯ ",
].join("\n");

test("the reply that ends the screen is found among the newest ones", () => {
  const other = {
    text: "A reply of another session, which this screen does not show at all.",
  };
  const reply = { text: wrote };
  expect(replyOnScreen([other, reply], drew)).toBe(reply);
  expect(replyOnScreen([other], drew)).toBeUndefined();
  expect(replyOnScreen([], drew)).toBeUndefined();
});

test("a reply whose start scrolled away is found by its end", () => {
  const end = drew.split("\n").slice(8).join("\n");
  expect(replyOnScreen([{ text: wrote }], end)?.text).toBe(wrote);
});

test("a reply whose last words are drawn another way is still found", () => {
  const way = drew.replace("(https://example.com/guide).", "(link).");
  expect(replyOnScreen([{ text: wrote }], way)?.text).toBe(wrote);
});

test("a reply that the agent has gone on from is not the last one", () => {
  const next = [
    "❯ Now explain how the scheduler picks the next task to run",
    "",
    "⏺ The scheduler keeps a queue for each worker and takes the oldest task",
    "  that has no open prerequisite. A task whose prerequisite failed stays",
    "  blocked until a person removes it or runs the prerequisite again, and",
    "  the board shows why it waits. A task that ran before can be used again",
    "  when none of its inputs changed since that run.",
  ].join("\n");
  expect(replyOnScreen([{ text: wrote }], drew + "\n" + next)).toBeUndefined();
});

test("a reply with a newer short one under it is not the last one", () => {
  const newer = "❯ run it\n\n⏺ I will run it.\n\n  Ran 1 shell command\n\n❯ ";
  expect(replyOnScreen([{ text: wrote }], drew + newer)).toBeUndefined();
  // The person asked again and the agent has not said a thing yet.
  const asked = "❯ run it\n\n✻ Thinking…\n\n❯ ";
  expect(replyOnScreen([{ text: wrote }], drew + asked)?.text).toBe(wrote);
});

test("a reply that only ends like the one on the screen is not taken", () => {
  const ask =
    "Let me know if you want me to open a pull request for these changes.";
  const first = {
    text: `The retry step now waits twice as long before each new attempt, and the scheduler logs why it skipped a task. I ran the whole suite and every test passed on the second run. ${ask}`,
  };
  const newer = {
    text: `The lint step is clean and the build takes half the time now, since the cache key no longer holds the date. Nothing else changed in the workflow file. ${ask}`,
  };
  const screen = (text: string) => `❯ go\n\n⏺ ${text}\n\n❯ `;
  expect(replyOnScreen([newer, first], screen(first.text))).toBe(first);
  expect(replyOnScreen([newer], screen(first.text))).toBeUndefined();
  // A short reply that is the end of a longer one.
  const short = { text: ask };
  expect(replyOnScreen([short, first], screen(first.text))).toBe(first);
  expect(replyOnScreen([first, short], screen(ask))).toBe(short);
});

// How agents draw what they do not draw letter for letter: a table with its
// cells folded side by side or under the names of the columns, and a link as
// its words or as its address.
const told =
  "I moved the export to pages, and the worker now retries a page three times.";
const folds = {
  "a table with folded cells": [
    `${told}\n\n| Part | What it does | Risk |\n| --- | --- | --- |\n| api | Reads the answers of a form in pages of 500 | The queue can hold one page two times |\n| replyOnScreen | Compares the end of the reply with the screen | A folded cell mixes the words |`,
    `  ┌──────────┬──────────────────────┬────────────────────┐
  │ Part     │ What it does         │ Risk               │
  ├──────────┼──────────────────────┼────────────────────┤
  │ api      │ Reads the answers of │ The queue can hold │
  │          │ a form in pages of   │ one page two times │
  │          │ 500                  │                    │
  ├──────────┼──────────────────────┼────────────────────┤
  │ replyOnS │ Compares the end of  │ A folded cell      │
  │ creen    │ the reply with the   │ mixes the words    │
  │          │ screen               │                    │
  └──────────┴──────────────────────┴────────────────────┘`,
  ],
  "a table as a list": [
    `${told}\n\n| Part | Risk |\n| --- | --- |\n| api | The queue can hold one page two times |\n| mail | The owner gets one message for each form |`,
    `  Part: api
  Risk: The queue can hold one page two times
  ────────────────────
  Part: mail
  Risk: The owner gets one message for each form`,
  ],
  "links as their words": [
    `${told}\n\n- [the plan](docs/export/plan.md)\n- [the diagram](docs/export/architecture.mmd)\n- [the risks](docs/export/risks.md)`,
    "  - the plan\n  - the diagram\n  - the risks",
  ],
  "links as their addresses": [
    `${told}\n\n- [how a page goes through](docs/export/plan.md)\n- [what can go wrong](docs/export/risks.md)`,
    "  - docs/export/plan.md\n  - docs/export/risks.md",
  ],
};

for (const [what, [text, end]] of Object.entries(folds))
  test(`a reply that ends in ${what} is found`, () => {
    const reply = { text };
    // The reply of another agent, on the same work and in the same form.
    const other = {
      text: `${told}\n\n| Part | What it does | Risk |\n| --- | --- | --- |\n| mail | Tells the owner of a form what failed | A copy can stay longer than a week |\n\nRead [the log](docs/export/log.md) for the pages that the worker dropped.`,
    };
    const drew = `❯ go\n\n⏺ ${told}\n\n${end}\n\n✻ Worked for 12s\n\n❯ `;
    const next = "commit it\n\n⏺ Bash(git commit)\n  ⎿  Running…\n\n❯ ";
    expect(replyOnScreen([other, reply], drew)).toBe(reply);
    expect(replyOnScreen([other], drew)).toBeUndefined();
    expect(replyOnScreen([reply], drew + next)).toBeUndefined();
    expect(replyAbove([other, reply], drew + next)).toBe(reply);
    expect(replyAbove([other], drew + next)).toBeUndefined();
  });

test("a short reply is on many screens, so it is no match", () => {
  expect(replyOnScreen([{ text: "Done." }], "⏺ Done.\n\n❯ ")).toBeUndefined();
});

test("a link finds a heading by the name that GitHub gives it", () => {
  expect(
    headingNames([
      "Risks & costs",
      "1. What `run()` does?",
      "Größe",
      "snake_case-name",
      "Limits",
      "Limits",
      "Limits",
    ]),
  ).toEqual([
    "risks--costs",
    "1-what-run-does",
    "größe",
    "snake_case-name",
    "limits",
    "limits-1",
    "limits-2",
  ]);
});

test("the last reply is found above what came after it, or not at all", () => {
  const first = {
    text: "## Plan\n\nThe worker retries a page three times, then it stops.",
  };
  const second = {
    text: "The mail now tells the owner of the form what failed, and when.",
  };
  const drew = ({ text }: { text: string }) =>
    `⏺ ${text.replace(/[#*]/g, "")}\n\n`;
  const after = "❯ now do it\n\n⏺ Bash(npm test)\n  ⎿  Running…\n\n❯ ";
  expect(replyAbove([first], drew(first) + after)).toBe(first);
  // The lower one is the last one, whichever session wrote later.
  const both = drew(first) + drew(second) + after;
  expect(replyAbove([first, second], both)).toBe(second);
  expect(replyAbove([second, first], both)).toBe(second);
  // One that the screen shows in part, or in other words, is not certain.
  expect(replyAbove([first], drew(first).slice(30) + after)).toBeUndefined();
  expect(replyAbove([second], drew(first) + after)).toBeUndefined();
  // Another reply can end in the same words.
  const ends = "Run cargo test in the workspace when you are ready to go.";
  const [one, two] = ["reader", "writer"].map((part) => ({
    text: `The ${part} of the export now keeps ${part}s apart, each with a ${part} lock of its own and a limit for the ${part}.\n\n${ends}`,
  }));
  expect(replyAbove([two], drew(one) + after)).toBeUndefined();
  expect(replyAbove([two, one], drew(one) + after)).toBe(one);
  // A few words came last. They say too little to tell whose they are.
  const short = { text: "Done." };
  expect(
    replyAbove([short, first], drew(first) + "⏺ Done.\n\n" + after),
  ).toBeUndefined();
  // The same words in the output of a tool are no reply.
  expect(
    replyAbove([short, first], drew(first) + after + "\n  step 1 is done"),
  ).toBe(first);
});

test("a line of a program stays a line, and folded prose stays one", () => {
  const kept = (text: string, cols = 120) =>
    keepLines(text, cols)
      .split("\n")
      .flatMap((line, at) => (line.endsWith("  ") ? [at] : []));
  expect(
    kept(
      "PASS tests/export.test.ts\n  reads in pages (12 ms)\n  writes each page (9 ms)\nPASS tests/mail.test.ts",
    ),
  ).toEqual([0, 1, 2]);
  // One name before each colon, also when a line is longer than the others.
  expect(
    kept(
      "commit 4c1a09f\nAuthor: Ann of the export team <ann@example.com>\nDate:   Mon Dec 28 09:12:44 2026 +0800",
    ),
  ).toEqual([0, 1]);
  // A log has a line for each entry, however long it is.
  const log = [
    "4c1a09f fix(export): read each page three times before the export stops at that page",
    "b20dd3e feat(export): write each page as it arrives, and keep 500 rows of it in memory",
    "9ee71c2 docs(export): say how the owner of a form hears that the export is complete",
  ];
  expect(kept(log.join("\n"))).toEqual([0, 1]);
  expect(kept(log.map((line) => "2026-12-28 " + line).join("\n"))).toEqual([
    0, 1,
  ]);
  expect(kept(log.map((line) => "[09:12:44] " + line).join("\n"))).toEqual([
    0, 1,
  ]);
  // Prose that was folded at 72 columns, at the edge of the terminal, and as
  // an item of a list.
  const prose =
    "The export reads a form in pages and writes each page as it arrives. It\nkeeps 500 rows in memory, so a form with many responses needs no more of\nit than a small one. A page that fails is read three times.";
  expect(kept(prose)).toEqual([]);
  // The words of a line can look like the name of a commit.
  expect(
    kept(
      "The team was slow to fold each of the lines, and the look of it had\nfaded long before the day on which the first of the new pages went out.",
    ),
  ).toEqual([]);
  expect(kept("- " + prose.replaceAll("\n", "\n  "))).toEqual([]);
  expect(
    kept("It reads a form in pages and\nwrites each of them.", 38),
  ).toEqual([]);
  // One line of it that ended early.
  expect(kept(prose + "\nSee:\n" + prose)).toEqual([3]);
  // Two lines longer than the terminal, which has them on several rows.
  const long = "word ".repeat(40).trim();
  expect(kept(`${long}\n${long}`)).toEqual([0]);
  // Code, headings, items and drawings keep their lines without this.
  for (const text of [
    "```sh\nnpm ci\nnpm test\n```",
    "    npm ci\n    npm test",
    "# One\ntwo",
    "- one\n- two",
    "| a | b |\n| - | - |\n| 1 | 2 |",
    "│ a │\n│ b │",
  ])
    expect(kept(text), text).toEqual([]);
});

test("a diagram has the name that a person calls it", () => {
  const names = {
    "flowchart LR\n  A --> B": "Flowchart",
    "graph TD;\n  A --> B": "Flowchart",
    "classDiagram-v2\n  class A": "Class diagram",
    "stateDiagram-v2\n  [*] --> A": "State diagram",
    "xychart-beta\n  bar [1, 2]": "Chart",
    "C4Container\n  Person(a, A)": "C4 diagram",
    "gitGraph:\n  commit": "Git graph",
    "---\ntitle: Plan\n---\ngantt\n  section A": "Gantt chart",
    '%%{init: {"theme": "dark"}}%%\n%% a note\npie\n  "A": 1': "Pie chart",
    "flowchrt LR\n  A --> B": "Diagram",
    "constructor\n  A": "Diagram",
    "": "Diagram",
  };
  for (const [source, name] of Object.entries(names))
    expect(diagramName(source), source).toBe(name);
});

test("columns that a program printed keep their spaces", () => {
  const code = (text: string) => "```text columns\n" + text + "\n```";
  const shown = (text: string) => keepLines(text, 120);
  for (const text of [
    "total 848\n-rw-r--r--@  1 ann  staff    1204 Dec 28 09:12 plan.md\n-rw-r--r--@ 12 ann  staff  119040 Dec 28 09:14 pages.csv",
    // The longest number has one space before it.
    "total 48\n-rw-r--r-- 1 ann staff  3840 Dec 28 00:21 plan.md\n-rw-r--r-- 1 ann staff 38019 Dec 28 00:21 pages.csv\n-rw-r--r-- 1 ann staff   392 Dec 28 00:21 both.py",
    "CONTAINER ID   IMAGE         STATUS       NAMES\n4c1a09f3b2d1   postgres:16   Up 2 hours   db",
    "Test Files  2 passed (2)\n     Tests  58 passed (58)\n  Duration  484ms",
    // One of the lines starts as an item of a list does.
    "* main         d089552 ci: check each change once\n  agents-md    a203ad9 docs: add a guide\n  check-fast   df69279 feat: add a fast check",
  ])
    expect(shown(text)).toBe(code(text));
  // A heading over them stays a heading, and an item keeps its block.
  const rows = "NAME   AGE\ndb     2h\ncache  9h";
  expect(shown("# Pods\n" + rows)).toBe("# Pods\n" + code(rows));
  expect(shown("- Pods:\n\n  " + rows.replaceAll("\n", "\n  "))).toBe(
    "- Pods:\n\n  " + code(rows).replaceAll("\n", "\n  "),
  );
  // Markdown with wide spaces stays a document.
  for (const text of [
    "| Name   | Owner    |\n| ------ | -------- |\n| api    | Platform |\n| worker | Growth   |",
    "Name   | Owner\n------ | --------\napi    | Platform\nworker | Growth",
    "- **Speed**    fast\n- **Cost**     low\n- **Risk**     none",
    "1. Read   it\n2. Test   it\n3. Ship   it",
    "> Speed   fast\n> Cost    low\n> Risk    none",
    "[a]:   https://a.test\n[bc]:  https://b.test\n[def]: https://c.test",
    "The export  reads a form in pages.  It keeps 500\nrows  in memory, and it  needs no more.",
    "It reads in pages.  Then\nit writes a page.  Then\nit sends a mail.  Then",
  ])
    expect(shown(text), text).not.toContain("```");
});
