import type { CardV1, DraftV1 } from "./board-api";
import type { ActivityV1 } from "./progress-api";

/** Where a task is, in the five words that the page uses. */
export type Phase = "needs" | "running" | "next" | "done" | "idle";
export const phaseWord: Record<Phase, string> = {
  needs: "Needs you",
  running: "Running",
  next: "Up next",
  done: "Done",
  idle: "Not started",
};

export type Step = {
  card: CardV1;
  phase: Phase;
  /** One line about the task now. */
  line: string;
  activity?: ActivityV1;
  /** A task of the chain that has its turn before this one. */
  ahead?: number;
  fresh: boolean;
  /** A person stopped it, so it started once. */
  stopped: boolean;
  /** The open terminal where it works. */
  terminal?: number;
};

/** An open terminal, as the page needs it. */
export type OpenTerminal = {
  id: number;
  title: string;
  /** The project is "" for Scratch. */
  project: string;
  cwd: string;
  /** The agent that runs in it. */
  agent?: string;
  /** What the agent says that it does. */
  doing?: string;
  working: boolean;
  done: boolean;
  /** Why it needs a person, in the words of its tab. */
  bell: string | false;
};

/** What a terminal does, in the phases of a task. */
export const terminalPhase = ({
  bell,
  working,
  done,
}: Pick<OpenTerminal, "bell" | "working" | "done">): Phase =>
  bell ? "needs" : working ? "running" : done ? "done" : "idle";

/** An open terminal is a step like any other. A task owns its terminal, so
 * these are the terminals that no task has. Their IDs are below zero, and a
 * task that follows one makes a task of it when it is saved. */
export function terminalSteps(
  terminals: OpenTerminal[],
  activity: ActivityV1[],
): Step[] {
  const owned = new Set(activity.map((item) => item.terminal));
  return terminals
    .filter(({ id }) => !owned.has(id))
    .map((terminal) => {
      const { id, title, project, cwd, agent } = terminal;
      const phase = terminalPhase(terminal);
      const line = {
        needs: terminal.bell || "",
        running: terminal.doing || "Working",
        next: "",
        done: phaseWord.done,
        idle: "Ready",
      }[phase];
      const draft: DraftV1 = {
        title,
        instruction: title,
        project,
        cwd,
        provider: agent ?? "terminal",
        mode: "existing",
        session: "",
        dependencies: [],
        inputs: [],
        workspace: null,
        checks: [],
        retries: 0,
        timeoutSeconds: 0,
      };
      return {
        card: { id: -id, revision: 0, draft },
        phase,
        line,
        fresh: phase === "done",
        stopped: false,
        terminal: id,
      };
    });
}

/** The work in a terminal that the person started, not Canopy. */
export const isTerminal = (draft: DraftV1) => draft.mode === "existing";

/** A question changes the card to Needs you, but the run has not ended. */
export const inProgress = (step: Step) =>
  step.phase === "running" || step.activity?.status === "waiting";

/** It works now, or waits for the work in its terminal. */
export const isLive = ({ card, activity }: Step) =>
  card.id < 0 ||
  ["running", "queued", "waiting", "open"].includes(activity?.status ?? "");

export const phases: Record<string, Phase> = {
  waiting: "needs",
  failed: "needs",
  interrupted: "needs",
  review: "needs",
  changed: "needs",
  stopped: "needs",
  unstarted: "needs",
  missed: "needs",
  running: "running",
  queued: "next",
  done: "done",
};

export const phaseOf = (item?: ActivityV1): Phase =>
  phases[item?.status ?? ""] ?? "idle";

/** Done, and nobody has opened the result. */
export const isNew = (
  item: ActivityV1 | undefined,
  seen: ReadonlySet<number>,
): boolean =>
  phaseOf(item) === "done" && !!item?.attempt && !seen.has(item.attempt);

/** The tasks that must be done before this one. */
export function before(draft: DraftV1): number[] {
  const ids = [...draft.dependencies, ...draft.inputs.map((i) => i.source)];
  if (draft.workspace !== null) ids.push(draft.workspace);
  if (draft.mode === "continue") ids.push(Number(draft.session));
  return [...new Set(ids)];
}

/** It waits for all of these tasks, and uses the result of none. */
export const onlyWaits = ({ ignores = [] }: DraftV1, ids: number[]) =>
  ids.length > 0 && ids.every((id) => ignores.includes(id));

/** The names for the cards. When two begin alike for so long that a card would
 * cut the part that differs, that part follows on the first words. */
export function cardNames(titles: string[]): Map<string, string> {
  const sorted = [...new Set(titles)].sort();
  const alike = (a: string, b = "") => {
    let at = 0;
    while (at < a.length && a[at] === b[at]) at++;
    return at;
  };
  /** The last word before this place, because a number says little alone. */
  const wordAt = (title: string, at: number) =>
    /\S*\s*\S*$/u.exec(title.slice(0, at))![0].slice(-16);
  const short = new Map(
    sorted.map((title, at): [string, string] => {
      const same = Math.max(
        alike(title, sorted[at - 1]),
        alike(title, sorted[at + 1]),
      );
      // Two lines of a card have room for about this many letters.
      if (same < 30 || title.length <= 36) return [title, title];
      const start = /^.{0,22}(?=\s)/u.exec(title)?.[0] ?? title.slice(0, 12);
      const end = wordAt(title, same) + title.slice(same);
      return [title, `${start} … ${end}`];
    }),
  );
  // Chains of the same steps differ in the middle and end alike, so these need
  // the first part that differs too.
  for (const title of sorted) {
    const twins = sorted.filter((one) => short.get(one) === short.get(title));
    if (twins.length < 2) continue;
    const tail = short.get(title)!.replace(/^.*? … /u, "");
    for (const one of twins) {
      const first = Math.min(
        ...twins.filter((two) => two !== one).map((two) => alike(one, two)),
      );
      const start = /^.{0,12}(?=\s)/u.exec(one)?.[0] ?? one.slice(0, 8);
      const part = wordAt(one, first) + /^\S*/u.exec(one.slice(first))![0];
      short.set(one, `${start} … ${part} … ${tail}`);
    }
  }
  return short;
}

export const stateWord = ({ phase, line, fresh, stopped }: Step) =>
  fresh
    ? "Done, new"
    : stopped
      ? "Stopped"
      : phase === "idle"
        ? line
        : phaseWord[phase];

export function clock(ms: number) {
  return new Date(ms).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
}

/** A time that has passed, with its day unless that is today. */
export const moment = (ms: number, now: number) =>
  new Date(ms).toDateString() === new Date(now).toDateString()
    ? clock(ms)
    : `${new Date(ms).toLocaleDateString([], { day: "numeric", month: "short" })}, ${clock(ms)}`;

/** When a task starts, which is at most a day ahead. */
export const startTime = (ms: number, now: number) =>
  (new Date(ms).getDate() === new Date(now).getDate() ? "" : "tomorrow ") +
  `at ${clock(ms)}`;
/** The same on a card, which has room for one word before the time. */
const startLine = (ms: number, now: number) =>
  `Starts ${startTime(ms, now)}`.replace("Starts tomorrow", "Tomorrow");

/** The time at which a usage limit ends, when the agent says so, as a field for
 * a time has it. */
export function limitEnds(reason: string): string | undefined {
  const [, hours, minutes = "00", half] =
    /\b(?:resets|try again)(?: at)? (\d{1,2})(?::(\d\d))? ?([ap]m)\b/i.exec(
      reason,
    ) ?? [];
  if (!half) return;
  const hour = (Number(hours) % 12) + (half.toLowerCase() === "pm" ? 12 : 0);
  return `${String(hour).padStart(2, "0")}:${minutes}`;
}

export function span(ms: number) {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 24
    ? `${hours} h ${minutes % 60} min`
    : `${Math.floor(hours / 24)} d`;
}

/** The words of an answer in Markdown, for one line of plain text. */
export const plain = (text: string) =>
  text
    // A row of a table starts with a pipe, and a command does not.
    .replace(/^[ \t]*\|[ \t:|-]*$/gm, "")
    .replace(/^[ \t]*\|(.*?)\|?[ \t]*$/gm, (_, row: string) =>
      row
        .split("|")
        .map((cell) => cell.trim())
        .filter(Boolean)
        .join(" · "),
    )
    .replace(/```\S*|\*\*|`/g, "")
    .replace(/(^|\s)#{1,6}(?=\s)|^\s*[-*>](?=\s)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

/** What a line about a run says, in plain words. Nothing for a line that only
 * says that the process ended well, or that a person stopped it. */
export function reason(line: string): string {
  const [, tool, code, more] = /^(\w+) exit=(\S+)(.*)$/.exec(line) ?? [];
  if (tool) {
    if (more.includes("timed_out=true")) return "Reached the time limit";
    if (more.includes("truncated=true")) return "Printed more than can be kept";
    if (more.includes("invalid_stream=true"))
      return "Printed something that is not text";
    if (code !== "unknown")
      return code === "0" ? "" : `Ended with code ${code}`;
    // An agent that ended so has a line of its own about it.
    return tool === "shell" && more.includes("cancelled=false")
      ? "Ended early by a signal"
      : "";
  }
  const agent = /^The agent stopped with exit code (?:Some\((-?\d+)\)|None)$/;
  const ended = agent.exec(line);
  if (ended)
    return ended[1] ? `Ended with code ${ended[1]}` : "Ended early by a signal";
  const check = /^stdout contains:(.*) · failed$/.exec(line);
  if (check) return `The output does not contain ${quote(check[1])}`;
  if (/^Operator confirmed/.test(line)) return "Canopy closed while this ran";
  if (/^Operator declined/.test(line)) return "You declined its command";
  if (/^(Approval interrupted|Local Codex stopped)/.test(line))
    return "The local Codex stopped";
  if (line === "Workspace revision unavailable")
    return "Canopy could not read the folder after the run";
  if (/^(Worker |Workspace requires|(Command|Agent) not )/.test(line))
    return `Canopy had a fault: ${line}`;
  return line.replace(/ \(os error \d+\)/g, "");
}

const quote = (title: string) => `“${title}”`;

export function steps(
  cards: CardV1[],
  activity: ActivityV1[],
  seen: ReadonlySet<number>,
  now: number,
  /** The attempts that a person asked to stop. */
  stopping: ReadonlySet<number> = new Set(),
): Map<number, Step> {
  const latest = new Map(activity.map((item) => [item.id, item]));
  const phase = (id: number) => phaseOf(latest.get(id));
  const titles = new Map(cards.map((card) => [card.id, card.draft.title]));
  /** The chain of each task, by the name of its first task. */
  let chains: Map<number, string> | undefined;
  function chain(id: number) {
    chains ??= new Map(
      flows(cards).flatMap(({ places }) => {
        const first = quote(titles.get(places[0].id)!);
        const name = places.length > 1 ? `the chain ${first}` : first;
        return places.map((place): [number, string] => [place.id, name]);
      }),
    );
    return chains.get(id);
  }
  function aheadOf(item: ActivityV1) {
    const ahead = item.behind && latest.get(item.behind);
    // One that starts later than the chain before it says when.
    return ahead && Number(item.started) <= Math.max(now, Number(ahead.started))
      ? ahead.id
      : undefined;
  }
  // The number of tasks that run at once in src/queue.rs.
  const full =
    activity.filter((item) => ["running", "waiting"].includes(item.status))
      .length >= 4;
  function next(card: CardV1, item: ActivityV1) {
    const open = before(card.draft).filter(
      (id) => titles.has(id) && phase(id) !== "done",
    );
    // A task that nobody runs holds the chain, so it is named first.
    const held = open.find((id) => ["needs", "idle"].includes(phase(id)));
    if (held !== undefined)
      return (
        `Waits for ${quote(titles.get(held)!)}` +
        (open.length > 1 ? ` and ${open.length - 1} more` : "")
      );
    const ahead = aheadOf(item);
    if (ahead) return `After ${chain(ahead)}`;
    // Only the first task of a chain starts at the time.
    // A card has no room for two names.
    if (open.length > 1) return `After ${open.length} tasks`;
    if (open.length) return `After ${quote(titles.get(open[0])!)}`;
    if (Number(item.started) > now) return startLine(Number(item.started), now);
    return full ? "Waits until one of 4 ends" : "Waits for its turn";
  }
  return new Map(
    cards.map((card) => {
      const item = latest.get(card.id);
      const at = phase(card.id);
      const line =
        at === "next"
          ? next(card, item!)
          : at === "running"
            ? stopping.has(item!.attempt!)
              ? "Stopping…"
              : item!.summary || "Working"
            : at === "idle"
              ? item?.status === "cancelled"
                ? "Stopped"
                : item?.status === "stale"
                  ? item.summary
                  : item?.status === "open"
                    ? "Ready"
                    : phaseWord.idle
              : [
                  item!.status === "failed" &&
                    (item!.attempt ? "Failed" : "Could not start"),
                  plain(at === "needs" ? reason(item!.summary) : item!.summary),
                ]
                  .filter(Boolean)
                  .join(" · ") || phaseWord[at];
      const fresh = isNew(item, seen);
      const stopped = at === "idle" && item?.status === "cancelled";
      return [
        card.id,
        {
          card,
          phase: at,
          line,
          activity: item,
          ahead: at === "next" ? aheadOf(item!) : undefined,
          fresh,
          stopped,
          terminal: item?.terminal,
        },
      ];
    }),
  );
}

export type Place = { id: number; column: number; row: number };
export type Flow = {
  places: Place[];
  edges: [from: number, to: number][];
  columns: number;
  rows: number;
};

/** Each group of tasks that wait for each other. A task is one column after
 * the last task that it waits for, so tasks in one column can run together. */
export function flows(cards: CardV1[]): Flow[] {
  const here = new Map(cards.map((card) => [card.id, card]));
  const sources = new Map(
    cards.map((card) => [
      card.id,
      before(card.draft).filter((id) => here.has(id) && id !== card.id),
    ]),
  );
  const joined = new Map<number, Set<number>>(
    cards.map((card) => [card.id, new Set()]),
  );
  for (const [id, list] of sources)
    for (const source of list) {
      joined.get(id)!.add(source);
      joined.get(source)!.add(id);
    }
  const columns = new Map<number, number>();
  function column(id: number, path: Set<number>): number {
    const known = columns.get(id);
    if (known !== undefined) return known;
    // Saved tasks from an earlier version can wait for each other.
    if (path.has(id)) return 0;
    path.add(id);
    const found = Math.max(
      0,
      ...sources.get(id)!.map((source) => column(source, path) + 1),
    );
    path.delete(id);
    columns.set(id, found);
    return found;
  }
  /** The oldest task from here on. A new task that goes before another one is
   * younger, and takes its row. */
  const oldest = (id: number) => Math.min(id, ...followers(id, cards));
  const result: Flow[] = [];
  const taken = new Set<number>();
  for (const { id: first } of cards) {
    if (taken.has(first)) continue;
    taken.add(first);
    const ids = [first];
    for (const id of ids)
      for (const other of joined.get(id)!)
        if (!taken.has(other)) {
          taken.add(other);
          ids.push(other);
        }
    ids.sort((a, b) => column(a, new Set()) - column(b, new Set()) || a - b);
    const rows = new Map<number, number>();
    const heights: number[] = [];
    // Beside the tasks that it follows, so that lines cross less.
    const pull = (id: number) => {
      const list = sources.get(id)!;
      return list.length
        ? list.reduce((sum, s) => sum + (rows.get(s) ?? 0), 0) / list.length
        : id;
    };
    const width = column(ids[ids.length - 1], new Set()) + 1;
    for (let at = 0; at < width; at++) {
      const inColumn = ids.filter((id) => columns.get(id) === at);
      inColumn.sort(
        (a, b) => pull(a) - pull(b) || oldest(a) - oldest(b) || a - b,
      );
      inColumn.forEach((id, row) => rows.set(id, row));
      heights[at] = inColumn.length;
    }
    // Tab and a small window go through a column from its top.
    ids.sort(
      (a, b) =>
        columns.get(a)! - columns.get(b)! || rows.get(a)! - rows.get(b)!,
    );
    const height = Math.max(...heights);
    result.push({
      columns: width,
      rows: height,
      places: ids.map((id) => ({
        id,
        column: columns.get(id)!,
        // Centred, so a chain that spreads out and joins reads as one shape.
        row: rows.get(id)! + (height - heights[columns.get(id)!]) / 2,
      })),
      edges: ids.flatMap((id) =>
        sources.get(id)!.map((source): [number, number] => [source, id]),
      ),
    });
  }
  return result;
}

/** The parts of the page, from the top: what is open, and what is done. */
export type Part = "open" | "settled";
/** Where a task is: a lower number is further up in its part. */
export type Spot = { part: Part; at: number };

const ranks: Record<Phase, number> = {
  needs: 0,
  running: 1,
  next: 2,
  idle: 4,
  done: 5,
};
// A terminal that no task has goes on, so it is never done for good.
const over = (steps: Step[]) =>
  steps.every((s) => s.phase === "done" && s.card.id > 0);

/** Puts each flow in its part of the page. What needs a person comes first,
 * then what goes on by itself. A flow that has a spot keeps it, so that no
 * task moves under the pointer when its state changes. A new one goes last. */
export function arrange(
  found: Flow[],
  all: Map<number, Step>,
  spots: Map<number, Spot>,
): Record<Part, Flow[]> {
  const known = (flow: Flow) => flow.places.map((p) => all.get(p.id)!);
  const rank = (flow: Flow) =>
    Math.min(...known(flow).map((s) => (s.fresh ? 3 : ranks[s.phase])));
  const ended = (flow: Flow) =>
    Math.max(...known(flow).map((s) => Number(s.activity?.finished)));
  // Flows that a new task joins together meet at the upper one.
  const spotOf = (flow: Flow) =>
    flow.places
      .flatMap(({ id }) => spots.get(id) ?? [])
      .sort((a, b) => a.at - b.at)[0];
  const place = (flow: Flow, spot: Spot) => {
    for (const { id } of flow.places) spots.set(id, spot);
  };
  let last = Math.max(0, ...[...spots.values()].map((spot) => spot.at));
  const added = found.filter((flow) => !spotOf(flow));
  for (const flow of found) if (spotOf(flow)) place(flow, spotOf(flow));
  for (const flow of added
    .filter((flow) => !over(known(flow)))
    .sort((a, b) => rank(a) - rank(b)))
    place(flow, { part: "open", at: ++last });
  for (const flow of added
    .filter((flow) => over(known(flow)))
    .sort((a, b) => ended(b) - ended(a)))
    place(flow, { part: "settled", at: ++last });
  const part = (name: Part) =>
    found
      .filter((flow) => spotOf(flow).part === name)
      .sort((a, b) => spotOf(a).at - spotOf(b).at);
  return {
    open: part("open"),
    settled: part("settled"),
  };
}
/** A run of it can be asked for. A person has to check a task that Canopy lost,
 * and starts the work in a terminal of their own. */
const canRun = (step?: Step) =>
  !!step &&
  !isTerminal(step.card.draft) &&
  ["idle", "needs"].includes(step.phase) &&
  !["review", "waiting"].includes(step.activity?.status ?? "");

/** The task and all that must be done before it, without what is done or
 * already on its way. */
export function toRun(id: number, all: Map<number, Step>): number[] {
  const found = new Set<number>([id]);
  for (const next of found)
    for (const source of before(all.get(next)!.card.draft))
      if (canRun(all.get(source))) found.add(source);
  return [...found].reverse();
}

/** A new task can go before this one. One that is done must then run again. */
export const takesBefore = (step?: Step) =>
  unstarted(step) || step?.phase === "done";

/** It has not run yet, or waits to run again. */
export const unstarted = (step?: Step) =>
  step?.phase === "idle" || step?.phase === "next";

/** The names of tasks in a sentence. Three or more are too long for that. */
export const named = (titles: string[]) =>
  titles.length > 2
    ? `${titles.length} tasks`
    : titles.map((title) => `“${title}”`).join(" and ");
/** The task that this one can change places with: the only one right before it,
 * or right after it. Nothing that this changes may have started, and both are in
 * the queue for the same time or not in it. */
export function neighbour(
  id: number,
  way: "earlier" | "later",
  all: Map<number, Step>,
): Step | undefined {
  const cards = [...all.values()].map((step) => step.card);
  /** The tasks right before one, without those that are further back too. */
  function near({ draft }: CardV1) {
    const list = before(draft).filter((id) => all.has(id));
    if (list.length < 2) return list;
    return list.filter((one) => {
      const later = followers(one, cards);
      return !list.some((other) => later.has(other));
    });
  }
  const step = all.get(id)!;
  const found =
    way === "earlier"
      ? near(step.card)
      : cards.filter((card) => near(card).includes(id)).map((card) => card.id);
  const other = found.length === 1 ? all.get(found[0])! : undefined;
  const time = (step?: Step) =>
    step?.phase === "next" ? step.activity?.started : undefined;
  if (!other || time(step) !== time(other)) return;
  const pair = [id, other.card.id];
  const waits = ({ card }: Step) =>
    before(card.draft).some((source) => pair.includes(source));
  return [step, other, ...[...all.values()].filter(waits)].every(
    ({ phase, card: { draft } }) =>
      (phase === "idle" || phase === "next") &&
      !isTerminal(draft) &&
      // A task of an earlier version can use the result of one by its name.
      !draft.inputs.length &&
      before(draft).length === draft.dependencies.length,
  )
    ? other
    : undefined;
}

/** All tasks that wait for this one, near or far. */
export function followers(id: number, cards: CardV1[]): Set<number> {
  const found = new Set<number>([id]);
  for (const next of found)
    for (const card of cards)
      if (before(card.draft).includes(next)) found.add(card.id);
  found.delete(id);
  return found;
}

/** The tasks that wait only for this one. They can start when it is removed. */
export function freed(id: number, all: Map<number, Step>): Step[] {
  const gone = all.get(id)!;
  // A task that is done holds nothing back.
  if (gone.phase === "done") return [];
  const open = (step: Step) =>
    before(step.card.draft).filter(
      (source) => all.has(source) && all.get(source)!.phase !== "done",
    );
  // The tasks after it then wait for those that it waits for.
  if (open(gone).length) return [];
  return [...all.values()].filter(
    (step) => step.phase === "next" && open(step).join() === `${id}`,
  );
}

/** Nothing is wrong with it, but tasks in the queue wait for it and nothing
 * runs it by itself. */
export const holds = ({ activity }: Step) =>
  ["changed", "stopped", "unstarted"].includes(activity?.status ?? "");

/** Run at the top of the page starts this one. A task that failed needs a look
 * first, but one that only holds up its chain does not. */
export const startable = (step: Step) =>
  !isTerminal(step.card.draft) && (step.phase === "idle" || holds(step));

const after = (id: number, all: Map<number, Step>) =>
  [
    ...followers(
      id,
      [...all.values()].map((step) => step.card),
    ),
  ].map((after) => all.get(after)!);

/** How many tasks after this one are done. */
export const doneAfter = (id: number, all: Map<number, Step>) =>
  after(id, all).filter((step) => step.phase === "done").length;

/** This task and all after it, without what is already on its way. */
export const fromHere = (id: number, all: Map<number, Step>) => [
  id,
  ...after(id, all)
    .filter(
      (step) =>
        canRun(step) || (step.phase === "done" && !isTerminal(step.card.draft)),
    )
    .map((step) => step.card.id),
];

/** What the page says about the tasks that waited when Canopy closed. */
export function missedWords(
  missed: Step[],
  all: Map<number, Step>,
  /** The project of the page. */
  project: string,
  now: number,
) {
  const one = missed.length === 1;
  const [they, wait] = one ? ["It", "waits"] : ["They", "wait"];
  const homes = new Set(missed.map((step) => step.card.draft.project));
  const [home] = homes;
  const where =
    homes.size > 1
      ? ` in ${homes.size} projects`
      : home !== project
        ? ` in ${home || "No project"}`
        : "";
  const name = one
    ? quote(missed[0].card.draft.title)
    : `${missed.length} tasks`;
  const at = (step: Step) => Number(step.activity!.started);
  const due = missed.filter((step) => at(step) <= now);
  const ahead = [...new Set(missed.map(at).filter((time) => time > now))];
  const sources = (step: Step) =>
    before(step.card.draft).flatMap((id) => all.get(id) ?? []);
  // Nothing runs these by themselves either.
  const first = new Set(
    missed
      .flatMap(sources)
      .filter(
        (s) => ["needs", "idle"].includes(s.phase) && !missed.includes(s),
      ),
  );
  const [other] = first;
  const free = missed.some((step) =>
    sources(step).every((s) => s.phase === "done"),
  );
  // The others can start before those are done.
  const those = free ? "Some wait" : `${they} ${wait}`;
  const so = (what: string) =>
    free ? `so check ${what} too` : `so start with ${what}`;
  const time = !ahead.length
    ? !first.size &&
      due.some(at) &&
      `${one ? "Its" : "Their"} start time has passed.`
    : due.length
      ? `${due.length} can start now, and the others keep their start time.`
      : ahead.length > 1
        ? "They keep their start times."
        : `${they} can still start ${startTime(ahead[0], now)}.`;
  const check =
    first.size > 0 &&
    (first.size > 1
      ? `${those} for ${first.size} other tasks, ${so("those")}.`
      : `${those} for ${quote(other.card.draft.title)}, ${so("that one")}.`);
  return {
    what: `${name}${where} did not run, because Canopy closed.`,
    then: [time, check].filter(Boolean).join(" "),
    /** Some start as soon as the person puts them back, and none starts later. */
    starts: !ahead.length && free,
    /** Another start time makes a difference. */
    due: due.length > 0,
  };
}
