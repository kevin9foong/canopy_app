import assert from "node:assert/strict";
import test from "node:test";
import { homeResult, shellReady } from "./powershell.mjs";

const prompt = {
  focus: "textarea.xterm-helper-textarea",
  cursor: "作業 ❯ ",
  column: 6,
};

test("PowerShell readiness accepts custom Unicode prompts and wrapped tails", () => {
  assert.equal(shellReady(prompt), true);
  assert.equal(
    shellReady({
      ...prompt,
      lines: ["PS C:\\long-directory", "> "],
      cursor: "> ",
      column: 2,
    }),
    true,
  );
});

test("focus alone cannot establish PowerShell readiness", () => {
  for (const cursor of [undefined, "", " \t "]) {
    assert.equal(shellReady({ ...prompt, cursor }), false);
  }
  for (const column of [undefined, 0, -1]) {
    assert.equal(shellReady({ ...prompt, column }), false);
  }
  assert.equal(shellReady({ ...prompt, focus: "input.search" }), false);
});

test("home probe ignores echoes and accepts only a standalone result", () => {
  const lines = [
    'PS> "HOME=123 PS=7 EQ=True"',
    "PS> HOME=123 PS=7 EQ=False",
    "HOME=123 PS=7 EQ=True extra",
    "HOME=123 PS=7",
  ];
  assert.equal(homeResult([]), null);
  assert.equal(homeResult(lines), null);
  assert.deepEqual(homeResult([...lines, "HOME=123 PS=7 EQ=True", "❯ "]), {
    pid: 123,
    major: 7,
  });
});

test("a home mismatch fails without exposing the shell path", () => {
  assert.throws(
    () => homeResult(["PS C:\\private-profile> ", "HOME=123 PS=5 EQ=False"]),
    (error) => {
      assert(error instanceof Error);
      assert.doesNotMatch(error.message, /private-profile|C:\\/i);
      return true;
    },
  );
});

test("a multiline prompt may end on a blank row after visible output", () => {
  for (const cursor of ["", " "]) {
    const grid = {
      ...prompt,
      cursor,
      column: cursor.length,
      lines: ["Custom prompt", cursor, ""],
    };
    assert.equal(shellReady(grid), true);
    assert.equal(shellReady({ ...grid, lines: ["", cursor, ""] }), false);
    assert.equal(shellReady({ ...grid, cursor: undefined }), false);
  }
});
