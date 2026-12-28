import type { CardV1, DraftV1 } from "../../src/board-api";
import type { Client, SessionManager } from "../../src/client";
import type { AttemptV1 } from "../../src/progress-api";
import { createFolders } from "./folders";

/** What a check can do to the simulated agents. */
export type Agents = {
  /** End the run of a task as an agent would. */
  finish(id: number, status: string, text: string): void;
  /** The tasks that are saved. */
  tasks(): number[];
  /** Hold each save until it is let go. */
  save?: Promise<void>;
  /** Refuse to give the tasks, as while another program holds the database. */
  locked?: boolean;
  /** What the folder picker answers next. */
  picks: string[];
  /** The instruction and images of a saved task. */
  saved(id: number): DraftV1;
  /** The type and size of an image that a task keeps. */
  image(path: string): Promise<string>;
};

const draft = (
  title: string,
  provider: string,
  after: number[] = [],
  project = "Canopy",
): DraftV1 => ({
  title,
  instruction: title + " and say what you found.",
  project,
  cwd: "/work/canopy",
  provider,
  mode: "new",
  session: "",
  dependencies: after,
  inputs: [],
  workspace: null,
  checks: [],
  retries: 0,
  timeoutSeconds: 14400,
});

/** A chain that spreads out and joins, one task alone, and one task of
 * another project. The rules are those of src/queue.rs. */
export function overnight(client: Client): SessionManager {
  if (import.meta.env.MODE !== "canopy-fixture")
    throw Error("Overnight simulation disabled");
  let cards: CardV1[] = [
    draft("Research the schema", "claude"),
    draft("Build the client", "claude", [1]),
    draft("Build the page", "codex", [1]),
    draft("Review both", "codex", [2, 3]),
    draft("Run the linter", "shell"),
    draft("Draft the form", "claude", [], "FormSG"),
  ].map((draft, index) => ({ id: index + 1, revision: 1, draft }));
  /** A removed task keeps its ID, so no other one gets it. */
  let newest = cards.length;
  /** The task that was after each removed one. */
  const nextOf = new Map<number, number | undefined>();
  const attempts: (AttemptV1 & { task: number })[] = [];
  const backups = new Map<string, { claimed: boolean; data: unknown }>();
  let waiting: { id: number; at: number }[] = [];

  const last = (id: number) => attempts.filter((a) => a.task === id).at(-1);
  const running = (id: number) => last(id)?.status === "running";
  function start() {
    for (const { id, at } of [...waiting]) {
      const { draft } = cards.find((c) => c.id === id)!;
      const { provider, cwd } = draft;
      const ready = draft.dependencies.every((d) => last(d)?.status === "done");
      if (at > Date.now() || !ready) continue;
      waiting = waiting.filter((w) => w.id !== id);
      attempts.push({
        task: id,
        id: attempts.length + 1,
        run: attempts.length + 1,
        revision: 1,
        provider,
        cwd,
        session: "session-" + id,
        turn: "",
        status: "running",
        started: String(Date.now()),
        finished: "",
        evidence: [],
        checks: [],
        outputs: [],
        artifacts: [],
        inputs: [],
      });
    }
  }
  const images = new Map<string, Blob>();
  const agents: Agents = {
    tasks: () => cards.map((card) => card.id),
    picks: [],
    saved: (id) => cards.find((c) => c.id === id)!.draft,
    async image(path) {
      const blob = images.get(path)!;
      const { width, height } = await createImageBitmap(blob);
      return `${blob.type} ${width}x${height}`;
    },
    finish(id, status, text) {
      const attempt = last(id)!;
      attempt.status = status;
      attempt.finished = String(Date.now());
      if (status === "interrupted")
        attempt.evidence = ["Not allowed · " + text];
      else
        attempt.outputs = [
          { name: status === "failed" ? "error" : "output", text },
        ];
      start();
    },
  };
  (window as Window & { agents?: Agents }).agents = agents;

  const catalog = { active: 1, sessions: [{ id: 1, ended: false }] };
  return {
    client: () => client,
    list: async () => catalog,
    select: async () => catalog,
    async create() {
      throw Error("Single terminal fixture");
    },
    async board(action) {
      // The words of SQLite.
      if (agents.locked) throw Error("database is locked");
      if (action.kind === "remove") {
        const { id } = action;
        const card = cards.find((c) => c.id === id)!;
        const known = cards;
        nextOf.set(id, cards[cards.indexOf(card) + 1]?.id);
        // A task that still waits for it waits for the tasks before it.
        const done = last(id)?.status === "done";
        const ahead = done ? [] : card.draft.dependencies;
        cards = cards
          .filter((c) => c !== card)
          .map((card) => {
            const { dependencies: old } = card.draft;
            if (!old.includes(id)) return card;
            const kept = old.filter((other) => other !== id);
            // What another one waits for already needs no line of its own.
            const waits = (id: number, seen = new Set<number>()) => {
              const before = known.find((c) => c.id === id)!.draft.dependencies;
              for (const other of before)
                if (!seen.has(other)) waits(other, seen.add(other));
              return seen;
            };
            const covered = [...kept, ...ahead].flatMap((id) => [...waits(id)]);
            const added = ahead.filter((id) => !covered.includes(id));
            const dependencies = [...new Set([...kept, ...added])];
            const revision = card.revision + (done ? 0 : 1);
            return {
              ...card,
              revision,
              draft: { ...card.draft, dependencies },
            };
          });
      }
      if (action.kind === "restore") {
        const id = ++newest;
        const next = cards.findIndex((c) => c.id === nextOf.get(action.id));
        const at = next < 0 ? cards.length : next;
        const card = { id, revision: 1, draft: action.draft };
        cards = [...cards.slice(0, at), card, ...cards.slice(at)];
        for (const [other, after] of nextOf)
          if (after === action.id) nextOf.set(other, id);
      }
      if (action.kind === "save") {
        await agents.save;
        const { id, draft } = action;
        const old = cards.find((c) => c.id === id);
        if (old)
          cards = cards.map((c) =>
            c === old ? { ...c, revision: c.revision + 1, draft } : c,
          );
        else cards = [...cards, { id: ++newest, revision: 1, draft }];
      }
      return cards;
    },
    async chooseFolders(one) {
      if (!one) throw Error("A task has one folder");
      return agents.picks;
    },
    // The same words as in src/files.rs.
    checkFolder: async (path) =>
      path === "/work/gone"
        ? "This folder does not exist. Choose another one."
        : "",
    listFolders: createFolders(),
    async suggest(provider, _cwd, text) {
      const word = /\S*$/.exec(text)![0];
      const lists: Record<string, [string, string][]> = {
        claude: [
          ["/review ", "Review a pull request"],
          ["/release ", "Write the release notes"],
          ["@src/board.tsx ", ""],
        ],
        codex: [["$review ", "Review a pull request"]],
        shell: [
          ["checkout ", "Switch branches"],
          ["cherry-pick ", "Apply a commit"],
          ["src/", ""],
        ],
      };
      const items = lists[provider]
        .filter(([text]) => word && text.startsWith(word))
        .map(([text, detail]) => ({ text, detail }));
      return { word, items };
    },
    taskImages: {
      async save(image) {
        const path = `/profile/task images/${images.size + 1}`;
        images.set(path, image);
        return path;
      },
      async read(path) {
        const image = images.get(path);
        if (!image) throw Error("not found");
        return image.arrayBuffer();
      },
    },
    async projects() {
      return {
        projects: [
          { id: 1, name: "Canopy", folders: ["/work/canopy", "/work/site"] },
          { id: 2, name: "Notes", folders: [] },
        ],
        bindings: [{ id: 1, project: 1, folder: 1 }],
      };
    },
    async control(action) {
      if (action.kind === "accept") {
        attempts.push({
          ...last(action.task)!,
          id: attempts.length + 1,
          status: "done",
          evidence: ["Marked as done by you"],
        });
        start();
      }
      if (action.kind === "backup")
        backups.set(action.data.token, { claimed: true, data: action.data });
      if (action.kind === "claim") backups.get(action.token)!.claimed = true;
      if (action.kind === "remove") backups.delete(action.token);
      return { backups: [] };
    },
    async queue(action) {
      waiting = waiting.filter((w) => !action.ids.includes(w.id));
      if (action.kind === "run")
        waiting.push(
          ...action.ids
            .filter((id) => !running(id))
            .map((id) => ({ id, at: Number(action.at ?? 0) })),
        );
      else
        for (const id of action.ids)
          if (running(id)) agents.finish(id, "cancelled", "");
      start();
    },
    async progress(action) {
      if (action.kind === "details")
        return {
          activity: [],
          history: attempts.filter((a) => a.task === action.id).reverse(),
        };
      const activity = cards.flatMap(({ id }) => {
        const queued = waiting.find((w) => w.id === id);
        const attempt = last(id);
        if (queued)
          return {
            id,
            status: "queued",
            summary: "",
            attempt: attempt?.id ?? null,
            started: String(queued.at),
            finished: "",
          };
        if (!attempt) return [];
        const { status, started, finished } = attempt;
        const summary =
          status === "running"
            ? "Editing client.ts"
            : (attempt.evidence[0] ?? attempt.outputs[0]?.text ?? "");
        return { id, status, summary, attempt: attempt.id, started, finished };
      });
      return { activity, history: [] };
    },
  };
}
