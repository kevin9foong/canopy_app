import { expect, test } from "vitest";
import type { CardV1 } from "./board-api";
import {
  flows,
  followers,
  plain,
  reason,
  stateWord,
  steps,
  toRun,
} from "./flow";
import type { ActivityV1 } from "./progress-api";

const card = (id: number, after: number[] = []): CardV1 => ({
  id,
  revision: 1,
  draft: {
    title: "T" + id,
    instruction: "x",
    project: "",
    cwd: "/w",
    provider: "claude",
    mode: "new",
    session: "",
    dependencies: after,
    inputs: [],
    workspace: null,
    checks: [],
    retries: 0,
    timeoutSeconds: 1,
  },
});
const did = (id: number, status: string, started = "0"): ActivityV1 => ({
  id,
  status,
  summary: "",
  attempt: id * 10,
  started,
  finished: "",
});

test("tasks in one column can run together, and a join is centred", () => {
  const [flow, single] = flows([
    card(1),
    card(2, [1]),
    card(3, [1]),
    card(4, [2, 3]),
    card(9),
  ]);
  expect(flow.places).toEqual([
    { id: 1, column: 0, row: 0.5 },
    { id: 2, column: 1, row: 0 },
    { id: 3, column: 1, row: 1 },
    { id: 4, column: 2, row: 0.5 },
  ]);
  expect(flow.edges).toEqual([
    [1, 2],
    [1, 3],
    [2, 4],
    [3, 4],
  ]);
  expect(single.places).toEqual([{ id: 9, column: 0, row: 0 }]);
});

test("a task sits after the last task that it waits for", () => {
  const [flow] = flows([card(1), card(2, [1]), card(3, [1, 2])]);
  expect(flow.places.map((p) => p.column)).toEqual([0, 1, 2]);
  // Old tasks can wait for each other or for a task that is gone.
  expect(flows([card(1, [2]), card(2, [1, 7])])[0].places).toHaveLength(2);
});

test("only a task that a person must act on needs them", () => {
  const cards = [card(1), card(2, [1]), card(3, [2]), card(4), card(5)];
  const all = steps(
    cards,
    [
      did(1, "failed"),
      did(2, "queued"),
      did(3, "queued"),
      did(4, "done"),
      did(5, "queued", "9000"),
    ],
    new Set(),
    0,
  );
  expect([...all.values()].map((s) => s.phase)).toEqual([
    "needs",
    "next",
    "next",
    "done",
    "next",
  ]);
  expect(all.get(2)!.line).toBe("Waits for “T1”");
  expect(all.get(3)!.line).toBe("After “T2”");
  expect(all.get(5)!.line).toMatch(/^Starts at /);
  expect(all.get(4)!.fresh).toBe(true);
  const later = steps(cards, [did(4, "done")], new Set([40]), 0);
  expect(later.get(4)!.fresh).toBe(false);
  expect(later.get(1)!.line).toBe("Not started");
});

test("running a task brings the tasks before it that are not done", () => {
  const cards = [card(1), card(2, [1]), card(3, [2]), card(4, [3])];
  const all = steps(cards, [did(1, "done")], new Set(), 0);
  expect(toRun(3, all)).toEqual([2, 3]);
  expect([...followers(2, cards)]).toEqual([3, 4]);
});

test("a task says that it failed, or that a person stopped it", () => {
  const cards = [card(1), card(2), card(3)];
  const failed = { ...did(1, "failed"), summary: "3 problems" };
  const all = steps(cards, [failed, did(2, "cancelled")], new Set(), 0);
  expect(all.get(1)!.line).toBe("Failed · 3 problems");
  expect(stateWord(all.get(1)!)).toBe("Needs you");
  expect(stateWord(all.get(2)!)).toBe("Stopped");
  expect(stateWord(all.get(3)!)).toBe("Not started");
});

test("a task that Canopy lost is not run again by the one after it", () => {
  const cards = [card(1), card(2, [1])];
  const all = steps(cards, [did(1, "review")], new Set(), 0);
  expect(toRun(2, all)).toEqual([2]);
});

test("the line of a task is plain text", () => {
  expect(plain("## Findings\n\nSee **two** `forms` in [the doc](x.md)")).toBe(
    "Findings See two forms in the doc",
  );
  expect(plain("- 2 - 1 * 3 in snake_case")).toBe("2 - 1 * 3 in snake_case");
  expect(plain("| Table | Rows |\n| --- | ---: |\n| `users` | 12 |")).toBe(
    "Table · Rows users · 12",
  );
  expect(plain("Running ls | wc -l")).toBe("Running ls | wc -l");
});

// The left side is what the Rust code writes.
test.each([
  ["claude exit=0", ""],
  ["claude exit=unknown", ""],
  ["codex exit=1", "Ended with code 1"],
  [
    "shell exit=2 status=Failed cancelled=false timed_out=false truncated=false invalid_stream=false",
    "Ended with code 2",
  ],
  [
    "shell exit=unknown status=Failed cancelled=false timed_out=true truncated=false invalid_stream=false",
    "Reached the time limit",
  ],
  [
    "shell exit=0 status=Interrupted cancelled=false timed_out=false truncated=true invalid_stream=false",
    "Printed more than can be kept",
  ],
  [
    "shell exit=0 status=Interrupted cancelled=false timed_out=false truncated=false invalid_stream=true",
    "Printed something that is not text",
  ],
  [
    "shell exit=unknown status=Interrupted cancelled=false timed_out=false truncated=false invalid_stream=false",
    "Ended early by a signal",
  ],
  [
    "shell exit=unknown status=Cancelled cancelled=true timed_out=false truncated=false invalid_stream=false",
    "",
  ],
  ["The agent stopped with exit code Some(1)", "Ended with code 1"],
  ["The agent stopped with exit code None", "Ended early by a signal"],
  ["stdout contains:ok · failed", "The output does not contain “ok”"],
  [
    "Operator confirmed process stopped. External effects unknown.",
    "Canopy closed while this ran",
  ],
  [
    "Operator declined command. Codex confirmed interruption.",
    "You declined its command",
  ],
  ["Local Codex stopped or expired", "The local Codex stopped"],
  ["Worker failed", "Canopy had a fault: Worker failed"],
  [
    "Choose a folder that exists, by its full path: No such file or directory (os error 2)",
    "Choose a folder that exists, by its full path: No such file or directory",
  ],
  ["Not allowed · Running npm test", "Not allowed · Running npm test"],
])("a person can read why a run ended: %s", (line, words) => {
  expect(reason(line)).toBe(words);
});

test("a task that never ran could not start", () => {
  const never = { ...did(1, "failed"), attempt: null, summary: "No folder" };
  const old = { ...did(2, "stale"), summary: "Changed since it ran" };
  const all = steps([card(1), card(2)], [never, old], new Set(), 0);
  expect(all.get(1)!.line).toBe("Could not start · No folder");
  expect(stateWord(all.get(2)!)).toBe("Changed since it ran");
});
