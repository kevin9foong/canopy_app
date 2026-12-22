import assert from "node:assert/strict";
import test from "node:test";
import {
  fixtureDirectory,
  homeResult,
  locationResult,
  shellReady,
} from "./powershell.mjs";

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

test("location probes require standalone results for the requested stage", () => {
  const before = "BEFORE=123 OK=True EQ=True";
  const after = "AFTER=123 EQ=True";
  for (const [stage, result, other] of [
    ["BEFORE", before, after],
    ["AFTER", after, before],
  ]) {
    const lines = [
      other,
      `PS> "${result}"`,
      `PS> ${result}`,
      `${result} extra`,
      "BEFORE=123 EQ=True",
      "BEFORE=123 OK=True",
      "AFTER=123 OK=True EQ=True",
    ];
    assert.equal(locationResult([], stage, 123), false);
    assert.equal(locationResult(lines, stage, 123), false);
    assert.equal(locationResult([...lines, result, "❯ "], stage, 123), true);
  }
});

test("location failures report fixed reasons without exposing terminal text", () => {
  const pid = "PowerShell location probe PID mismatch";
  const change = "PowerShell directory change failed";
  const directory = "PowerShell working directory mismatch";
  const privatePath = "C:\\private-profile";
  for (const [stage, result, message] of [
    ["BEFORE", "BEFORE=456 OK=True EQ=True", pid],
    ["AFTER", "AFTER=456 EQ=True", pid],
    ["BEFORE", "BEFORE=123 OK=False EQ=True", change],
    ["BEFORE", "BEFORE=123 OK=False EQ=False", change],
    ["BEFORE", "BEFORE=123 OK=True EQ=False", directory],
    ["AFTER", "AFTER=123 EQ=False", directory],
    [
      privatePath,
      "AFTER=123 EQ=True",
      "Invalid PowerShell location probe stage",
    ],
  ]) {
    assert.throws(
      () => locationResult([`PS ${privatePath}> `, result], stage, 123),
      { message },
    );
  }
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

test("PowerShell receives a canonical existing fixture directory", () => {
  const fsPath = process.cwd();
  const alias = fsPath + "/tests/../tests";
  const expected = fixtureDirectory(fsPath + "/tests");
  assert.equal(fixtureDirectory(alias), expected);
  assert.notEqual(expected, alias);
  assert.throws(() =>
    fixtureDirectory(fsPath + "/tests/does-not-exist/fixture"),
  );
});
