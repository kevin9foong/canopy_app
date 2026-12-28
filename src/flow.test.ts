import { expect, test } from "vitest";
import type { CardV1 } from "./board-api";
import { flows, followers, plain, stateWord, steps, toRun } from "./flow";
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

test("a task that waits for a turn names the chain before its own", () => {
  const cards = [card(1), card(2, [1]), card(3), card(4), card(5, [4])];
  const behind = (id: number, chain: number, started = "0") => ({
    ...did(id, "queued", started),
    behind: chain,
  });
  const all = steps(
    cards,
    [
      // Also when the first task of that chain is done.
      did(1, "done"),
      did(2, "running"),
      behind(3, 2),
      behind(4, 3),
      did(5, "queued"),
    ],
    new Set(),
    0,
  );
  expect(all.get(3)!.line).toBe("After the chain “T1”");
  expect(all.get(4)!.line).toBe("After “T3”");
  expect(all.get(5)!.line).toBe("After “T4”");
  const line = (first: string, second: string) =>
    steps(cards, [behind(3, 2, first), behind(4, 3, second)], new Set(), 0).get(
      4,
    )!.line;
  // Before the time too, when the chain before it starts then.
  expect(line("9000", "9000")).toBe("After “T3”");
  // One that starts later says when.
  expect(line("0", "9000")).toMatch(/^Starts at /);
});

test("a task that only waits for room says so", () => {
  const cards = [1, 2, 3, 4, 5].map((id) => card(id));
  const line = (running: number[]) => {
    const now = running.map((id) => did(id, "running"));
    return steps(cards, [...now, did(5, "queued")], new Set(), 0).get(5)!.line;
  };
  expect(line([1, 2, 3, 4])).toBe("Waits until one of 4 ends");
  expect(line([1, 2, 3])).toBe("Waits for its turn");
});

test("only the first task of a chain says when the chain starts", () => {
  const cards = [card(1), card(2, [1])];
  const later = [did(1, "queued", "9000"), did(2, "queued", "9000")];
  const all = steps(cards, later, new Set(), 0);
  expect(all.get(1)!.line).toMatch(/^Starts at /);
  expect(all.get(2)!.line).toBe("After “T1”");
});

test("a task that waits for several says how many", () => {
  const cards = [card(1), card(2), card(3), card(4, [1, 2, 3])];
  const line = (...done: ActivityV1[]) =>
    steps(cards, [...done, did(4, "queued")], new Set(), 0).get(4)!.line;
  const [first, second] = [did(1, "running"), did(2, "running")];
  expect(line(first, second, did(3, "running"))).toBe("After 3 tasks");
  expect(line(first, second, did(3, "done"))).toBe("After 2 tasks");
  expect(line(first, did(2, "done"), did(3, "done"))).toBe("After “T1”");
  // The one that a person has to run or settle comes first.
  expect(line(first, did(2, "failed"), did(3, "done"))).toBe(
    "Waits for “T2” and 1 more",
  );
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
