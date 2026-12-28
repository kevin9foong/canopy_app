import type { CardV1, DraftV1 } from "../../src/board-api";
import type { Client, SessionManager } from "../../src/client";
import type { AttemptV1 } from "../../src/progress-api";
import { flows } from "../../src/flow";
import { createFolders } from "./folders";

/** What a check can do to the simulated agents. */
export type Agents = {
  /** End the run of a task as an agent would. */
  finish(id: number, status: string, text: string): void;
  /** Canopy ends with no warning and starts again, after the start time of the
   * tasks when `late`. */
  restart(late?: boolean): void;
  /** The tasks that are saved. */
  tasks(): number[];
  /** Hold each save until it is let go. */
  save?: Promise<void>;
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
  const attempts: (AttemptV1 & { task: number })[] = [];
  const backups = new Map<string, { claimed: boolean; data: unknown }>();
  let waiting: { id: number; at: number }[] = [];
  /** They waited when Canopy ended. */
  let missed: { id: number; at: number }[] = [];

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
  /** What waited in the chains of these tasks when Canopy ended goes on. */
  function goOn(ids: number[], from: number) {
    const chains = flows(cards)
      .map(({ places }) => places.map((place) => place.id))
      .filter((chain) => chain.some((id) => ids.includes(id)))
      .flat();
    const back = missed.filter((m) => chains.includes(m.id));
    missed = missed.filter((m) => !back.includes(m));
    waiting.push(
      ...back
        .filter((m) => !ids.includes(m.id))
        .map(({ id, at }) => ({ id, at: Math.max(at, from) })),
    );
  }
  const images = new Map<string, Blob>();
  const agents: Agents = {
    restart(late) {
      missed.push(...waiting.map(({ id, at }) => ({ id, at: late ? 1 : at })));
      waiting = [];
      for (const attempt of attempts)
        if (attempt.status === "running") {
          attempt.status = "review";
          attempt.evidence = ["Canopy closed while this ran"];
        }
    },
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
      if (action.kind === "remove")
        cards = cards
          .filter((c) => c.id !== action.id)
          .map((card) => {
            const dependencies = card.draft.dependencies.filter(
              (id) => id !== action.id,
            );
            return { ...card, draft: { ...card.draft, dependencies } };
          });
      if (action.kind === "save") {
        await agents.save;
        const { id, draft } = action;
        const old = cards.find((c) => c.id === id);
        if (old)
          cards = cards.map((c) =>
            c === old ? { ...c, revision: c.revision + 1, draft } : c,
          );
        else
          cards = [
            ...cards,
            { id: Math.max(...cards.map((c) => c.id)) + 1, revision: 1, draft },
          ];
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
        goOn([action.task], 0);
        start();
      }
      if (action.kind === "backup")
        backups.set(action.data.token, { claimed: true, data: action.data });
      if (action.kind === "claim") backups.get(action.token)!.claimed = true;
      if (action.kind === "remove") backups.delete(action.token);
      return { backups: [] };
    },
    async queue(action) {
      if (action.kind === "run") goOn(action.ids, Number(action.at ?? 0));
      if (action.kind === "putBack") {
        const at = Number(action.at ?? 0);
        waiting.push(
          ...missed.map((m) => ({ id: m.id, at: Math.max(m.at, at) })),
        );
        missed = [];
        return start();
      }
      missed = missed.filter((m) => !action.ids.includes(m.id));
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
        const left = missed.find((m) => m.id === id);
        if (left)
          return {
            id,
            status: "missed",
            summary: "Canopy closed before this ran",
            attempt: attempt?.id ?? null,
            started: String(left.at),
            finished: "",
          };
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
