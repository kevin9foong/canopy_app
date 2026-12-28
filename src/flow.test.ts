import { expect, test } from "vitest";
import type { CardV1 } from "./board-api";
import {
  clock,
  flows,
  followers,
  missedWords,
  plain,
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
});

test("tasks that waited when Canopy closed say when they would start", () => {
  const words = (cards: CardV1[], activity: ActivityV1[], project = "") => {
    const all = steps(cards, activity, new Set(), 100);
    const missed = [...all.values()].filter(
      (step) => step.activity?.status === "missed",
    );
    return missedWords(missed, all, project, 100);
  };
  const missed = (id: number, at = "0") => did(id, "missed", at);
  // The time of each task, and what can start at once.
  expect(words([card(1)], [missed(1)])).toEqual({
    what: "“T1” did not run, because Canopy closed.",
    then: "",
    starts: true,
    due: true,
  });
  expect(words([card(1)], [missed(1, "50")]).then).toBe(
    "Its start time has passed.",
  );
  const chain = [card(1), card(2, [1])];
  expect(words(chain, [missed(1, "500"), missed(2, "500")])).toEqual({
    what: "2 tasks did not run, because Canopy closed.",
    then: `They can still start at ${clock(500)}.`,
    starts: false,
    due: false,
  });
  expect(words(chain, [missed(1, "500"), missed(2, "600")]).then).toBe(
    "They keep their start times.",
  );
  expect(words(chain, [missed(1), missed(2, "600")])).toMatchObject({
    then: "1 can start now, and the others keep their start time.",
    starts: false,
    due: true,
  });
  // A task before them that nothing runs either.
  expect(words(chain, [did(1, "review"), missed(2, "50")])).toMatchObject({
    then: "It waits for “T1”, so start with that one.",
    starts: false,
  });
  expect(
    words([...chain, card(3)], [did(1, "review"), missed(2), missed(3)]),
  ).toMatchObject({
    then: "Some wait for “T1”, so check that one too.",
    starts: true,
  });
  expect(words(chain, [did(1, "done"), missed(2)])).toMatchObject({
    then: "",
    starts: true,
  });
  // The page shows one project, and the queue has them all.
  const other = card(3);
  other.draft.project = "Notes";
  expect(words([other], [missed(3)]).what).toBe(
    "“T3” in Notes did not run, because Canopy closed.",
  );
  expect(words([card(1), other], [missed(1), missed(3)]).what).toBe(
    "2 tasks in 2 projects did not run, because Canopy closed.",
  );
});
