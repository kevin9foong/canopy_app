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
  /** Done, and nobody has opened the result. */
  fresh: boolean;
  /** A person stopped it, so it started once. */
  stopped: boolean;
};

const phases: Record<string, Phase> = {
  waiting: "needs",
  failed: "needs",
  interrupted: "needs",
  review: "needs",
  running: "running",
  queued: "next",
  done: "done",
};

/** The tasks that must be done before this one. */
export function before(draft: DraftV1): number[] {
  const ids = [...draft.dependencies, ...draft.inputs.map((i) => i.source)];
  if (draft.workspace !== null) ids.push(draft.workspace);
  if (draft.mode === "continue") ids.push(Number(draft.session));
  return [...new Set(ids)];
}

export const stateWord = ({ phase, fresh, stopped }: Step) =>
  fresh ? "Done, new" : stopped ? "Stopped" : phaseWord[phase];

export function clock(ms: number) {
  return new Date(ms).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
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
    .replace(/```\S*|\*\*|`/g, "")
    .replace(/(^|\s)#{1,6}(?=\s)|^\s*[-*>](?=\s)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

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
  const phase = (id: number) => phases[latest.get(id)?.status ?? ""] ?? "idle";
  const titles = new Map(cards.map((card) => [card.id, card.draft.title]));
  function next(card: CardV1, item: ActivityV1) {
    const open = before(card.draft).filter(
      (id) => titles.has(id) && phase(id) !== "done",
    );
    // A task that nobody runs holds the chain, so it is named first.
    const held = open.find((id) => ["needs", "idle"].includes(phase(id)));
    if (held !== undefined) return `Waits for ${quote(titles.get(held)!)}`;
    if (Number(item.started) > now)
      return `Starts at ${clock(Number(item.started))}`;
    if (open.length) return `After ${quote(titles.get(open[0])!)}`;
    return "Waits for its turn";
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
                  ? "Changed since it ran"
                  : phaseWord.idle
              : [item!.status === "failed" && "Failed", plain(item!.summary)]
                  .filter(Boolean)
                  .join(" · ") || phaseWord[at];
      const fresh = at === "done" && !!item?.attempt && !seen.has(item.attempt);
      const stopped = at === "idle" && item?.status === "cancelled";
      return [
        card.id,
        { card, phase: at, line, activity: item, fresh, stopped },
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
      inColumn.sort((a, b) => pull(a) - pull(b) || a - b);
      inColumn.forEach((id, row) => rows.set(id, row));
      heights[at] = inColumn.length;
    }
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

/** The parts of the page, from the top: chains, single tasks, and what is done. */
export type Part = "open" | "singles" | "settled";
/** Where a task is: a lower number is further up in its part. */
export type Spot = { part: Part; at: number };

const ranks: Record<Phase, number> = {
  needs: 0,
  running: 1,
  next: 2,
  idle: 4,
  done: 5,
};
const over = (steps: Step[]) => steps.every((s) => s.phase === "done");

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
    place(flow, {
      part: flow.places.length > 1 ? "open" : "singles",
      at: ++last,
    });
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
    singles: part("singles"),
    settled: part("settled"),
  };
}

/** The task and all that must be done before it, without what is done or
 * already on its way. A person has to check a task that Canopy lost. */
export function toRun(id: number, all: Map<number, Step>): number[] {
  const found = new Set<number>([id]);
  for (const next of found)
    for (const source of before(all.get(next)!.card.draft)) {
      const step = all.get(source);
      if (
        step &&
        ["idle", "needs"].includes(step.phase) &&
        !["review", "waiting"].includes(step.activity?.status ?? "")
      )
        found.add(source);
    }
  return [...found].reverse();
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
