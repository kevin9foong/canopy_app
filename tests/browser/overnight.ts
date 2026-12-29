import type { CardV1, DraftV1 } from "../../src/board-api";
import type { Client, SessionManager } from "../../src/client";
import type { AttemptV1 } from "../../src/progress-api";
import type { createDesk } from "./desk";
import { flows, type Flow } from "../../src/flow";
import { createFolders } from "./folders";

/** What a check can do to the simulated agents. */
export type Agents = {
  /** End the run of a task as an agent would. A command has its own record
   * and prints the text. */
  finish(id: number, status: string, text: string, record?: string): void;
  /** Why a task cannot start, until it is asked to run again. */
  problems: Map<number, string>;
  /** A command works in a tab too, as when a terminal is free. */
  commandTabs?: boolean;
  /** The task that a person saved last. */
  newest(): number;
  /** Refuse to read the results of a task. */
  unreadable?: boolean;
  /** How each run of a task went. */
  runs(id: number): string[];
  /** Hold each stop until it is let go, as an agent that is slow to end. */
  stop?: Promise<void>;
  /** What the agent of a task does now. */
  doing(id: number, text: string): void;
  /** How often Canopy asked for attention behind another app. */
  asked: number;
  /** Canopy ends with no warning and starts again, after the start time of the
   * tasks when `late`. */
  restart(late?: boolean): void;
  /** The tasks that are saved. */
  tasks(): number[];
  /** Another window saves this task as it is. */
  touch(id: number): void;
  /** Hold each save until it is let go. */
  save?: Promise<void>;
  /** Refuse to give the tasks, as while another program holds the database. */
  locked?: boolean;
  /** Refuse to say what the tasks do now. */
  blind?: boolean;
  /** A folder that was there when a task was saved, and is not now. */
  gone?: string;
  /** The agents do not say which models they have. */
  modelless?: boolean;
  /** What the folder picker answers next. */
  picks: string[];
  /** The instruction and images of a saved task. */
  saved(id: number): DraftV1;
  /** The type and size of an image that a task keeps. */
  image(path: string): Promise<string>;
  /** The person chooses an item in the menu bar. */
  menu?(item: string): void;
};

/** Where the agents of the tasks work, when the page has more terminals. */
type Desk = ReturnType<typeof createDesk>["controls"];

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
export function overnight(
  client: Client,
  desk?: Desk,
  /** The tab of each agent is closed, so its session opens in a new one. */
  apart = false,
): SessionManager {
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
  // The chains that take turns, and the last task that had one, by project.
  let line: number[][] = [];
  const turns = new Map<string, number>();
  /** They waited when Canopy ended. */
  let missed: { id: number; at: number }[] = [];

  // The terminal of each task. A task that joined one has its card from there.
  const terminals = new Map<number, number>();
  /** The ones that Canopy opened for a task. */
  const own = new Set<number>();
  const terminalOf = (id: number) => {
    const pane = terminals.get(id);
    return desk?.state().sessions.find((s) => s.id === pane && !s.ended);
  };
  const draftOf = (id: number) => agents.saved(id);
  const last = (id: number) => attempts.filter((a) => a.task === id).at(-1);
  const running = (id: number) => last(id)?.status === "running";
  /** Only a change to the task itself makes its result out of date. */
  function status(id: number): string | undefined {
    const attempt = last(id);
    const card = cards.find((c) => c.id === id)!;
    return attempt?.status === "done" && attempt.revision < card.revision
      ? "stale"
      : attempt?.status;
  }
  const changed = "Edited since it ran";
  const coming = (id: number) =>
    running(id) || waiting.some((w) => w.id === id);
  const ready = (id: number) =>
    draftOf(id).dependencies.every((d) => status(d) === "done" && !coming(d));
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
      const { title, mode } = draftOf(id);
      const agent = mode === "new" && provider !== "shell";
      const command = provider === "shell" && agents.commandTabs;
      const old = terminalOf(id);
      if (old && own.has(old.id) && !old.working) desk!.remove(old.id);
      if (agent || command) terminals.delete(id);
      if (desk && (agent || command) && !apart) {
        const pane = desk.openBehind(title, project);
        terminals.set(id, pane);
        own.add(pane);
        desk.work(
          pane,
          command
            ? { working: true }
            : {
                working: true,
                agent: provider,
                doing: "Editing client.ts",
              },
        );
      }
      if (line.some((chain) => chain.includes(id))) turns.set(project, id);
      attempts.push({
        task: id,
        id: attempts.length + 1,
        run: attempts.length + 1,
        revision: cards.find((c) => c.id === id)!.revision,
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
        used: !agent
          ? []
          : draftOf(id).dependencies.flatMap((source) => {
              const from = last(source);
              const { title } = draftOf(source);
              const good = from?.outputs.find((o) => o.name !== "error");
              if (!good?.text) return [];
              const { name: output, text } = good;
              return {
                task: source,
                title,
                output,
                text,
                finished: from!.finished,
                newer: null,
              };
            }),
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
  const doing = new Map<number, string>();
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
    runs: (id) => attempts.filter((a) => a.task === id).map((a) => a.status),
    doing: (id, text) => void doing.set(id, text),
    asked: 0,
    tasks: () => cards.map((card) => card.id),
    picks: [],
    problems: new Map(),
    touch(id) {
      cards = cards.map((c) =>
        c.id === id ? { ...c, revision: c.revision + 1 } : c,
      );
    },
    newest: () => newest,
    saved: (id) => cards.find((c) => c.id === id)!.draft,
    async image(path) {
      const blob = images.get(path)!;
      const { width, height } = await createImageBitmap(blob);
      return `${blob.type} ${width}x${height}`;
    },
    finish(id, status, text, record) {
      const attempt = last(id)!;
      attempt.status = status;
      const pane = terminalOf(id)?.id;
      if (pane) desk!.work(pane, { working: false, doing: undefined });
      const unseen = pane && desk!.state().active !== pane;
      if (unseen && attempt.provider === "shell" && status === "done")
        desk!.remove(pane);
      // Nobody saw the end of a run that Canopy lost.
      if (status !== "review") attempt.finished = String(Date.now());
      if (record) {
        attempt.evidence = [record];
        attempt.outputs = [{ name: "stdout", text }];
      } else if (status === "interrupted")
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
    menu(handler) {
      agents.menu = handler;
    },
    attention: async () => void agents.asked++,
    list: async () => catalog,
    select: async () => catalog,
    async create() {
      throw Error("Single terminal fixture");
    },
    async board(action) {
      // The words of SQLite.
      if (agents.locked) throw Error("database is locked");
      if (action.kind === "remove") {
        line = line
          .map((chain) => chain.filter((id) => id !== action.id))
          .filter((chain) => chain.length > 0);
        const { id } = action;
        const session = terminalOf(id);
        if (session && own.has(session.id) && !session.working)
          desk!.remove(session.id);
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
              draft: {
                ...card.draft,
                dependencies,
                ignores: card.draft.ignores?.filter((other) => other !== id),
              },
            };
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
      if (action.kind === "restore") {
        const id = ++newest;
        const next = cards.findIndex((c) => c.id === nextOf.get(action.id));
        const at = next < 0 ? cards.length : next;
        const card = { id, revision: 1, draft: action.draft };
        cards = [...cards.slice(0, at), card, ...cards.slice(at)];
        for (const [other, after] of nextOf)
          if (after === action.id) nextOf.set(other, id);
      }
      if (action.kind === "swap") {
        const { task, with: other } = action;
        await agents.save;
        for (const { id, revision } of [task, other])
          if (cards.find((c) => c.id === id)?.revision !== revision)
            throw Error(
              "These tasks changed in another window. Look at them and try again",
            );
        const swapped = (id: number) =>
          id === task.id ? other.id : id === other.id ? task.id : id;
        const old = new Map(cards.map((c) => [c.id, c.draft.dependencies]));
        cards = cards.map((card) => {
          const dependencies = old.get(swapped(card.id))!.map(swapped);
          const was = new Set(old.get(card.id));
          return dependencies.length === was.size &&
            dependencies.every((id) => was.has(id))
            ? card
            : {
                ...card,
                revision: card.revision + 1,
                draft: { ...card.draft, dependencies },
              };
        });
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
      if (action.kind === "remove") start();
      return cards;
    },
    async chooseFolders(one) {
      if (!one) throw Error("A task has one folder");
      return agents.picks;
    },
    // The same words as in src/files.rs.
    checkFolder: async (path) =>
      path === "/work/gone" || path === agents.gone
        ? "This folder does not exist. Choose another one."
        : "",
    listFolders: createFolders(),
    async listModels(provider, cwd, asked) {
      if (agents.modelless) throw Error("Claude Code is not installed.");
      const usual = ["low", "medium", "high", "xhigh", "max"];
      const model = (id: string, name: string, efforts = usual) => ({
        id,
        name,
        other: false,
        efforts,
      });
      // Another folder and another model can each have their own settings.
      if (provider === "claude") {
        const own = asked || (cwd === "/work/site" ? "haiku" : "opus");
        const efforts: Record<string, string> = {
          fable: "high",
          "claude-haiku-4-5": "",
        };
        return {
          model: own,
          effort: efforts[own] ?? "low",
          models: [
            model("opus", "Opus 5.6"),
            model("fable", "Fable 5.2"),
            model("sonnet", "Sonnet 5.6"),
            model("haiku", "Haiku 5.5"),
            { ...model("claude-opus-5-5", "Opus 5.5"), other: true },
            { ...model("claude-haiku-4-5", "Haiku 4.5", []), other: true },
          ],
        };
      }
      return {
        model: asked || "gpt-6.2-sol",
        effort: "medium",
        models: [
          model("gpt-6.2-sol", "GPT-6.2-Sol", [...usual, "ultra"]),
          model("gpt-6-luna", "GPT-6-Luna"),
        ],
      };
    },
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
      if (action.kind === "confirm") {
        const attempt = attempts.find((a) => a.id === action.attempt)!;
        attempt.status = "interrupted";
        attempt.finished = String(Date.now());
        attempt.evidence = [
          "Operator confirmed process stopped. External effects unknown.",
        ];
      }
      if (action.kind === "accept") {
        if (!last(action.task)!.finished)
          throw Error("The task has no result yet");
        attempts.push({
          ...last(action.task)!,
          id: attempts.length + 1,
          revision: cards.find((c) => c.id === action.task)!.revision,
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
      if (action.kind === "join") {
        const { terminal, title, project } = action;
        const known = cards.find((c) => terminals.get(c.id) === terminal);
        if (known) return known.id;
        const session = desk?.state().sessions.find((s) => s.id === terminal);
        if (!session) throw "This terminal was closed";
        const id = ++newest;
        const card = draft(title, session.agent ?? "terminal", [], project);
        cards = [...cards, { id, revision: 1, draft: card }];
        Object.assign(card, { mode: "existing", instruction: title });
        terminals.set(id, terminal);
        waiting.push({ id, at: 0 });
        start();
        return id;
      }
      if (action.kind === "open") {
        const { title, project } = cards.find((c) => c.id === action.id)!.draft;
        const pane = desk!.openBehind(title, project);
        terminals.set(action.id, pane);
        own.add(pane);
        return pane;
      }
      if (action.kind === "run") goOn(action.ids, Number(action.at ?? 0));
      if (action.kind === "putBack") {
        const at = Number(action.at ?? 0);
        waiting.push(
          ...missed.map((m) => ({ id: m.id, at: Math.max(m.at, at) })),
        );
        missed = [];
        start();
        return null;
      }
      if (action.kind !== "turns")
        missed = missed.filter((m) => !action.ids.includes(m.id));
      if (action.kind === "turns") {
        const ids = action.ids.filter((id) => waiting.some((w) => w.id === id));
        if (action.turns) {
          lineUp(ids, false);
          changeTurns(ids);
        } else leave(ids);
        start();
        return null;
      }
      // The same words as in src/queue.rs.
      for (const { id, draft } of cards)
        if (
          action.kind === "run" &&
          action.ids.includes(id) &&
          draft.cwd === agents.gone
        )
          throw Error(
            `“${draft.title}” cannot run: The folder ${draft.cwd} does not exist. Choose another one`,
          );
      waiting = waiting.filter((w) => !action.ids.includes(w.id));
      for (const id of action.ids) agents.problems.delete(id);
      if (action.kind === "run" && action.turns === false) leave(action.ids);
      else if (action.kind === "run") lineUp(action.ids, !action.turns);
      if (action.kind === "run")
        waiting.push(
          ...action.ids
            .filter((id) => !running(id))
            .map((id) => ({ id, at: Number(action.at ?? 0) })),
        );
      else
        for (const id of action.ids.filter(running)) {
          const attempt = last(id);
          const end = () => {
            if (last(id) === attempt && running(id))
              agents.finish(id, "cancelled", "");
          };
          if (agents.stop) void agents.stop.then(end);
          else end();
        }
      start();
      return null;
    },
    async progress(action) {
      if (action.kind === "details" && agents.unreadable)
        throw Error("The database is locked");
      if (agents.blind) throw Error("database is locked");
      if (action.kind === "details")
        return {
          activity: [],
          history: attempts
            .filter((a) => a.task === action.id)
            .reverse()
            .map((attempt) => ({
              ...attempt,
              used: attempt.used.map((used) => {
                const from = attempts
                  .filter((a) => a.task === used.task && a.status === "done")
                  .at(-1);
                const words = from?.outputs.find((o) => o.name === used.output);
                const other = !!words && words.text !== used.text;
                return { ...used, newer: other ? from!.finished : null };
              }),
            })),
        };
      const activity = cards.flatMap(({ id }) => {
        const queued = waiting.find((w) => w.id === id);
        const attempt = last(id);
        const problem = agents.problems.get(id);
        if (problem)
          return {
            id,
            status: "failed",
            summary: problem,
            attempt: attempt?.id ?? null,
            started: "0",
            finished: "",
          };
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
            behind: behind(id, queued.at),
            turn: turnOf(id),
            started: String(queued.at),
            finished: "",
          };
        // A task in the queue waits for this one, and nothing runs it.
        const queue = cards.filter((c) => waiting.some((w) => w.id === c.id));
        const held = queue.some((c) => c.draft.dependencies.includes(id))
          ? {
              stale: ["changed", changed],
              cancelled: ["stopped", "Stopped"],
              never: ["unstarted", "Not started"],
            }[status(id) ?? "never"]
          : undefined;
        if (!attempt)
          return held
            ? {
                id,
                status: held[0],
                summary: held[1],
                attempt: null,
                started: "0",
                finished: "",
              }
            : [];
        const { started, finished } = attempt;
        const session = terminalOf(id);
        // A task in a terminal does what the agent there says.
        const state =
          attempt.status !== "running" || !session
            ? status(id)!
            : session.bell
              ? "waiting"
              : session.working
                ? "running"
                : "open";
        const summary =
          attempt.status === "running"
            ? state === "waiting"
              ? "Waits for your answer"
              : session
                ? (session.doing ?? "")
                : (doing.get(id) ?? "Editing client.ts")
            : attempt.status === "review"
              ? "Canopy closed while this ran"
              : held
                ? held[1]
                : attempt.status === "done" && status(id) === "stale"
                  ? changed
                  : (attempt.evidence[0] ?? attempt.outputs[0]?.text ?? "");
        return {
          id,
          status: held ? held[0] : state,
          summary,
          attempt: attempt.id,
          turn: attempt.status === "running" ? turnOf(id) : undefined,
          started,
          finished,
          ...(session && { terminal: session.id }),
        };
      });
      return { activity, history: [] };
    },
  };
}
