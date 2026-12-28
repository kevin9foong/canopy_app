import type { CardV1, DraftV1 } from "../../src/board-api";
import type { Client, SessionManager } from "../../src/client";
import type { AttemptV1 } from "../../src/progress-api";
import { flows, type Flow } from "../../src/flow";
import { createFolders } from "./folders";

/** What a check can do to the simulated agents. */
export type Agents = {
  /** End the run of a task as an agent would. */
  finish(id: number, status: string, text: string): void;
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
  /** How each run of a task went. */
  runs(id: number): string[];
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
  // The chains that take turns, and the last task that had one, by project.
  let line: number[][] = [];
  const turns = new Map<string, number>();

  const draftOf = (id: number) => agents.saved(id);
  const last = (id: number) => attempts.filter((a) => a.task === id).at(-1);
  const running = (id: number) => last(id)?.status === "running";
  const coming = (id: number) =>
    running(id) || waiting.some((w) => w.id === id);
  const ready = (id: number) =>
    draftOf(id).dependencies.every(
      (d) => last(d)?.status === "done" && !coming(d),
    );
  /** The line of a project, and the chain that has the turn. */
  function lineOf(project: string) {
    const mine = line.filter((c) => draftOf(c[0]).project === project);
    const turn = mine.find((chain) => chain.includes(turns.get(project)!));
    return { mine, turn };
  }
  function turnOf(id: number) {
    const { mine, turn } = lineOf(draftOf(id).project);
    const order = [turn ?? [], ...mine.filter((chain) => chain !== turn)];
    const place = order.findIndex((chain) => chain.includes(id));
    return place < 0 ? undefined : place;
  }
  /** A task of the chain that goes before the one of this task. */
  function behind(id: number, at: number) {
    const { project } = draftOf(id);
    const { mine, turn } = lineOf(project);
    // The line waits for what a person started outside it.
    const outside = cards
      .filter((c) => c.draft.project === project && coming(c.id))
      .map((c) => c.id)
      .filter((other) => !line.some((chain) => chain.includes(other)));
    const order = [
      turn ?? [],
      ...outside.map((other) => [other]),
      ...mine.filter((chain) => chain !== turn),
    ];
    const by = Math.max(at, Date.now());
    const goes = (other: number) =>
      running(other) ||
      (ready(other) && waiting.some((w) => w.id === other && w.at <= by));
    const place = order.findIndex((chain) => chain.includes(id));
    if (place < 0 || outside.includes(id) || !ready(id)) return;
    return order.slice(0, place).reverse().flat().find(goes);
  }
  /** None of these chains has the turn any more. */
  function yieldTurn(chains: number[][]) {
    for (const [project, id] of turns)
      if (chains.some((chain) => chain.includes(id))) turns.delete(project);
  }
  /** With `join`, only for a chain that is in line. Without it, the chains
   * that run or wait already go first. */
  function lineUp(asked: number[], join: boolean) {
    const projects = asked.map((id) => draftOf(id).project);
    const going = cards
      .filter((c) => projects.includes(c.draft.project) && coming(c.id))
      .map((c) => c.id)
      .sort((a, b) => Number(running(b)) - Number(running(a)));
    const ids = join ? asked : [...going, ...asked];
    /** The chain after which the next one gets in line. */
    let ahead: number[] | undefined;
    const at = ({ places }: Flow) =>
      ids.findIndex((id) => places.some((place) => place.id === id));
    for (const flow of flows(cards).sort((a, b) => at(a) - at(b))) {
      if (at(flow) < 0) continue;
      const chain = flow.places.map((place) => place.id);
      const mine = (other: number[]) => other.some((id) => chain.includes(id));
      const old = line.find((c) => mine(c) && (join || c.some(coming)));
      if (old) {
        old.push(...chain.filter((id) => !old.includes(id)));
        if (!ahead || line.indexOf(old) > line.indexOf(ahead)) ahead = old;
      } else if (!join) {
        line = line.filter((c) => !mine(c));
        yieldTurn([chain]);
        if (at(flow) < going.length) {
          line.splice(ahead ? line.indexOf(ahead) + 1 : 0, 0, chain);
          ahead = chain;
        } else line.push(chain);
      }
    }
  }
  /** Out of the line, so that they wait for no turn. */
  function leave(ids: number[]) {
    line = line
      .map((chain) => chain.filter((id) => !ids.includes(id)))
      .filter((chain) => chain.length > 0);
  }
  /** These chains get this order, in the places that they have in line. One
   * that has started keeps its place. */
  function changeTurns(ids: number[]) {
    const at = (chain: number[]) => ids.findIndex((id) => chain.includes(id));
    const free = line.filter((c) => at(c) >= 0 && !c.some(running));
    const next = [...free].sort((a, b) => at(a) - at(b));
    yieldTurn(free);
    line = line.map((c) => (free.includes(c) ? next.shift()! : c));
  }
  function start() {
    for (const { id, at } of [...waiting]) {
      const { provider, cwd, project } = draftOf(id);
      if (cards.filter((c) => running(c.id)).length >= 4) break;
      if (at > Date.now() || !ready(id) || behind(id, at)) continue;
      waiting = waiting.filter((w) => w.id !== id);
      if (line.some((chain) => chain.includes(id))) turns.set(project, id);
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
    runs: (id) => attempts.filter((a) => a.task === id).map((a) => a.status),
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
      if (action.kind === "remove") {
        line = line
          .map((chain) => chain.filter((id) => id !== action.id))
          .filter((chain) => chain.length > 0);
        cards = cards
          .filter((c) => c.id !== action.id)
          .map((card) => {
            const dependencies = card.draft.dependencies.filter(
              (id) => id !== action.id,
            );
            return { ...card, draft: { ...card.draft, dependencies } };
          });
      }
      if (action.kind === "order") {
        const places = cards.flatMap((c, at) =>
          action.ids.includes(c.id) ? [at] : [],
        );
        const moved = action.ids.map((id) => cards.find((c) => c.id === id)!);
        cards = [...cards];
        places.forEach((at, n) => (cards[at] = moved[n]));
      }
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
        start();
      }
      if (action.kind === "backup")
        backups.set(action.data.token, { claimed: true, data: action.data });
      if (action.kind === "claim") backups.get(action.token)!.claimed = true;
      if (action.kind === "remove") backups.delete(action.token);
      return { backups: [] };
    },
    async queue(action) {
      if (action.kind === "turns") {
        const ids = action.ids.filter((id) => waiting.some((w) => w.id === id));
        if (action.turns) {
          lineUp(ids, false);
          changeTurns(ids);
        } else leave(ids);
        start();
        return;
      }
      waiting = waiting.filter((w) => !action.ids.includes(w.id));
      if (action.kind === "run" && action.turns === false) leave(action.ids);
      else if (action.kind === "run") lineUp(action.ids, !action.turns);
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
            behind: behind(id, queued.at),
            turn: turnOf(id),
            started: String(queued.at),
            finished: "",
          };
        if (!attempt) return [];
        const { status, started, finished } = attempt;
        const summary =
          status === "running"
            ? "Editing client.ts"
            : (attempt.evidence[0] ?? attempt.outputs[0]?.text ?? "");
        return {
          id,
          status,
          summary,
          attempt: attempt.id,
          turn: status === "running" ? turnOf(id) : undefined,
          started,
          finished,
        };
      });
      return { activity, history: [] };
    },
  };
}
