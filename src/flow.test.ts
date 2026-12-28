import { expect, test } from "vitest";
import type { CardV1 } from "./board-api";
import {
  arrange,
  cardNames,
  clock,
  flows,
  followers,
  freed,
  fromHere,
  inProgress,
  limitEnds,
  missedWords,
  plain,
  reason,
  startable,
  stateWord,
  steps,
  toRun,
  type Spot,
  type Step,
  neighbour,
  terminalSteps,
  type OpenTerminal,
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

test("a task that goes into the upper branch leaves that branch on top", () => {
  const row = (cards: CardV1[], id: number) =>
    flows(cards)[0].places.find((place) => place.id === id)!.row;
  const [first, lower, last] = [card(1), card(3, [1]), card(4, [2, 3])];
  const cards = [first, card(2, [5]), lower, last, card(5, [1])];
  expect(row(cards, 5)).toBeLessThan(row(cards, 3));
  expect(flows(cards)[0].places.map((p) => p.id)).toEqual([1, 5, 3, 2, 4]);
  const below = [first, card(2, [1]), card(3, [5]), last, card(5, [1])];
  expect(row(below, 2)).toBeLessThan(row(below, 5));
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

test("a start time that is not today says tomorrow", () => {
  const at = (day: number, hour: number) =>
    new Date(2026, 0, day, hour).getTime();
  const line = (start: number, now: number) =>
    steps([card(1)], [did(1, "queued", String(start))], new Set(), now).get(1)!
      .line;
  const one = clock(at(2, 1));
  expect(line(at(2, 1), at(1, 22))).toBe(`Tomorrow at ${one}`);
  expect(line(at(2, 1), at(2, 0))).toBe(`Starts at ${one}`);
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

test.each([
  ["You've hit your session limit · resets 3am (Asia/Singapore)", "03:00"],
  ["You've hit your usage limit. Try again at 12:05 PM.", "12:05"],
  ["Claude usage limit reached. Your limit resets at 12am.", "00:00"],
  // The page has no field for a day.
  ["You've hit your weekly limit · resets Dec 30, 3pm", undefined],
  ["Tests failed at 3pm", undefined],
])("the end of a limit is a time to start: %s", (reason, time) => {
  expect(limitEnds(reason)).toBe(time);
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
  const old = { ...did(2, "stale"), summary: "Edited since it ran" };
  const all = steps([card(1), card(2)], [never, old], new Set(), 0);
  expect(all.get(1)!.line).toBe("Could not start · No folder");
  expect(stateWord(all.get(2)!)).toBe("Edited since it ran");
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
  expect(ids(cards, later)).toEqual([[3, 1], [5]]);
  // All of it changes, and nothing moves.
  const turned = [did(1, "failed"), did(2, "running"), did(3, "done")];
  const done = [...turned, did(4, "done"), did(5, "running")];
  expect(ids(cards, done)).toEqual([[3, 1], [5]]);
  // A step after a task stays with it. New work is after the old.
  const more = [...cards, card(6, [5]), card(7), card(8), card(9, [8])];
  expect(ids(more, done)).toEqual([[3, 1, 7, 8], [5]]);
  // The next visit looks anew, and what did not start is in the order written.
  expect(ids(more, done, new Map())).toEqual([[1, 5, 7, 8], [3]]);
});

test("a task that a person stopped says so until it has ended", () => {
  const running = { ...did(1, "running"), summary: "Editing client.ts" };
  const all = (stopping: Set<number>) =>
    steps([card(1)], [running], new Set(), 0, stopping).get(1)!.line;
  expect(all(new Set())).toBe("Editing client.ts");
  expect(all(new Set([10]))).toBe("Stopping…");
});

test("what can start without a task waits for that task alone", () => {
  const cards = [card(1), card(2, [1]), card(3, [1, 2]), card(4, [1])];
  const all = (one: string, two = "queued") =>
    steps(
      cards,
      [did(1, one), did(2, two), did(3, "queued"), did(4, "queued")],
      new Set(),
      0,
    );
  const ids = (id: number, at: Map<number, Step>) =>
    freed(id, at).map((step) => step.card.id);
  expect(ids(1, all("failed"))).toEqual([2, 4]);
  // A task takes over what the removed one waits for.
  expect(ids(2, all("failed", "failed"))).toEqual([]);
  expect(ids(2, all("done", "failed"))).toEqual([3]);
  // One that is done holds nothing back, and one that nobody ran stays so.
  expect(ids(1, all("done"))).toEqual([]);
  expect(ids(1, all("failed", "cancelled"))).toEqual([4]);
});

test("every state of a task that holds up its chain needs the person", () => {
  for (const status of [
    "waiting",
    "failed",
    "interrupted",
    "review",
    "changed",
    "stopped",
    "unstarted",
  ]) {
    const cards = [card(1), card(2, [1])];
    const all = steps(cards, [did(1, status), did(2, "queued")], new Set(), 0);
    expect(all.get(1)!.phase, status).toBe("needs");
    expect(all.get(2)!.line, status).toBe("Waits for “T1”");
    // Run at the top of the page starts it when nothing is wrong with it.
    expect(startable(all.get(1)!), status).toBe(
      ["changed", "stopped", "unstarted"].includes(status),
    );
  }
});

test("a done task runs again with those after it, but not what goes on", () => {
  const cards = [1, 2, 3, 4, 5, 6].map((id) => card(id, id > 1 ? [1] : []));
  const states = ["done", "done", "stale", "failed", "running", "review"];
  const activity = states.map((status, n) => did(n + 1, status));
  const all = steps([...cards, card(7)], activity, new Set(), 0);
  expect(fromHere(1, all)).toEqual([1, 2, 3, 4]);
});

test("a card shows the part of a name that no other task has", () => {
  const long = "Write the tests of the import for a team with several owners";
  const names = [`${long}, part 1`, `${long}, part 12`, "Write the tests"];
  const word = "reconcile_the_billing_export_worker_";
  const files = [word + "first.sql", word + "second.sql"];
  const found = cardNames([...names, ...files]);
  expect([...names, ...files].map((name) => found.get(name))).toEqual([
    "Write the tests of the … part 1",
    "Write the tests of the … part 12",
    "Write the tests",
    "reconcile_th … g_export_worker_first.sql",
    "reconcile_th … g_export_worker_second.sql",
  ]);
  // Chains of the same steps differ in the middle.
  const steps = ["1", "2", "12"].flatMap((form) =>
    ["1", "2"].map(
      (part) => `Migrate the response export of form ${form}, part ${part}`,
    ),
  );
  expect([...cardNames(steps).values()].sort()).toEqual([
    "Migrate the … form 1, … part 1",
    "Migrate the … form 1, … part 2",
    "Migrate the … form 12, … part 1",
    "Migrate the … form 12, … part 2",
    "Migrate the … form 2, … part 1",
    "Migrate the … form 2, … part 2",
  ]);
  // One that has room, or that nobody can mistake, stays whole.
  const other =
    "Write the release notes for the web app and for the desktop app";
  expect(cardNames([other, names[2]]).get(other)).toBe(other);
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

test("a task changes places only with the one task before or after it", () => {
  const near = (cards: CardV1[], activity: ActivityV1[] = []) => {
    const all = steps(cards, activity, new Set(), 0);
    return cards.map(({ id }) => [
      neighbour(id, "earlier", all)?.card.id,
      neighbour(id, "later", all)?.card.id,
    ]);
  };
  const none = [undefined, undefined];
  const line = [card(1), card(2, [1]), card(3, [2])];
  expect(near(line)).toEqual([
    [undefined, 2],
    [1, 3],
    [2, undefined],
  ]);
  // It spreads out after the first one and joins at the last one.
  const wide = [card(1), card(2, [1]), card(3, [1]), card(4, [2, 3])];
  expect(near(wide)).toEqual([none, [1, 4], [1, 4], none]);
  // The last one waits for the first one too, and that adds nothing.
  const twice = [card(1), card(2, [1]), card(3, [1, 2])];
  expect(near(twice)).toEqual(near(line));

  // A result counts only for the task as it was.
  expect(near(line, [did(1, "done")])).toEqual([
    none,
    [undefined, 3],
    [2, undefined],
  ]);
  expect(near(line, [did(1, "running"), did(2, "queued")])[1][0]).toBe(
    undefined,
  );
  expect(near(line, [did(2, "failed")])).toEqual([none, none, none]);
  // One that nobody runs would hold up the other one.
  const at = (...times: string[]) =>
    near(
      line,
      times.map((time, n) => did(n + 1, "queued", time)),
    );
  expect(at("9", "9", "9")).toEqual(near(line));
  expect(at("9", "9")).toEqual([[undefined, 2], [1, undefined], none]);
  expect(at("9", "8")[0][1]).toBe(undefined);

  const [one, two] = line;
  const inputs = [{ name: "x", source: 1, output: "output" }];
  const uses = { ...two, draft: { ...two.draft, inputs } };
  expect(near([one, uses])).toEqual([none, none]);
});

const terminal = (id: number, now: Partial<OpenTerminal>): OpenTerminal => ({
  id,
  title: "shell " + id,
  project: "",
  cwd: "/w",
  working: false,
  done: false,
  bell: false,
  ...now,
});

test("an open terminal is a step with the words of a task", () => {
  const found = terminalSteps(
    [
      terminal(1, {}),
      terminal(2, { working: true, agent: "claude", doing: "Reading a.ts" }),
      terminal(3, { bell: "Waits for your answer", agent: "codex" }),
      terminal(4, { done: true }),
      terminal(5, { working: true }),
    ],
    [{ ...did(9, "running"), terminal: 5 }],
  );
  expect(found.map((s) => [s.card.id, stateWord(s), s.line])).toEqual([
    [-1, "Ready", "Ready"],
    [-2, "Running", "Reading a.ts"],
    [-3, "Needs you", "Waits for your answer"],
    [-4, "Done, new", "Done"],
  ]);
});

test("Canopy does not run the work that a person does in a terminal", () => {
  const joined = card(1);
  joined.draft.mode = "existing";
  const all = steps([joined, card(2, [1])], [did(1, "open")], new Set(), 0);
  expect(stateWord(all.get(1)!)).toBe("Ready");
  expect(toRun(2, all)).toEqual([2]);
  expect([...all.values()].map(startable)).toEqual([false, true]);
  expect(neighbour(2, "earlier", all)).toBe(undefined);
  // Its work is done, and only the task after it can run again.
  const after = steps(
    [card(3), joined, card(2, [1, 3])],
    [did(3, "done"), did(1, "done"), did(2, "done")],
    new Set(),
    0,
  );
  expect(fromHere(3, after)).toEqual([3, 2]);
});

test("a terminal that no task has never goes to the tasks that are done", () => {
  const all = steps([card(1)], [did(1, "done")], new Set(), 0);
  for (const step of terminalSteps([terminal(7, { done: true })], []))
    all.set(step.card.id, step);
  const found = flows([...all.values()].map((step) => step.card));
  const { open, settled } = arrange(found, all, new Map());
  const ids = (list: typeof found) => list.map((flow) => flow.places[0].id);
  expect([ids(open), ids(settled)]).toEqual([[-7], [1]]);
});

test("a task that asks for an answer still has a run to stop", () => {
  const states = ["running", "waiting", "queued", "failed", "done", "open"];
  const all = steps(
    states.map((_, id) => card(id + 1)),
    states.map((status, id) => did(id + 1, status)),
    new Set(),
    0,
  );
  expect(all.get(2)?.phase).toBe("needs");
  expect([...all.values()].filter(inProgress).map((s) => s.card.id)).toEqual([
    1, 2,
  ]);
});
