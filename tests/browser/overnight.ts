import type { CardV1 } from "../../src/board-api";
import type { Client, SessionManager } from "../../src/client";
import type { ActivityV1, AttemptV1 } from "../../src/progress-api";
import type { QueueV1 } from "../../src/queue-api";

const tasks = [
  ["Review schema", "schema approved"],
  ["Generate client", "client generated"],
  ["Run lint", "lint passed"],
  ["Publish package", "package published"],
];

export function overnight(client: Client): SessionManager {
  if (import.meta.env.MODE !== "canopy-fixture")
    throw Error("Overnight simulation disabled");

  const catalog = { active: 1, sessions: [{ id: 1, ended: false }] };
  const cards: CardV1[] = tasks.map(([title], index) => ({
    id: index + 1,
    revision: 1,
    state: "draft",
    reason: "",
    draft: {
      title,
      instruction: title,
      project: "Canopy",
      cwd: "C:\\fixture",
      provider: "codex",
      mode: "new",
      session: "",
      dependencies: index === 1 ? [1] : [],
      inputs: [],
      workspace: null,
      checks: [],
      retries: 0,
      timeoutSeconds: 120,
    },
  }));
  let queue: QueueV1 = { version: 0, ordered: [], run: null, notice: "" };
  let selected: CardV1[] = [];
  let approved = false;

  function activity({ id, revision }: CardV1): ActivityV1 {
    const item = { id, revision, runs: [1] };
    if (!approved && id === 1)
      return {
        ...item,
        status: "waiting",
        reason: "Waiting for approval",
        attempt: 1,
      };
    if (!approved && id === 2)
      return {
        ...item,
        status: "blocked",
        reason: "Blocked by #1 Review schema",
        attempt: null,
      };
    return {
      ...item,
      status: "done",
      reason: "",
      attempt: id === 2 ? 3 : id === 3 ? 2 : 1,
    };
  }

  function details({ id, revision, status, attempt }: ActivityV1): AttemptV1[] {
    if (attempt === null) return [];
    const done = status === "done";
    const start = Date.UTC(2026, 11, 22, 1, attempt);
    return [
      {
        id: attempt,
        run: 1,
        revision,
        status,
        session: "fixture-" + id,
        turn: "1",
        started: String(start),
        finished: done ? String(start + (id === 1 ? 90000 : 10000)) : "",
        evidence: ["Offline simulation"],
        checks: [],
        artifacts: [],
        inputs: [],
        outputs: done ? [{ name: "stdout", text: tasks[id - 1][1] }] : [],
      },
    ];
  }

  return {
    client: () => client,
    list: async () => catalog,
    select: async () => catalog,
    async create() {
      throw Error("Single terminal fixture");
    },
    async board(action) {
      if (action.kind !== "list") throw Error("Fixed fixture tasks");
      return cards;
    },
    async queue(action) {
      if (action.kind === "list") return queue;
      // A browser check can hold this fixture response until it inspects the UI.
      if (action.kind === "replace")
        await (window as Window & { queueWrite?: Promise<void> }).queueWrite;
      if (action.version !== queue.version || selected.length)
        throw Error("Reload the fixture to reset the queue");
      const ordered = action.ordered.map(({ id, revision }) => {
        const card = cards.find((c) => c.id === id && c.revision === revision);
        if (!card) throw Error("Unknown task revision");
        return card;
      });
      if (action.kind === "start") {
        if (
          ordered.map((c) => c.id).join() !== "1,2,3" ||
          ordered.length !== queue.ordered.length ||
          ordered.some((card, i) => card !== queue.ordered[i])
        )
          throw Error("This simulation requires tasks #1, #2 and #3 in order");
        selected = ordered;
      }
      queue = {
        version: queue.version + 1,
        ordered: selected.length ? [] : ordered,
        run: selected.length ? 1 : null,
        notice: "",
      };
      return queue;
    },
    async progress(action) {
      if (action.kind === "approve") {
        if (!selected.length || approved || action.attempt !== 1)
          throw Error("No matching pending approval");
        approved = true;
      }
      const items = selected.map(activity);
      const history =
        action.kind === "details"
          ? items.filter((item) => item.id === action.id).flatMap(details)
          : [];
      return { fixture: true, activity: items, history, notice: "" };
    },
  };
}
