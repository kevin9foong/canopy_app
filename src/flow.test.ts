import { expect, test } from "vitest";
import type { CardV1 } from "./board-api";
import {
  arrange,
  flows,
  followers,
  plain,
  stateWord,
  steps,
  toRun,
  type Spot,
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
});

test("a flow keeps its place while its state changes, and a new one is last", () => {
  const cards = [card(1), card(2, [1]), card(3), card(4, [3]), card(5)];
  const spots = new Map<number, Spot>();
  const ids = (cards: CardV1[], activity: ActivityV1[], at = spots) => {
    const all = steps(cards, activity, new Set(), 0);
    const parts = arrange(flows(cards), all, at);
    return Object.values(parts).map((part) => part.map((f) => f.places[0].id));
  };
  // The first look puts what needs a person at the top, and done at the end.
  const later = [did(3, "failed"), did(5, "done")];
  expect(ids(cards, later)).toEqual([[3, 1], [], [5]]);
  // All of it changes, and nothing moves.
  const turned = [did(1, "failed"), did(2, "running"), did(3, "done")];
  const done = [...turned, did(4, "done"), did(5, "running")];
  expect(ids(cards, done)).toEqual([[3, 1], [], [5]]);
  // A step after a task stays with it. New work is after the old.
  const more = [...cards, card(6, [5]), card(7), card(8), card(9, [8])];
  expect(ids(more, done)).toEqual([[3, 1, 8], [7], [5]]);
  // The next visit looks anew.
  expect(ids(more, done, new Map())).toEqual([[1, 5, 8], [7], [3]]);
});

test("a task that a person stopped says so until it has ended", () => {
  const running = { ...did(1, "running"), summary: "Editing client.ts" };
  const all = (stopping: Set<number>) =>
    steps([card(1)], [running], new Set(), 0, stopping).get(1)!.line;
  expect(all(new Set())).toBe("Editing client.ts");
  expect(all(new Set([10]))).toBe("Stopping…");
});
