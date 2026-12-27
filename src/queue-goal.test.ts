import { expect, test } from "vitest";
import type { DraftV1 } from "./board-api";
import { unsupported } from "./queue";

const task: DraftV1 = {
  provider: "codex",
  instruction: "/goal Summarize the contract",
  mode: "new",
  session: "",
  retries: 0,
  workspace: null,
  inputs: [],
  checks: [],
  dependencies: [],
  project: "",
  title: "Review",
  cwd: "C:\\work",
  timeoutSeconds: 120,
};

test("a new local goal requires a configured provider and an objective", () => {
  expect(unsupported(task, null, "other")).toBeTruthy();
  expect(unsupported(task, 4321, "other")).toBeUndefined();
  for (const instruction of [
    "/goal",
    "/goal  ",
    "/goals x",
    " /goal x",
    "/goal\nx",
    "/review",
  ]) {
    expect(unsupported({ ...task, instruction }, 4321, "other")).toBeTruthy();
  }
  expect(
    unsupported(
      { ...task, instruction: "What does /goal mean?" },
      4321,
      "other",
    ),
  ).toBeUndefined();
});

test("goals preserve managed dispatch restrictions", () => {
  for (const change of [
    { mode: "continue" },
    { mode: "resume" },
    { mode: "existing" },
    { provider: "claude" },
    { checks: ["contract"] },
    { workspace: 2 },
    { retries: 1 },
  ]) {
    expect(unsupported({ ...task, ...change }, 4321, "other")).toBeTruthy();
  }
});

test("macOS runs a new Codex or Claude Code task without a local provider", () => {
  for (const provider of ["codex", "claude"]) {
    const agent = { ...task, provider, instruction: "Fix the test\nthen stop" };
    expect(unsupported(agent, null, "mac")).toBeUndefined();
    for (const change of [
      { mode: "resume" },
      { checks: ["contract"] },
      { workspace: 2 },
    ])
      expect(unsupported({ ...agent, ...change }, null, "mac")).toBeTruthy();
    expect(
      unsupported({ ...agent, provider: "shell", mode: "resume" }, null, "mac"),
    ).toBeTruthy();
  }
});
