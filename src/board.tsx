import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { ReadTurn } from "./terminal-details";
import { flushSync } from "react-dom";
import type { BoardActionV1, CardV1, DraftV1 } from "./board-api";
import type { SessionManager } from "./client";
import type { BackupV1 } from "./control-api";
import {
  arrange,
  cardNames,
  doneAfter,
  flows,
  inProgress,
  isLive,
  isTerminal,
  before,
  followers,
  freed,
  isNew,
  limitEnds,
  phaseOf,
  fromHere,
  neighbour,
  named,
  onlyWaits,
  phaseWord,
  startable,
  steps,
  terminalSteps,
  toRun,
  takesBefore,
  unstarted,
  type Flow,
  type OpenTerminal,
  type Phase,
  type Spot,
  type Step,
  clock,
  missedWords,
  startTime,
} from "./flow";
import { FlowChart, PhaseIcon, canFollow, cardBeside } from "./flow-chart";
import type { ActivityV1 } from "./progress-api";
import type { ProjectV1 } from "./projects";
import { folderLabel } from "./project-ui";
import { restart } from "./restart";
import { TaskEditor, isSaved, nameOf, type Then } from "./task-editor";
import { taskFailed, whyTask } from "./task-failures";
import { SideEdge, taskSide, useCovered, useSide } from "./side-edge";
import { SureButton } from "./sure-button";
import { TaskPanel, startsOver } from "./task-panel";
import { currentPlatform, matchCommand, pressed } from "./commands";
import { defaults } from "./keymap";
import "./board.css";

type BoardProps = Pick<
  SessionManager,
  | "managed"
  | "control"
  | "progress"
  | "queue"
  | "taskImages"
  | "chooseFolders"
  | "checkFolder"
  | "suggest"
  | "listModels"
  | "listFolders"
> & {
  request: (action: BoardActionV1) => Promise<CardV1[]>;
  visibleBoard: boolean;
  projects: ProjectV1[];
  /** The project of the terminal in use. */
  current: string;
  /** The folder of that project that the terminal is in. */
  folder?: string;
  initialText?: string;
  /** Open the page at this task. A new object asks again. */
  at?: { project: string; task: number };
  terminals: OpenTerminal[];
  watchTerminal: (id?: number) => void;
  readTurn: (id: number) => ReadTurn;
  showTerminal: (id: number) => void;
  /** Read the terminals again now. */
  lookAtTerminals: () => Promise<void>;
  openLink: (url: string) => void;
  close: () => void;
};

type Edit = {
  token: string;
  card?: CardV1;
  restored?: DraftV1;
  initialText?: string;
  after?: number;
  next?: number;
};

const turnsKey = "canopy.tasks.turns";
const turnsHint =
  "Each chain waits for the one before it, so that agents of two chains do not change the same files at once.";
const seenKey = "canopy.tasks.seen";
function saveSeen(attempts: Set<number>) {
  localStorage.setItem(seenKey, JSON.stringify([...attempts].slice(-2000)));
}
/** The results that a person has opened. None is new at the first use. */
export function loadSeen(activity: ActivityV1[]): Set<number> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(seenKey) ?? "");
    if (Array.isArray(saved)) return new Set(saved.map(Number));
  } catch {
    // Nothing saved yet.
  }
  const first = new Set(activity.flatMap((item) => item.attempt ?? []));
  saveSeen(first);
  return first;
}

/** The key to the next task that needs a person, and how people read it. It is
 * the one that goes to a terminal that needs them. The platform is not set yet
 * when this file loads. */
const nextKey = () =>
  currentPlatform() === "mac"
    ? { chord: "Cmd+Shift+U", aria: "Meta+Shift+U", label: "⇧⌘U" }
    : {
        chord: "Ctrl+Shift+U",
        aria: "Control+Shift+U",
        label: "Ctrl+Shift+U",
      };
/** A new result. Work in a terminal leaves none to open here. */
const isResult = (step: Step) => step.fresh && step.card.id > 0;

function Summary({
  all,
  selected,
  show,
}: {
  all: Step[];
  selected?: number;
  show: (id: number) => void;
}) {
  const at = (phase: Phase) => all.filter((s) => s.phase === phase);
  const needs = at("needs");
  const fresh = all.filter(isResult);
  // What waits for a person is a button that goes to the one after the task
  // that is open, or to the first.
  const jump = (steps: Step[], words: string, title: string, keys?: string) =>
    steps.length > 0 && (
      <button
        data-phase={steps[0].phase}
        aria-keyshortcuts={keys}
        title={title}
        onClick={() => {
          const open = steps.findIndex((s) => s.card.id === selected);
          show(steps[(open + 1) % steps.length].card.id);
        }}
      >
        <PhaseIcon phase={steps[0].phase} fresh={steps[0].fresh} />
        {steps.length} {words}
      </button>
    );
  const count = (phase: Phase) =>
    at(phase).length > 0 && (
      <span>
        <PhaseIcon phase={phase} />
        {at(phase).length} {phaseWord[phase].toLowerCase()}
      </span>
    );
  return (
    <div className="board-summary" role="status">
      {jump(
        needs,
        needs.length === 1 ? "needs you" : "need you",
        `Show the next task that needs you (${nextKey().label})`,
        nextKey().aria,
      )}
      {jump(
        fresh,
        fresh.length === 1 ? "new result" : "new results",
        needs.length
          ? "Show the next new result"
          : `Show the next new result (${nextKey().label})`,
        needs.length ? undefined : nextKey().aria,
      )}
      {count("running")}
      {count("next")}
    </div>
  );
}

/** The first task that needs a person, or else the first new result. */
const firstWaiting = (steps: Step[]) =>
  steps.find((s) => s.phase === "needs") ?? steps.find(isResult);

/** This task, now after the new one and not after what that one follows. */
function moveAfter({ draft }: CardV1, { id, draft: added }: CardV1): DraftV1 {
  const kept = draft.dependencies.filter(
    (source) => !added.dependencies.includes(source),
  );
  const gone = draft.dependencies.filter((source) => !kept.includes(source));
  const ignores = [...(draft.ignores ?? [])];
  if (onlyWaits(draft, gone)) ignores.push(id);
  return { ...draft, dependencies: [...kept, id], ignores };
}

/** How long a button of a task waits after the state of the task changed. */
const SETTLE = 600;

/** A button of the task in the panel. When the state changes, another button
 * takes its place, such as Run after Stop. A press that comes just then was for
 * the old one, so this one `waits` a moment before it takes a press. It keeps
 * the keyboard meanwhile, which a disabled button does not. */
function ActionButton({
  waits,
  act,
  ...button
}: {
  waits: boolean;
  act: () => void;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      aria-disabled={waits || undefined}
      onClick={() => {
        if (!waits) act();
      }}
      {...button}
    />
  );
}

/** The turn of a chain, as a list of the turns that it can have. */
function ChainTurn({
  name,
  turn,
  of,
  free,
  change,
}: {
  name: string;
  turn: number;
  of: number;
  /** The turns that it can have, with its own. */
  free: number[];
  change: (turn: number) => void;
}) {
  const place = `Runs as number ${turn} of ${of}`;
  if (free.length < 2)
    return (
      <div className="chain-turn">
        <span title={place}>{turn}</span>
      </div>
    );
  return (
    <div className="chain-turn">
      <select
        aria-label={`Turn of “${name}”`}
        title={place + ". Choose another turn."}
        value={turn}
        onChange={(event) => change(Number(event.target.value))}
      >
        {free.map((turn) => (
          <option key={turn}>{turn}</option>
        ))}
      </select>
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="m5 6 3-3 3 3M5 10l3 3 3-3" />
      </svg>
    </div>
  );
}
/** How long a task runs before its work is worth a question. Until then, a
 * person stops it because it started wrong. */
const WORTH = 2 * 60_000;

/** The words for the branch at the corner of a card. */
function AddBeside({
  id,
  all,
  add,
}: {
  id: number;
  all: Map<number, Step>;
  add: (after: number) => void;
}) {
  const next = [...all.values()]
    .filter((s) => s.phase !== "done" && before(s.card.draft).includes(id))
    .map((s) => s.card.draft.title);
  return (
    next.length > 0 && (
      <button
        title={`Add a task beside ${named(next)}`}
        onClick={() => add(id)}
      >
        Add a task beside the next {next.length > 1 ? "ones" : "one"}
      </button>
    )
  );
}

/** The next time that the clock shows this, in milliseconds. */
export function nextTime(time: string, now: number) {
  const [hours, minutes] = time.split(":").map(Number);
  const at = new Date(now);
  at.setHours(hours, minutes, 0, 0);
  if (at.getTime() <= now) at.setDate(at.getDate() + 1);
  return at.getTime();
}

/** When the usage limit that ended this task is over, while that is still to
 * come. The agent says so just before it ends. */
function limitOf({ activity }: Step, now: number) {
  const time = limitEnds(activity!.summary);
  const at = time ? nextTime(time, Number(activity!.finished) - 60_000) : 0;
  return at > now ? at : undefined;
}

/** Beside Run again, in the place of the clock. Before this time the run would
 * only fail again. */
function AtLimit({
  at,
  first,
  waits = false,
  start,
}: {
  at: number;
  /** It is the next step for the open task. */
  first?: boolean;
  waits?: boolean;
  start: (at: number) => void;
}) {
  return (
    <ActionButton
      waits={waits}
      className={first ? "run-at primary" : "run-at"}
      aria-label={`Run again at ${clock(at)}`}
      title="Run again when the usage limit ends. Canopy must stay open."
      act={() => start(at)}
    >
      <PhaseIcon phase="next" />
      At {clock(at)}
    </ActionButton>
  );
}

/** This time as the field for a time has it. */
const fieldTime = (ms: number) => {
  const at = new Date(ms);
  return [at.getHours(), at.getMinutes()]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
};

/** Starts tasks later. Those that already have a time, `set`, get another one,
 * run now, or do not run. */
function RunLater({
  start,
  set,
  label,
  callOff,
  usual = "22:00",
}: {
  start: (at?: number) => void;
  set?: number;
  /** What the button says when there is a time. */
  label?: string;
  callOff?: () => void;
  /** The time that the field has at first. */
  usual?: string;
}) {
  const [open, setOpen] = useState(false);
  const [typed, setTime] = useState<string>();
  const time = typed ?? (set ? fieldTime(set) : usual);
  const at = time ? nextTime(time, Date.now()) : 0;
  const today = new Date(at).getDate() === new Date().getDate();
  const button = useRef<HTMLButtonElement>(null);
  // The field that goes away has the keyboard.
  function shut() {
    setOpen(false);
    button.current!.focus();
  }
  return (
    <div
      className="run-later"
      // The box covers what Tab goes to next. Another window takes the
      // keyboard without a target, and the box stays.
      onBlur={({ currentTarget, relatedTarget }) => {
        if (relatedTarget && !currentTarget.contains(relatedTarget))
          setOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.preventDefault();
        event.stopPropagation();
        shut();
      }}
    >
      <button
        ref={button}
        className={set ? undefined : "icon"}
        aria-label={set ? undefined : "Run later"}
        title={
          !set
            ? "Run later"
            : callOff
              ? "Change the time, run now, or do not run"
              : "Change the time, or run now"
        }
        aria-expanded={open}
        onClick={() => {
          if (open) return shut();
          // The box shows the time that is set, not one that was only typed.
          if (set) setTime(undefined);
          setOpen(true);
        }}
      >
        {set ? label : <PhaseIcon phase="next" />}
      </button>
      {open && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            shut();
            setTime(undefined);
            start(at);
          }}
        >
          <label>
            Start at
            <input
              type="time"
              autoFocus
              required
              value={time}
              onChange={(event) => setTime(event.target.value)}
            />
          </label>
          <span>{at > 0 && (today ? "Today" : "Tomorrow")}</span>
          <button type="submit">{set ? "Change" : "Schedule"}</button>
          <small>Canopy must stay open. It keeps the computer awake.</small>
          {set && (
            <div className="run-instead">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  start();
                }}
              >
                Run now
              </button>
              {callOff && (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    callOff();
                  }}
                >
                  Don’t run
                </button>
              )}
            </div>
          )}
        </form>
      )}
    </div>
  );
}

/** The tasks of every project that waited when Canopy closed. Nothing runs them
 * by itself, so this says what happens before the person puts them back. */
function Missed({
  words,
  count,
  first,
  putBack,
  drop,
}: {
  words: ReturnType<typeof missedWords>;
  count: number;
  /** It is the next step. Otherwise the open task or form has that. */
  first: boolean;
  putBack: (at?: number) => void;
  drop: () => void;
}) {
  return (
    <div className="board-missed" role="status">
      <p>
        <strong>{words.what}</strong> {words.then}
      </p>
      <div className={words.due ? "run-group" : undefined}>
        <button
          className={first ? "primary" : undefined}
          onClick={() => putBack()}
        >
          {words.starts ? "Run now" : "Put back in the queue"}
        </button>
        {words.due && <RunLater start={putBack} />}
      </div>
      {/* The start times of them all go with it. */}
      <SureButton
        label={count > 1 ? "Don’t run them" : "Don’t run"}
        sureLabel={`Don’t run ${count} tasks`}
        loses={() => count > 1}
        act={drop}
      />
    </div>
  );
}

/** It cannot be undone, so it takes two presses. With `undo` it can, and takes
 * one. */
function RemoveButton({
  count = 1,
  note,
  undo,
  remove,
}: {
  count?: number;
  note?: string;
  undo?: boolean;
  remove: () => void;
}) {
  const what = count > 1 ? "Remove all" : "Remove";
  return (
    <SureButton
      label={what}
      sureLabel={`${what}${count > 1 ? ` ${count}` : ""} for good`}
      note={note}
      loses={() => !undo}
      act={remove}
    />
  );
}

/** Tasks in a sentence. Three or more names are too long for that. */
const titlesOf = (steps: Step[]) =>
  steps.length > 2
    ? `${steps.length} tasks`
    : steps.map((s) => `“${s.card.draft.title}”`).join(" and ");

/** What the second press of Remove does, also to the tasks after this one. */
function removal(id: number, all: Map<number, Step>) {
  const gone = all.get(id)!;
  const start = freed(id, all);
  // The tasks after it then wait for those that it waits for.
  const open = before(gone.card.draft)
    .flatMap((source) => all.get(source) ?? [])
    .filter((s) => s.phase !== "done");
  const later = [...all.values()].filter(
    (s) => gone.phase !== "done" && before(s.card.draft).includes(id),
  );
  return (
    "Press again to remove this task" +
    (gone.activity?.attempt ? " and its results" : "") +
    " for good." +
    (gone.terminal !== undefined && !isTerminal(gone.card.draft)
      ? " Its terminal closes too, unless something runs in it."
      : "") +
    (start.length ? ` ${titlesOf(start)} can then start without it.` : "") +
    (open.length && later.length
      ? ` ${titlesOf(later)} then ${later.length > 1 ? "wait" : "waits"} for ${titlesOf(open)} instead.`
      : "")
  );
}

/** The key that brings back what a person removed. The platform is not set yet
 * when this file loads. */
const undoKey = () =>
  currentPlatform() === "mac"
    ? { chord: "Cmd+Z", aria: "Meta+Z", label: "⌘Z" }
    : { chord: "Ctrl+Z", aria: "Control+Z", label: "Ctrl+Z" };

/** Nobody ran it, so a person who removes it loses only what they wrote. A task
 * of an earlier version can use another one in ways that it cannot get back. */
const untouched = ({ card, phase, activity }: Step) =>
  phase === "idle" &&
  !activity?.attempt &&
  before(card.draft).length === card.draft.dependencies.length;

/** What a person removed with one press. */
type Removed = {
  at: number;
  project: string;
  /** In the order of the chain. */
  cards: CardV1[];
  /** The tasks that waited for one of them: what they waited for before, what
   * they waited for after that, and whose result they did not use. */
  later: { id: number; was: number[]; is: number[]; ignored: number[] }[];
};

/** A task that changed places with the one before or after it. */
type Moved = {
  at: number;
  id: number;
  way: "earlier" | "later";
  other: number;
  project: string;
};

export function Board({
  managed,
  control,
  progress,
  queue,
  taskImages,
  chooseFolders,
  checkFolder,
  suggest,
  listModels,
  listFolders,
  visibleBoard,
  request,
  projects,
  current,
  folder,
  initialText,
  at,
  terminals,
  watchTerminal,
  readTurn,
  showTerminal,
  lookAtTerminals,
  openLink,
  close,
}: BoardProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [cards, setCards] = useState<CardV1[]>();
  const [activity, setActivity] = useState<ActivityV1[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [lost, setLost] = useState(false);
  const [error, setError] = useState("");
  const [warning, setWarning] = useState("");
  const [stays, setStays] = useState("");
  /** A folder that cannot be used any more, and the one that took its place. */
  const [replaced, setReplaced] = useState<{ old: string; by: string }>();
  const [attempt, setAttempt] = useState(0);
  const [backups, setBackups] = useState<BackupV1[]>([]);
  const [localCodex, setLocalCodex] = useState(false);
  const [chosen, setChosen] = useState<string>();
  const [selected, setSelected] = useState<number>();
  const [showSettled, setShowSettled] = useState(true);
  const [edit, setEdit] = useState<Edit>();
  const side = useSide(taskSide);
  const covered = useCovered();
  const dirty = useRef(false);
  const [seen, setSeen] = useState<Set<number>>();
  /** The chains run one after the other. */
  const [turns, setTurns] = useState(
    () => localStorage.getItem(turnsKey) === "true",
  );
  /** The last one is the first to come back. They stay until a run starts. */
  const [removed, setRemoved] = useState<Removed[]>([]);
  const undone = useRef(Promise.resolve());
  /** The new ID of each task that came back. */
  const renamed = useRef(new Map<number, number>());
  function idNow(id: number): number {
    const next = renamed.current.get(id);
    return next === undefined ? id : idNow(next);
  }
  /** The last one is the first to go back. They stay until a run starts. */
  const [moved, setMoved] = useState<Moved[]>([]);
  const moving = useRef(false);
  const position = useRef(0);
  // The page opens at what waits for a person, once it has read that.
  const [arrival, setArrival] = useState<"reading" | "ready" | "done">(
    "reading",
  );
  const looked = useRef<Promise<void>>(undefined);
  /** Counts how often a person came to the page and saw the tasks anew. */
  const [visit, setVisit] = useState(0);
  const [asked, setAsked] = useState<ReadonlySet<number>>(new Set());
  /** The tasks that stop now, to run again with a change. */
  const [restarting, setRestarting] = useState<ReadonlySet<number>>(new Set());
  const restarts = useRef(new Map<number, symbol>());
  /** The attempts that a person stopped, until they end. */
  const stopping = useMemo(() => {
    const again = activity.filter((item) => restarting.has(item.id));
    return new Set([...asked, ...again.flatMap((item) => item.attempt ?? [])]);
  }, [asked, restarting, activity]);

  // The names of the projects, and of the tasks whose project has gone.
  const names = useMemo(() => {
    const known = projects.map((p) => p.name);
    const own = [
      ...(cards ?? []).map((c) => c.draft.project),
      ...terminals.map((t) => t.project),
    ];
    return [...new Set([...known, ...own])].filter(
      (name) => name || own.includes("") || !known.length,
    );
  }, [projects, cards, terminals]);
  const project =
    chosen ?? (names.includes(current) ? current : (names[0] ?? ""));
  const folders = projects.find((p) => p.name === project)?.folders ?? [];
  // Standalone terminals have no saved task to delete. Hide only their
  // cards for this window, so running programs and split panes stay intact.
  const [hidden, setHidden] = useState<number[]>([]);
  const hiddenHere = terminals.filter(
    (t) => t.project === project && hidden.includes(t.id),
  );
  const all = useMemo(() => {
    const all = steps(cards ?? [], activity, seen ?? new Set(), now, stopping);
    for (const step of terminalSteps(terminals, activity))
      if (!hidden.includes(-step.card.id)) all.set(step.card.id, step);
    return all;
  }, [cards, activity, now, seen, stopping, terminals, hidden]);
  const nodes = useMemo(() => [...all.values()].map((s) => s.card), [all]);
  const mine = useMemo(
    () => nodes.filter((c) => c.draft.project === project),
    [nodes, project],
  );
  const cardName = useMemo(
    () => cardNames(mine.map((card) => card.draft.title)),
    [mine],
  );
  // Tasks that all use one folder do not need to say so.
  const places = useMemo(() => {
    const tasks = nodes.filter((c) => c.id > 0 && c.draft.project === project);
    const path = (card: CardV1) => card.draft.cwd.replace(/(.)[\\/]+$/, "$1");
    const paths = [...new Set(tasks.map(path))].filter(Boolean);
    const labels = paths.map((_, index) => {
      const { name, parent } = folderLabel(paths, index);
      return parent ? name + " · " + parent : name;
    });
    return new Map(
      paths.length > 1
        ? tasks.map((card) => [card.id, labels[paths.indexOf(path(card))]])
        : [],
    );
  }, [nodes, project]);
  // Each visit to a project puts what needs the person at the top.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const spots = useMemo(() => new Map<number, Spot>(), [visit, project]);
  const { open, settled } = useMemo(
    () => arrange(flows(mine), all, spots),
    [mine, all, spots],
  );
  // One of these can run again in its place. It is then not done.
  const settledIds = settled
    .map((flow) => flow.places.map((p) => p.id))
    .filter((ids) => ids.every((id) => all.get(id)!.phase === "done"))
    .flat();
  const settledNew = settledIds.filter((id) => all.get(id)!.fresh).length;
  const hasTasks = mine.some(({ id }) => id > 0);
  // In the order of the page, so the first that needs a person is the top one.
  // What is done has the last one at the top, and is read from the first on.
  const list = [...open, ...[...settled].reverse()]
    .flatMap((flow) => flow.places)
    .map((place) => all.get(place.id)!);
  // The footer counts every project, so the page names the other ones.
  const elsewhere = firstWaiting(
    [...all.values()].filter((s) => s.card.draft.project !== project),
  );
  // Canopy starts and stops these. The person does it in a terminal.
  const own = list.filter((s) => !isTerminal(s.card.draft));
  const idle = own.filter(startable);
  // The tasks to run, chain by chain in the order of the page.
  const idsOf = (flow: Flow) =>
    flow.places
      .map((place) => place.id)
      .filter((id) => !isTerminal(all.get(id)!.card.draft));
  const chains = [...open, ...settled]
    .map((flow) => idsOf(flow).filter((id) => startable(all.get(id)!)))
    .filter((ids) => ids.length > 0);
  const needs = list.some((s) => s.phase === "needs");
  const running = own.filter(inProgress).length;
  // One reason can end many tasks. What was not allowed needs another setting
  // first, and a person has to check a task that Canopy lost.
  const failed = own.filter((s) => s.activity?.status === "failed");
  const again = new Set(failed.flatMap((s) => toRun(s.card.id, all)));
  // At the last of their usage limits, every one of them can run.
  const limit = Math.max(0, ...failed.map((s) => limitOf(s, now) ?? 0));
  // Those that run or wait take a turn too.
  const going = [...open, ...settled].filter((flow) =>
    idsOf(flow).some((id) =>
      ["idle", "running", "next"].includes(all.get(id)!.phase),
    ),
  );
  /** When a chain starts, if it waits for a time. */
  const timeOf = (flow: Flow) => {
    const times = idsOf(flow).flatMap((id) => {
      const { phase, activity } = all.get(id)!;
      const at = Number(activity?.started);
      return phase === "next" && at > now ? at : [];
    });
    return times.length ? Math.min(...times) : undefined;
  };
  const some = (flow: Flow, test: (step: Step) => unknown) =>
    idsOf(flow).some((id) => test(all.get(id)!));
  const planned = open.filter(timeOf);
  const waiting = [...open, ...settled].filter((flow) =>
    some(flow, (s) => s.phase === "next"),
  );
  const placeOf = (flow: Flow) =>
    Math.min(
      ...idsOf(flow).map((id) => all.get(id)!.activity?.turn ?? Infinity),
    );
  // The chains of a run take turns or not, whatever the person chose last.
  const inTurn =
    waiting.length > 0 &&
    going.filter((flow) => some(flow, (s) => s.phase !== "idle")).length > 1
      ? waiting.some((flow) => placeOf(flow) < Infinity)
      : turns;
  const choice = chains.length + waiting.length > 0 && going.length > 1;
  const firstTime = Math.min(...planned.map((flow) => timeOf(flow)!));
  /** When a chain goes: in the run, at the next start time, or with Run. Not
   * for one that needs the person, and not for a later time, or else two chains
   * would have the same number. */
  function stageOf(flow: Flow) {
    const time = timeOf(flow);
    if (time) return time === firstTime ? 2 : 0;
    const goes = ({ card, phase, activity }: Step) =>
      phase === "running" ||
      (phase === "next" &&
        activity!.turn !== undefined &&
        before(card.draft).every(
          (id) => (all.get(id)?.phase ?? "done") === "done",
        ));
    if (some(flow, goes)) return 1;
    return !planned.length && some(flow, startable) ? 3 : 0;
  }
  const behind = (flow: Flow) => some(flow, (s) => s.activity?.behind);
  // A task that a person started by itself has no place in line, and the line
  // waits for it.
  const front = Math.min(...open.filter(behind).map(placeOf)) - 0.5;
  /** The chains in the order in which they go. */
  const line = [...open, ...settled].filter(stageOf).sort((a, b) => {
    const place = (flow: Flow) => {
      const place = placeOf(flow);
      return stageOf(flow) === 1 && place === Infinity ? front : place;
    };
    return stageOf(a) - stageOf(b) || place(a) - place(b) || 0;
  });
  /** The folders of each chain. One that is there twice has two chains. */
  const used = going.flatMap((flow) => [
    ...new Set(idsOf(flow).map((id) => all.get(id)!.card.draft.cwd)),
  ]);
  const shared = new Set(used).size < used.length;
  const risky = choice && !inTurn && shared;
  // The chains that nothing but their turn puts in a place of the page.
  const movable = open.filter((flow) =>
    stageOf(flow) === 1
      ? behind(flow) && !some(flow, (s) => s.phase === "running")
      : idsOf(flow)
          .map((id) => all.get(id)!)
          .every(
            (s) =>
              s.phase === "idle" ||
              (s.phase === "next" && !!timeOf(flow)) ||
              (s.phase === "done" && !s.fresh),
          ),
  );
  /** The number that the page shows for the chain before this one. */
  function numberAhead(flow: Flow) {
    const ahead = idsOf(flow).flatMap((id) => all.get(id)!.ahead ?? [])[0];
    const at = line.findIndex((other) => idsOf(other).includes(ahead));
    return inTurn && open.includes(line[at]) ? at + 1 : 0;
  }
  /** The chains that can change turns with this one. */
  const freeWith = (flow: Flow) =>
    line.filter(
      (other) => movable.includes(other) && stageOf(other) === stageOf(flow),
    );
  const busy = own.filter((s) => inProgress(s) || s.phase === "next");
  const upNext = busy.length - running;
  // Each of them was asked to stop, and an agent can take a while to end.
  const ending =
    busy.length > 0 &&
    busy.every((s) => inProgress(s) && asked.has(s.activity!.attempt!));
  const missed = [...all.values()].filter(
    (s) => s.activity?.status === "missed",
  );
  const step = selected === undefined ? undefined : all.get(selected);
  const watched =
    visibleBoard && !edit && step && isTerminal(step.card.draft)
      ? step.terminal
      : undefined;
  useLayoutEffect(() => {
    watchTerminal(watched);
    return () => watchTerminal(undefined);
  }, [watched, watchTerminal]);
  const turn = useMemo(
    () => (watched === undefined ? undefined : readTurn(watched)),
    [readTurn, watched],
  );
  // One button is filled, and it is the next step. A task that you stopped, or
  // did not start yet, is not that while another one needs you or runs. A form,
  // and the panel of a task that can run, have a filled button of their own.
  const calm =
    !needs && !missed.length && !busy.length && !edit && step?.phase !== "idle";
  // A task that waited with the others leaves it to the button for them all.
  const offer =
    !edit &&
    (step?.activity?.status === "missed" ||
      !["needs", "idle"].includes(step?.phase ?? ""));

  const refresh = useCallback(async () => {
    if (!progress) return;
    try {
      const { activity } = await progress({ kind: "list" });
      // A person can have seen some in another window.
      const saved = loadSeen(activity);
      setSeen((old) => (old?.size === saved.size ? old : saved));
      setActivity((old) =>
        JSON.stringify(old) === JSON.stringify(activity) ? old : activity,
      );
      setLost(false);
    } catch {
      setLost(true);
    }
  }, [progress]);

  // A result is seen when the panel shows it, also when the task ends there.
  const shown =
    visibleBoard && arrival === "done" && !edit && step?.fresh
      ? step.activity?.attempt
      : undefined;
  useLayoutEffect(() => {
    if (!shown) return;
    const next = loadSeen([]).add(shown);
    saveSeen(next);
    setSeen(next);
  }, [shown]);

  useLayoutEffect(() => {
    const node = dialog.current!;
    if (!visibleBoard) return;
    const from = document.activeElement;
    node.showModal();
    // The dialog gives the keyboard to its first button, which then looks chosen.
    // A person who left a form goes on typing. A panel that is still open has
    // the next step, so it gets the keyboard.
    const side = (part: string) =>
      node.querySelector<HTMLElement>(`.side ${part}`);
    (side("textarea") ?? side("h2") ?? node).focus();
    node.querySelector(".board-body")!.scrollTop = position.current;
    return () => {
      position.current = node.querySelector(".board-body")?.scrollTop ?? 0;
      node.close();
      if (from instanceof HTMLElement && from.isConnected) from.focus();
    };
  }, [visibleBoard]);

  // A long chain scrolls to the task in use. The other ones show their start,
  // which names them.
  const inUse = edit?.after ?? selected;
  const last = useRef(inUse);
  useLayoutEffect(() => {
    if (inUse !== undefined) last.current = inUse;
    if (!visibleBoard) return;
    for (const row of dialog.current!.querySelectorAll(".flow-scroll"))
      if (!row.querySelector(`[data-step="${last.current}"]`))
        row.scrollLeft = 0;
  }, [visibleBoard, inUse]);

  useLayoutEffect(() => {
    if (!visibleBoard) return;
    let stop = false;
    let first = true;
    let timer: number;
    async function look() {
      await refresh();
      if (stop) return;
      if (first) setVisit((old) => old + 1);
      first = false;
      setNow((old) => (Date.now() - old > 15_000 ? Date.now() : old));
      timer = window.setTimeout(look, 750);
    }
    looked.current = look();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [visibleBoard, refresh]);

  // Tab stops once in the chart, at this task, and at the buttons beside it and
  // beside its chain. The arrow keys go to the other tasks.
  const tabStop = useRef<number>(undefined);
  function stopAt(id?: number) {
    const body = dialog.current!.querySelector(".board-body")!;
    const here =
      body.querySelector(`[data-step="${id}"]`) ??
      body.querySelector("[data-step]");
    tabStop.current = here ? Number(here.getAttribute("data-step")) : undefined;
    const buttons = ".step button, .chain-turn select";
    for (const button of body.querySelectorAll<HTMLElement>(buttons)) {
      const about = button.closest(".step") ?? button.closest(".chain");
      button.tabIndex = about?.contains(here) ? 0 : -1;
    }
  }

  // A button or a panel that goes away takes the keyboard with it. The panel
  // gets it then. Without one, it goes back to what opened the panel, or to the
  // card of the task, or to the card that took its place.
  const opener = useRef<HTMLElement>(null);
  const opened = useRef({ id: 0, at: 0 });
  useLayoutEffect(() => {
    if (!visibleBoard) return;
    const node = dialog.current!;
    const find = (id: number) =>
      node.querySelector<HTMLElement>(`[data-step="${id}"] .step-card`);
    const cards = [...node.querySelectorAll<HTMLElement>(".step-card")];
    const open = selected === undefined ? null : find(selected);
    if (open) {
      if (opened.current.id !== selected) tabStop.current = selected;
      opened.current = { id: selected!, at: cards.indexOf(open) };
    }
    stopAt(tabStop.current);
    // A window that gets narrow puts a card under the panel.
    const active = document.activeElement;
    if (active !== document.body && !active?.closest("[inert]")) return;
    const { id, at } = opened.current;
    const panel = node.querySelector<HTMLElement>(".side h2");
    const next =
      panel ??
      (opener.current?.isConnected ? opener.current : null) ??
      find(id) ??
      cards[Math.min(at, cards.length - 1)] ??
      node.querySelector<HTMLElement>(".board-body")!;
    next.focus({ preventScroll: true });
    // It gets the keyboard back once, and not when some other button goes away.
    if (!panel) opener.current = null;
  });

  // The task that the sidebar asked for, until its card is in view.
  const sought = useRef<number>(undefined);
  useLayoutEffect(() => {
    if (!at || held()) return;
    setChosen(at.project);
    setEdit(undefined);
    setSelected(at.task);
    sought.current = at.task;
  }, [at]);
  useLayoutEffect(() => {
    const node = dialog.current!.querySelector(
      `[data-step="${sought.current}"]`,
    );
    if (!node) return;
    node.scrollIntoView({ block: "nearest", inline: "nearest" });
    sought.current = undefined;
  });

  const saves = useRef(Promise.resolve());
  useLayoutEffect(() => {
    if (!visibleBoard) return;
    let live = true;
    // What went wrong at the last visit is old news.
    setWarning("");
    setReplaced(undefined);
    request({ kind: "list" }).then(
      async (result) => {
        if (!live) return;
        setCards(result);
        setError("");
        if (initialText !== undefined && !held()) {
          setSelected(undefined);
          setEdit({ token: crypto.randomUUID(), initialText });
        }
        await looked.current;
        if (live) setArrival("ready");
      },
      (reason) =>
        live && setError(`Could not load the tasks. ${whyTask(reason)}`),
    );
    void saves.current
      .then(() => control?.({ kind: "list" }))
      .then(
        (data) => live && data && setBackups(data.backups),
        () =>
          live &&
          setWarning("Could not read your task drafts. Open this page again."),
      );
    void managed?.({ kind: "status" }).then(
      (port) => live && setLocalCodex(!!port),
      () => {},
    );
    return () => {
      live = false;
      setArrival("reading");
    };
  }, [request, control, managed, initialText, attempt, visibleBoard]);

  // Typing is kept as it happens, so a crash does not lose it.
  const version = useRef(0);
  function checkpoint(draft: DraftV1 | null) {
    if (!control || !edit) return;
    const { token, card } = edit;
    // A removal is about a form that is done. The next one can be open by then,
    // and its backup still counts as the latest.
    const mine = draft ? ++version.current : version.current;
    saves.current = saves.current
      .then(async () => {
        if (!draft) {
          await control({ kind: "remove", token });
          setBackups((list) => list.filter((b) => b.token !== token));
        } else if (mine === version.current)
          await control({
            kind: "backup",
            data: {
              token,
              id: card?.id ?? null,
              revision: card?.revision ?? null,
              // A terminal is not a task yet, so it has nothing to come back.
              draft: {
                ...draft,
                dependencies: draft.dependencies.filter((id) => id > 0),
                ignores: draft.ignores?.filter((id) => id > 0),
              },
            },
          });
      })
      .catch(() => {
        if (mine === version.current)
          setWarning("Cannot back up what you type. Save the task soon.");
      });
  }

  /** The form is open with changes, so nothing may take its place. */
  function held() {
    if (!edit || !dirty.current) return false;
    setStays("Save or cancel this task first.");
    return true;
  }
  function openEditor(next: Omit<Edit, "token"> & { token?: string }) {
    if (held()) return;
    const from = document.activeElement;
    opener.current = from instanceof HTMLButtonElement ? from : null;
    dirty.current = !!next.restored;
    setWarning("");
    setEdit({ token: crypto.randomUUID(), ...next });
  }
  function closeEditor() {
    dirty.current = false;
    setStays("");
    setWarning("");
    setEdit(undefined);
  }
  function switchTo(name: string) {
    if (held()) return;
    setWarning("");
    setChosen(name);
    setSelected(undefined);
    setEdit(undefined);
  }
  /** The panel that just opened gets the keyboard. Its card is in view beside
   * it, because the panel takes a part of the page. */
  function reveal(id: number) {
    const node = dialog.current!;
    opener.current = node.querySelector(".board-summary :focus");
    node
      .querySelector(`[data-step="${id}"] .step-card`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    node.querySelector<HTMLElement>(".side h2")?.focus();
  }
  const select = useCallback(
    (id: number) => {
      if (edit && dirty.current) {
        setStays("Save or cancel this task first.");
        return;
      }
      flushSync(() => {
        setEdit(undefined);
        setWarning("");
        setSelected(id);
      });
      reveal(id);
    },
    [edit],
  );
  /** Makes this change, then brings the task into view. */
  function bring(id: number | undefined, change: () => void) {
    flushSync(change);
    const task = dialog.current!.querySelector(`[data-step="${id}"]`);
    task?.scrollIntoView({ block: "nearest", inline: "nearest" });
    return task;
  }
  function show(id: number) {
    if (held()) return;
    setWarning("");
    const home = all.get(id)!.card.draft.project;
    bring(id, () => {
      if (home !== project) setChosen(home);
      setEdit(undefined);
      setSelected(id);
      if (home !== project || spots.get(id)?.part === "settled")
        setShowSettled(true);
    });
    reveal(id);
  }
  // The page opens at what waits for a person: the task that is open, one of
  // this project, or one of another. A form that is open stays.
  function arrive() {
    const waiting = firstWaiting([
      ...(step ? [step] : []),
      ...list,
      ...all.values(),
    ]);
    // The sidebar asked for one task, and that one stays.
    if (!at && !edit && waiting && waiting !== step) show(waiting.card.id);
    setArrival("done");
  }
  useLayoutEffect(() => {
    if (arrival === "ready") queueMicrotask(arrive);
  }, [arrival]);
  const add = useCallback(
    (after: number, next?: number) => openEditor({ after, next }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [edit],
  );

  async function act(
    work: () => Promise<unknown> | undefined,
    failure = "Could not run the tasks",
  ) {
    setWarning("");
    try {
      await work();
      await refresh();
    } catch (reason) {
      setWarning(taskFailed(failure, reason));
    }
  }
  // Without `turns`, a task does what its chain does.
  function run(ids: number[], turns?: boolean, at?: number) {
    setRemoved([]);
    setMoved([]);
    return act(() =>
      queue?.({ kind: "run", ids, at: at ? String(at) : null, turns }),
    );
  }
  const runAll = (at?: number) =>
    void run(inTurn ? chains.flat() : idle.map((s) => s.card.id), inTurn, at);
  function stop(ids: number[]) {
    for (const id of ids) restarts.current.delete(id);
    const now = ids.flatMap((id) => {
      const step = all.get(id);
      return step && inProgress(step) ? (step.activity!.attempt ?? []) : [];
    });
    setAsked((old) => new Set([...old, ...now]));
    return act(async () => {
      try {
        await queue?.({ kind: "stop", ids });
      } catch (reason) {
        setAsked((old) => new Set([...old].filter((n) => !now.includes(n))));
        throw reason;
      }
    }, "Could not stop the tasks");
  }
  // The tasks that wait for a start time, and those of the next one.
  const startOf = (s: Step) => Number(s.activity?.started);
  const later = own.filter((s) => s.phase === "next" && startOf(s) > now);
  const times = [...new Set(later.map(startOf))].sort((a, b) => a - b);
  const [startsAt] = times;
  const withTime = (at: number, of: Step[]) =>
    of.filter((s) => later.includes(s) && startOf(s) === at);
  /** Give these tasks another start time, or none. */
  const move = (of: Step[], at?: number) =>
    run(
      of.map((s) => s.card.id),
      undefined,
      at,
    );
  const isOpen = (id: number) => all.has(id) && all.get(id)!.phase !== "done";
  const chainOf = (id: number) =>
    flows(mine)
      .map(({ places }) => places.map((place) => all.get(place.id)!))
      .find((chain) => chain.some((s) => s.card.id === id))!;
  // The task that starts after the new one, until it starts by itself.
  const nextStep = edit?.next === undefined ? undefined : all.get(edit.next);
  const next = takesBefore(nextStep) ? nextStep?.card : undefined;
  /** Let the chains take turns, or not. What still waits in a run does so too.
   * What runs goes on. */
  function takeTurns(on: boolean) {
    const ids = waiting.flatMap(idsOf);
    return act(async () => {
      if (ids.length) await queue?.({ kind: "turns", ids, turns: on });
      setTurns(on);
      localStorage.setItem(turnsKey, `${on}`);
    }, "Could not change the turns");
  }
  /** Give a chain this turn. The ones between move up or down. */
  function moveChain(flow: Flow, turn: number) {
    const free = freeWith(flow);
    const order = free.filter((other) => other !== flow);
    order.splice(free.indexOf(line[turn - 1]), 0, flow);
    const field = document.activeElement;
    return act(async () => {
      const ids = order.flatMap(idsOf);
      const moved = await request({ kind: "order", ids });
      if (stageOf(flow) < 3) await queue?.({ kind: "turns", ids, turns: true });
      // The places on the page change hands too.
      const at = free
        .map((other) => spots.get(other.places[0].id)!)
        .sort((a, b) => a.at - b.at);
      order.forEach((other, n) =>
        other.places.forEach(({ id }) => spots.set(id, at[n])),
      );
      flushSync(() => setCards(moved));
      // A chain that moves on the page loses the keyboard.
      if (field instanceof HTMLElement) field.focus();
    }, "Could not move the chain");
  }
  // Those that wait for the same task and for no other one.
  const beside = next
    ? []
    : list
        .filter((s) => unstarted(s) || s.phase === "running")
        .filter((s) => before(s.card.draft).join() === `${edit?.after}`)
        .map((s) => s.card.draft.title);
  const joins = (after: number[]) =>
    (next ? [...after, next.id] : after).some(
      (id) => all.has(id) && isLive(all.get(id)!),
    );

  // The saved task that is in the form. One that waits for an answer runs.
  const edited = edit?.card && all.get(edit.card.id);
  const live = !!edited && inProgress(edited);

  /** Another chain waits for the turn of this one. It would start as soon as
   * this run stops, and the task would then wait for that whole chain. */
  function leads({ card }: Step) {
    const chain = flows(cards!).find((flow) =>
      flow.places.some((place) => place.id === card.id),
    )!;
    const ahead = [...all.values()].map((step) => step.activity?.behind);
    return chain.places.some((place) => ahead.includes(place.id));
  }

  async function save(draft: DraftV1, then?: Then) {
    const card = edit?.card;
    const joinsRun = joins(draft.dependencies);
    const ids = new Map<number, number>();
    for (const id of draft.dependencies)
      ids.set(id, id > 0 ? id : await joinTerminal(-id));
    const dependencies = [...ids.values()];
    const ignores = draft.ignores?.map((id) => ids.get(id)!);
    draft = { ...draft, dependencies, ignores };
    const known = new Set([...(cards ?? []).map((c) => c.id), ...dependencies]);
    // A save makes a result out of date, also when it changes nothing.
    const result =
      card && isSaved(draft, card.draft)
        ? cards!
        : await request({
            kind: "save",
            id: card?.id ?? null,
            revision: card?.revision ?? null,
            draft,
          }).catch(async (reason) => {
            // A terminal that became a task stays one, so the form shows it.
            await request({ kind: "list" }).then(setCards, () => {});
            await refresh();
            throw reason;
          });
    const id = card?.id ?? result.find((c) => !known.has(c.id))?.id;
    const task = bring(id, () => {
      setCards(result);
      setSelected(id);
      closeEditor();
      if (then === "next") openEditor({ after: id, next: next?.id });
    });
    if (then !== "next")
      task?.querySelector<HTMLElement>(".step-card")?.focus();
    const old = card?.draft.cwd;
    const by = result.find((c) => c.id === id)?.draft.cwd;
    setReplaced(undefined);
    if (old && by && old !== by)
      void checkFolder?.(old).then(
        (problem) => problem && setReplaced({ old, by }),
        () => {},
      );
    if (next && id !== undefined && !(await insert(result, id, next.id)))
      return;
    const saved = result.find((c) => c.id === id);
    if (then === "run" && edited && saved) {
      const step = { ...edited, card: saved };
      // The form can close now. A stop can take a while.
      if (live) void stopAndRun(step);
      else await runAgain(step);
      return;
    }
    // A new task after one that already runs is part of that run.
    if (id !== undefined && !card && joinsRun) await run([id]);
    else await refresh();
  }
  const stepIn = (terminal: number) =>
    [...all.values()].find((s) => s.terminal === terminal);
  /** Makes a task of the work in a terminal, or finds the one that it has. */
  async function joinTerminal(terminal: number) {
    const step = stepIn(terminal);
    if (!step) throw new Error("A terminal before this task was closed.");
    const { title, project } = step.card.draft;
    const id = (await queue!({ kind: "join", terminal, title, project }))!;
    // The task keeps the place of its terminal on the page.
    const spot = spots.get(-terminal);
    if (spot) spots.set(id, spot);
    return id;
  }
  /** Shows the terminal of a task, or goes on with its session in a new one. */
  const openTerminal = ({ terminal, card }: Step) =>
    act(async () => {
      if (
        terminal !== undefined &&
        !terminals.some(({ id }) => id === terminal)
      )
        throw new Error("Its terminal is in another window.");
      showTerminal(terminal ?? (await queue!({ kind: "open", id: card.id }))!);
    }, "Could not open the terminal");

  // The buttons of the open task wait after each change of its state.
  const [settling, setSettling] = useState(false);
  const was = useRef<{ id?: number; phase?: Phase }>({});
  useLayoutEffect(() => {
    const changed = was.current.id === selected && !!was.current.phase;
    was.current = { id: selected, phase: step?.phase };
    if (!changed) return;
    setSettling(true);
    const timer = window.setTimeout(() => setSettling(false), SETTLE);
    return () => {
      window.clearTimeout(timer);
      setSettling(false);
    };
  }, [selected, step?.phase]);

  /** Make `next` wait for the new task. False when it could not be saved. */
  async function insert(saved: CardV1[], id: number, next: number) {
    const added = saved.find((c) => c.id === id);
    const later = saved.find((c) => c.id === next);
    if (!added || !later) return true;
    try {
      setCards(
        await request({
          kind: "save",
          id: next,
          revision: later.revision,
          draft: moveAfter(later, added),
        }),
      );
      return true;
    } catch (reason) {
      setWarning(
        `The new task is saved, but “${later.draft.title}” does not wait for it. Edit that task to choose the new one under Start after.`,
      );
      return false;
    }
  }

  /** Run this task, and those before it that must run first. */
  const runAgain = (step: Step) =>
    act(async () => {
      const { card, activity: item } = step;
      if (item?.status === "review" && item.attempt)
        await control?.({ kind: "confirm", attempt: item.attempt });
      const ids = toRun(card.id, new Map(all).set(card.id, step));
      // A task that needed the person keeps the place of its chain.
      const back = ids.some((id) => all.get(id)!.phase === "needs");
      await queue?.({
        kind: "run",
        ids,
        at: null,
        turns: back ? undefined : false,
      });
    });

  /** Stop this task, and run it again with what is saved. */
  function stopAndRun({ card, activity }: Step) {
    if (!progress || !queue) return;
    const { id, revision } = card;
    // Another change, or a stop, takes the place of this one.
    const mark = Symbol();
    const wanted = () => restarts.current.get(id) === mark;
    const show = () => setRestarting(new Set(restarts.current.keys()));
    restarts.current.set(id, mark);
    show();
    const task = {
      id,
      revision,
      attempt: activity?.attempt ?? undefined,
      run: toRun(id, new Map(all).set(id, { ...all.get(id)!, card })),
    };
    return act(async () => {
      try {
        await restart(task, { progress, queue }, wanted);
      } finally {
        if (wanted()) restarts.current.delete(id);
        show();
      }
    }, "The change is saved, but the task did not run with it");
  }

  function actionsFor(step: Step): ReactNode {
    const { card, phase, activity: item } = step;
    const { id } = card;
    const joined = isTerminal(card.draft);
    // Those after it wait for it, so they cannot run without it.
    const off = [id, ...followers(id, mine)].filter(
      (id) => all.get(id)!.phase === "next",
    );
    // The first task of a chain is the one that says when it starts.
    const time =
      phase === "next" && !before(card.draft).some(isOpen) ? startOf(step) : 0;
    const attemptId = item?.attempt;
    const ids = toRun(id, all);
    // With the tasks after it, and those beside them.
    const rest = chains.find((chain) => chain.includes(id)) ?? [];
    const chain = [...new Set([...ids, ...rest])];
    const more = phase === "idle" && chain.length > ids.length;
    // They go on as soon as this one is done.
    const later = [...all.values()].filter(
      (s) =>
        ["queued", "missed"].includes(s.activity?.status ?? "") &&
        before(s.card.draft).includes(id),
    );
    const ends = item?.status === "failed" ? limitOf(step, now) : undefined;
    const again = (label: string) => (
      <ActionButton
        waits={settling}
        className={ends || item?.status === "missed" ? undefined : "primary"}
        title={
          ids.length > 1
            ? "The tasks before it run first"
            : attemptId
              ? startsOver(card.draft.provider)
              : undefined
        }
        act={() => void runAgain(step)}
      >
        {ids.length === 1
          ? label
          : more
            ? `Run to here (${ids.length})`
            : `Run ${ids.length} tasks`}
      </ActionButton>
    );
    if (item?.status === "waiting" && step.terminal === undefined)
      return (
        <button
          className="primary"
          onClick={() =>
            void act(
              () => managed?.({ kind: "decline", attempt: attemptId! }),
              "Could not decline the command",
            )
          }
        >
          Decline command
        </button>
      );
    return (
      <>
        {phase === "needs" &&
          !joined &&
          item?.status !== "waiting" &&
          (item?.status === "failed" && attemptId ? (
            <div className="run-group">
              {again("Run again")}
              {ends ? (
                <AtLimit
                  first
                  waits={settling}
                  at={ends}
                  start={(at) => void run(ids, undefined, at)}
                />
              ) : (
                <RunLater start={(at) => void run(ids, undefined, at)} />
              )}
            </div>
          ) : (
            again(
              ["unstarted", "missed"].includes(item?.status ?? "")
                ? "Run"
                : "Run again",
            )
          ))}
        {item?.status === "missed" && (
          <ActionButton waits={settling} act={() => void stop([id])}>
            Don’t run
          </ActionButton>
        )}
        {phase === "idle" && !joined && (
          <>
            {again(more ? "Run this task" : "Run")}
            {more && (
              <ActionButton
                waits={settling}
                title="Run every task of this chain"
                act={() => void run(chain, inTurn)}
              >
                Run chain ({chain.length})
              </ActionButton>
            )}
          </>
        )}
        {attemptId &&
          !["missed", "waiting"].includes(item?.status ?? "") &&
          (phase === "needs" || step.stopped) && (
            <SureButton
              label="Mark as done"
              sureLabel="Mark as done, though it failed"
              title={
                (later.length ? "Go on with the next tasks. " : "") +
                "This cannot be undone."
              }
              note={`This run failed. Press again to let ${titlesOf(later)} go on with what it left.`}
              // What starts next can change files at once, so an undo would
              // come too late.
              loses={() => item!.status === "failed" && later.length > 0}
              aria-disabled={settling || undefined}
              act={() =>
                void act(async () => {
                  // The person has checked how it ended.
                  if (item?.status === "review")
                    await control?.({ kind: "confirm", attempt: attemptId });
                  await control?.({ kind: "accept", task: id });
                }, "Could not mark the task as done")
              }
            />
          )}
        {inProgress(step) &&
          (stopping.has(attemptId!) ? (
            <ActionButton waits act={() => {}}>
              Stopping…
            </ActionButton>
          ) : (
            <SureButton
              label="Stop"
              sureLabel="Stop this run"
              note={
                joined
                  ? "Press again to interrupt what runs in this terminal. The terminal stays open."
                  : card.draft.provider === "shell"
                    ? "Press again to end this command. A new run starts from the beginning."
                    : "Press again to end this run. A new run starts over with a fresh context."
              }
              loses={() => Date.now() - Number(item!.started) > WORTH}
              aria-disabled={settling || undefined}
              act={() => void stop([id])}
            />
          ))}
        {time > now && (
          <div className="run-group">
            <RunLater
              set={time}
              label="Change time"
              start={(at) => void move(withTime(time, chainOf(id)), at)}
            />
          </div>
        )}
        {phase === "next" && (
          <ActionButton
            waits={settling}
            title={
              off.length > 1
                ? "The tasks after it wait for it, so they do not run either"
                : undefined
            }
            act={() => void stop(off)}
          >
            {off.length > 1 ? `Don’t run ${off.length} tasks` : "Don’t run"}
          </ActionButton>
        )}
      </>
    );
  }
  function remove(id: number) {
    if (canUndo([id])) return takeOff([id]);
    void act(async () => {
      setCards(await request({ kind: "remove", id }));
      setSelected(undefined);
      // Its terminal went too, and must not show as one that no task has.
      await lookAtTerminals();
    }, "Could not remove the task");
  }
  /** The tasks that wait for one of these. */
  const waitFor = (ids: number[]) =>
    mine.filter(
      (c) =>
        !ids.includes(c.id) && before(c.draft).some((id) => ids.includes(id)),
    );
  /** Nothing is lost and nothing starts when these go, so that can be undone. */
  const canUndo = (ids: number[]) =>
    [...ids, ...waitFor(ids).map((c) => c.id)].every((id) =>
      untouched(all.get(id)!),
    );
  function takeOff(ids: number[]) {
    const later = waitFor(ids);
    void act(
      async () => {
        let left = cards!;
        const gone: CardV1[] = [];
        try {
          // From the end, so that nothing can start before it goes.
          for (const id of [...ids].reverse()) {
            left = await request({ kind: "remove", id });
            gone.unshift(all.get(id)!.card);
          }
          setSelected(undefined);
        } catch (reason) {
          left = await request({ kind: "list" }).catch(() => left);
          throw reason;
        } finally {
          setCards(left);
          // Those that went before a failure can come back too.
          if (gone.length)
            setRemoved((old) => [
              ...old,
              {
                at: Date.now(),
                project,
                cards: gone,
                later: later.map(({ id, draft }) => ({
                  id,
                  was: draft.dependencies,
                  ignored: draft.ignores ?? [],
                  is:
                    left.find((c) => c.id === id)?.draft.dependencies ??
                    draft.dependencies,
                })),
              },
            ]);
        }
      },
      ids.length > 1
        ? "Could not remove all of the tasks"
        : "Could not remove the task",
    );
  }
  /** Each task comes back as a new one, so what waits for it gets its new ID.
   * After a failure, a second try goes on where the first one stopped. */
  function bringBack(entry: Removed) {
    if (held()) return;
    closeEditor();
    // A second press is for the removal before this one, and waits its turn.
    setRemoved((list) => list.filter((other) => other !== entry));
    const work = async () => {
      let all: CardV1[] = [];
      const here = (id: number) => all.some((c) => c.id === id);
      try {
        all = await request({ kind: "list" });
        for (const { id, draft } of entry.cards) {
          if (renamed.current.has(id)) continue;
          const known = new Set(all.map((c) => c.id));
          const dependencies = draft.dependencies.map(idNow).filter(here);
          all = await request({
            kind: "restore",
            id,
            draft: {
              ...draft,
              dependencies,
              ignores: draft.ignores?.map(idNow),
            },
          });
          renamed.current.set(id, all.find((c) => !known.has(c.id))!.id);
        }
        for (const { id, was, is, ignored } of entry.later) {
          const card = all.find((c) => c.id === idNow(id));
          if (!card) continue;
          // A person can have changed it since, so only this change goes back.
          const has = card.draft.dependencies;
          const own = was.filter(
            (id) => !is.includes(id) || has.includes(idNow(id)),
          );
          const old = [...was, ...is].map(idNow);
          const dependencies = [
            ...own.map(idNow).filter(here),
            ...has.filter((id) => !old.includes(id)),
          ];
          all = await request({
            kind: "save",
            id: card.id,
            revision: card.revision,
            draft: {
              ...card.draft,
              dependencies,
              ignores: [...(card.draft.ignores ?? []), ...ignored].map(idNow),
            },
          });
        }
      } catch (reason) {
        setRemoved((list) => [...list, entry].sort((a, b) => a.at - b.at));
        throw reason;
      } finally {
        if (all.length) flushSync(() => setCards(all));
        const card = `[data-step="${idNow(entry.cards[0].id)}"] .step-card`;
        dialog.current!.querySelector<HTMLElement>(card)?.focus();
      }
    };
    undone.current = undone.current.then(() =>
      act(work, "Could not bring the tasks back"),
    );
  }
  // The other tasks that still have to run in the folder that is gone.
  const stranded = replaced
    ? own.filter(
        ({ card, phase }) =>
          card.draft.cwd === replaced.old &&
          !["running", "done"].includes(phase),
      )
    : [];
  const changeFolders = (by: string) =>
    act(async () => {
      let saved: CardV1[] | undefined;
      try {
        for (const { card } of stranded)
          saved = await request({
            kind: "save",
            id: card.id,
            revision: card.revision,
            draft: { ...card.draft, cwd: by },
          });
        setReplaced(undefined);
      } finally {
        if (saved) setCards(saved);
      }
    }, "Could not change the folder of every task");
  /** The two change places. The same again takes it back. */
  async function swap(id: number, other: number) {
    if (moving.current) return false;
    moving.current = true;
    const key = (id: number) => ({
      id,
      revision: all.get(id)!.card.revision,
    });
    const button = document.activeElement;
    let done = false;
    await act(async () => {
      try {
        const next = await request({
          kind: "swap",
          task: key(id),
          with: key(other),
        });
        flushSync(() => setCards(next));
        done = true;
      } catch (reason) {
        // What the person sees next is what the other window saved.
        await request({ kind: "list" }).then(setCards, () => {});
        throw reason;
      }
    }, "Could not move the task");
    moving.current = false;
    const node = dialog.current!;
    const card = node.querySelector<HTMLElement>(
      `[data-step="${id}"] .step-card`,
    );
    card?.scrollIntoView({ block: "nearest", inline: "nearest" });
    // At the end of its chain, the button goes. The next press of the key must
    // not move the task back.
    if (!button?.isConnected)
      (selected === id
        ? node.querySelector<HTMLElement>(".side h2")
        : card
      )?.focus();
    return done;
  }
  async function moveTask(id: number, way: Moved["way"], other: number) {
    if (await swap(id, other))
      setMoved((list) => [
        ...list,
        { at: Date.now(), id, way, other, project },
      ]);
  }
  async function moveBack(entry: Moved) {
    if (held()) return;
    if (await swap(idNow(entry.id), idNow(entry.other)))
      setMoved((list) => list.filter((one) => one !== entry));
  }
  /** The two places that a task can take. The other arrow keeps its place when
   * one is gone, so a second press never lands on something else. */
  const moves = (id: number) => {
    const ways = (["earlier", "later"] as const).map((way) => ({
      way,
      other: neighbour(id, way, all)?.card,
    }));
    if (!ways.some(({ other }) => other)) return;
    return (
      <div className="panel-move" role="group" aria-label="Move this task">
        <span aria-hidden="true">Move</span>
        {ways.map(({ way, other }) =>
          other ? (
            <button
              key={way}
              className="icon"
              aria-label={`Move ${way}`}
              title={`Move ${way}: change places with “${other.draft.title}”`}
              onClick={() => void moveTask(id, way, other.id)}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path
                  d={
                    way === "earlier"
                      ? "M13 8H3m4-4L3 8l4 4"
                      : "M3 8h10M9 4l4 4-4 4"
                  }
                />
              </svg>
            </button>
          ) : (
            <i key={way} />
          ),
        )}
      </div>
    );
  };
  function removeAll(ids: number[]) {
    if (held()) return;
    const gone = new Set(ids);
    closeEditor();
    setSelected((old) => (old && gone.has(old) ? undefined : old));
    setCards((old) => old?.filter((card) => !gone.has(card.id)));
    void act(async () => {
      try {
        // Another window can have removed some of them.
        for (const { id } of await request({ kind: "list" }))
          if (gone.has(id)) await request({ kind: "remove", id });
      } finally {
        setCards(await request({ kind: "list" }));
        await lookAtTerminals();
      }
    }, "Could not remove all of the tasks");
  }

  const chart = (flow: Flow) => (
    <FlowChart
      key={flow.places[0].id}
      flow={flow}
      all={all}
      names={cardName}
      folders={places}
      ahead={numberAhead(flow)}
      selected={edit ? undefined : selected}
      select={select}
      add={add}
    />
  );
  const backup = backups[0];
  // One task that cannot run stops all of them. Two can have the same name.
  const named = mine.filter(
    (c) => !isTerminal(c.draft) && warning.startsWith(`“${c.draft.title}” `),
  );
  const refused = !edit && named.length === 1 ? named[0] : undefined;
  // A task that has started since does not wait for one that comes back.
  const gone = removed
    .filter(
      (entry) =>
        entry.project === project &&
        entry.later.every(({ id }) => {
          const step = all.get(idNow(id));
          return !step || untouched(step);
        }),
    )
    .at(-1);
  // The other one can go back past the task, unless something changed since.
  const lastMove = moved
    .filter(
      ({ id, other, way, project: its }) =>
        its === project &&
        [id, other].every((id) => all.has(idNow(id))) &&
        neighbour(idNow(other), way, all)?.card.id === idNow(id),
    )
    .at(-1);
  // The last change goes back first.
  const offered = [
    gone && {
      at: gone.at,
      words:
        "Removed " +
        (gone.cards.length > 1
          ? `${gone.cards.length} tasks`
          : `“${gone.cards[0].draft.title}”`),
      undo: () => bringBack(gone),
    },
    lastMove && {
      at: lastMove.at,
      words: `Moved “${all.get(idNow(lastMove.id))!.card.draft.title}” ${lastMove.way}`,
      undo: () => void moveBack(lastMove),
    },
  ]
    .filter((offer) => !!offer)
    .sort((a, b) => a.at - b.at)
    .at(-1);
  // A chain that nobody wants any more goes with one press.
  const ofChain =
    (step &&
      flows(mine)
        .map(({ places }) => places.map((place) => place.id))
        .find((ids) => ids.includes(step.card.id))) ??
    [];
  return (
    <dialog
      ref={dialog}
      className="task-board"
      aria-label="Tasks"
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        if (held()) return;
        if (edit) closeEditor();
        else if (step) setSelected(undefined);
        else close();
      }}
      onKeyDown={(event) => {
        if (pressed(nextKey().chord, event.nativeEvent)) {
          event.preventDefault();
          event.stopPropagation();
          // It presses the button in the header, for this project or else for
          // another one, so that the key and the button do the same. A new
          // result comes after every task that needs the person.
          const page = event.currentTarget;
          const find = (what: string) => page.querySelector<HTMLElement>(what);
          const next =
            find(
              '.board-summary [data-phase="needs"], .elsewhere:not([data-phase="done"])',
            ) ?? find('.board-summary [data-phase="done"], .elsewhere');
          if (!event.repeat) next?.click();
          return;
        }
        // From the page itself, an arrow key goes to the task that Tab goes to.
        const target = event.target as HTMLElement;
        const task = target.closest(".step");
        if (
          /^Arrow(Up|Down|Left|Right)$/.test(event.key) &&
          !(event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) &&
          (task || target.matches(".task-board, .board-body, .flow-scroll"))
        ) {
          const body = event.currentTarget.querySelector(".board-body")!;
          const cards = [...body.querySelectorAll<HTMLElement>(".step-card")];
          const next = task
            ? cardBeside(task.querySelector(".step-card")!, event.key, cards)
            : cards.find((card) => card.tabIndex === 0);
          if (cards.length) event.preventDefault();
          next?.focus();
          return;
        }
        const typing =
          event.target instanceof HTMLInputElement ||
          event.target instanceof HTMLTextAreaElement ||
          event.target instanceof HTMLSelectElement;
        if (event.defaultPrevented || event.nativeEvent.isComposing) return;
        if (offered && !typing && pressed(undoKey().chord, event.nativeEvent)) {
          event.preventDefault();
          offered.undo();
          return;
        }
        // The key that opens the page closes it. It is always the same key.
        const command = matchCommand(
          event.nativeEvent,
          currentPlatform(),
          defaults,
        );
        if (command === "board.open") {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) close();
        } else if (
          cards &&
          !typing &&
          !event.altKey &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.shiftKey &&
          event.key.toLowerCase() === "n"
        ) {
          event.preventDefault();
          openEditor({});
        }
      }}
    >
      <header className="board-tools">
        <button onClick={close} title="Back to the terminal">
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="m9.5 4-4 4 4 4" />
          </svg>
          Terminal
        </button>
        {names.length > 1 ? (
          <h1>
            <select
              aria-label="Project"
              value={project}
              onChange={(event) => switchTo(event.target.value)}
            >
              {names.map((name) => (
                <option key={name} value={name}>
                  {name || "No project"}
                </option>
              ))}
            </select>
          </h1>
        ) : (
          <h1>{names[0] || "Tasks"}</h1>
        )}
        {hiddenHere.length > 0 && (
          <button
            onClick={() =>
              setHidden(
                hidden.filter((id) => !hiddenHere.some((t) => t.id === id)),
              )
            }
          >
            Restore terminals ({hiddenHere.length})
          </button>
        )}
        <Summary all={list} selected={selected} show={show} />
        {elsewhere !== undefined && (
          <button
            className="elsewhere"
            data-phase={elsewhere.phase}
            onClick={() => show(elsewhere.card.id)}
          >
            {elsewhere.card.draft.project || "No project"}{" "}
            {elsewhere.phase === "needs" ? "needs you" : "has a new result"}
          </button>
        )}
        {lost && <span role="alert">Live updates stopped, trying again…</span>}
        <span className="board-space" />
        {failed.length > 1 && queue && (
          <div className="run-group">
            <button
              title="Run every task that failed again"
              onClick={() => void run([...again])}
            >
              Run {again.size} again
            </button>
            {limit ? (
              <AtLimit
                at={limit}
                start={(at) => void run([...again], undefined, at)}
              />
            ) : (
              <RunLater start={(at) => void run([...again], undefined, at)} />
            )}
          </div>
        )}
        {busy.length > 0 && (
          <SureButton
            // Only what runs can stop. What waits does not run.
            label={
              ending ? "Stopping…" : running ? "Stop all" : "Don’t run any"
            }
            sureLabel={
              !running
                ? `Don’t run ${upNext} ${upNext > 1 ? "tasks" : "task"}`
                : upNext
                  ? `Stop ${running}, don’t run ${upNext}`
                  : `Stop ${running} running`
            }
            aria-disabled={ending || undefined}
            act={() => void stop(busy.map((s) => s.card.id))}
          />
        )}
        {(idle.length > 0 || choice) && queue && (
          <div className="run-group">
            {choice && (
              <label className="run-turns" title={turnsHint}>
                <input
                  type="checkbox"
                  aria-description={turnsHint}
                  checked={inTurn}
                  onChange={(event) => void takeTurns(event.target.checked)}
                />
                One chain at a time
              </label>
            )}
            {idle.length > 0 && (
              <>
                <button
                  className={calm ? "primary" : undefined}
                  onClick={() => runAll()}
                >
                  {idle.length === 1
                    ? "Run 1 task"
                    : `Run ${idle.length} tasks`}
                </button>
                <RunLater
                  // A new chain mostly joins the run that is planned.
                  usual={startsAt ? fieldTime(startsAt) : undefined}
                  start={runAll}
                />
              </>
            )}
          </div>
        )}
        {later.length > 0 && (
          <div className="run-group">
            <RunLater
              set={startsAt}
              label={`${times.length > 1 ? "Next starts" : "Starts"} ${startTime(startsAt, now)}`}
              start={(at) => void move(withTime(startsAt, later), at)}
              callOff={() =>
                void stop(withTime(startsAt, later).map((s) => s.card.id))
              }
            />
          </div>
        )}
        <button
          className={
            needs || missed.length || idle.length || edit || !hasTasks
              ? undefined
              : "primary"
          }
          aria-keyshortcuts="N"
          title="New task (N)"
          disabled={!cards}
          onClick={() => openEditor({})}
        >
          New task
        </button>
      </header>
      {error && (
        <div className="board-notice" role="alert">
          <p>{error}</p>
          <button
            onClick={() => {
              setError("");
              setAttempt(attempt + 1);
            }}
          >
            Try again
          </button>
        </div>
      )}
      {warning && (
        <div className="board-notice" role="alert">
          <p>{warning}</p>
          {refused && (
            <button onClick={() => openEditor({ card: refused })}>
              Edit task
            </button>
          )}
          <button
            className="side-close"
            aria-label="Dismiss message"
            title="Dismiss message"
            onClick={() => setWarning("")}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="m4 4 8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>
      )}
      {missed.length > 0 && queue && (
        <Missed
          words={missedWords(missed, all, project, now)}
          count={missed.length}
          first={offer}
          putBack={(at) =>
            void act(() =>
              queue({ kind: "putBack", at: at ? String(at) : null }),
            )
          }
          drop={() => void stop(missed.map((s) => s.card.id))}
        />
      )}
      {replaced && stranded.length > 0 && !edit && (
        <div className="board-notice" role="status">
          <p>
            {stranded.length === 1
              ? "1 other task still uses"
              : `${stranded.length} other tasks still use`}{" "}
            {replaced.old}, and cannot run there.
          </p>
          <button
            title={`Use ${replaced.by}`}
            onClick={() => void changeFolders(replaced.by)}
          >
            Change {stranded.length === 1 ? "its" : "their"} folder too
          </button>
        </div>
      )}
      {cards && backup && !edit && (
        <div className="board-notice board-draft" role="status">
          <p>
            <strong>
              Recovered task draft
              {backup.draft.project && ` in ${backup.draft.project}`}
            </strong>
            {backup.draft.title ||
              nameOf(backup.draft.instruction) ||
              "Untitled task"}
          </p>
          <button
            onClick={() => {
              const card = cards.find((c) => c.id === backup.id);
              void act(async () => {
                await control?.({ kind: "claim", token: backup.token });
                setChosen(backup.draft.project);
                openEditor({
                  token: backup.token,
                  restored: backup.draft,
                  card: card?.revision === backup.revision ? card : undefined,
                });
              }, "Could not open the task draft");
            }}
          >
            Edit draft
          </button>
        </div>
      )}
      <div
        className="board-main"
        style={{ "--side-width": side.width + "px" } as React.CSSProperties}
      >
        <div
          className="board-body"
          tabIndex={-1}
          // Nobody can see what has the keyboard under the panel.
          inert={covered && (!!step || !!edit)}
          // A browser leaves a card that is cut off as it is. With the pointer,
          // a person can have scrolled to something else.
          onFocus={({ target }) => {
            const task = target.closest("[data-step]");
            if (task) stopAt(Number(task.getAttribute("data-step")));
            if (target.matches(":focus-visible"))
              target.scrollIntoView({ block: "nearest", inline: "nearest" });
          }}
        >
          {!cards ? (
            !error && <p role="status">Loading tasks…</p>
          ) : (
            <>
              {/* A screen reader says it with the choice in the header. */}
              {risky && (
                <p className="board-shared" aria-hidden="true">
                  Chains that run together can change the same files.
                </p>
              )}
              {open.map((flow) => {
                const free = freeWith(flow).map((f) => line.indexOf(f) + 1);
                const turn = line.indexOf(flow) + 1;
                return (
                  <div className="chain" key={flow.places[0].id}>
                    {inTurn && line.length > 1 && turn > 0 && (
                      <ChainTurn
                        name={all.get(flow.places[0].id)!.card.draft.title}
                        turn={turn}
                        of={line.length}
                        free={free.includes(turn) ? free : []}
                        change={(turn) => void moveChain(flow, turn)}
                      />
                    )}
                    {chart(flow)}
                  </div>
                );
              })}
              {/* The empty page said it too. A person needs it now. */}
              {hasTasks &&
                mine.length > settled.length &&
                flows(mine).every((flow) => flow.places.length === 1) && (
                  <p className="board-hint">
                    Choose + beside a task to add the one that starts when it is
                    done. Tasks that are not joined can run at the same time.
                  </p>
                )}
              {settled.length > 0 && (
                <section className="settled" aria-label="Done">
                  <div className="settled-head">
                    {/* A button inside a summary is hard to reach with a
                        screen reader, so the tasks are beside it. */}
                    <details
                      open={showSettled}
                      onToggle={(event) =>
                        setShowSettled(event.currentTarget.open)
                      }
                    >
                      <summary>
                        Done
                        {settledIds.length > 0 && ` (${settledIds.length})`}
                        {settledNew > 0 && <b> · {settledNew} new</b>}
                      </summary>
                    </details>
                    {settledIds.length > 0 && (
                      <RemoveButton
                        count={settledIds.length}
                        remove={() => removeAll(settledIds)}
                      />
                    )}
                  </div>
                  {showSettled && (
                    <>
                      {settled.filter((f) => f.places.length > 1).map(chart)}
                      <div className="singles">
                        {settled
                          .filter((f) => f.places.length === 1)
                          .map(chart)}
                      </div>
                    </>
                  )}
                </section>
              )}
              {!hasTasks && (
                <div className="board-empty">
                  <h2>No tasks in {project || "Canopy"} yet</h2>
                  <p>
                    {currentPlatform() === "mac"
                      ? "A task is one agent with a fresh context and one job. Add the next task after it to make a chain, or two after the same one to run them side by side."
                      : "A task is one command with one job. Add the next task after it to make a chain, or two after the same one."}
                  </p>
                  <button
                    className={edit ? undefined : "primary"}
                    onClick={() => openEditor({})}
                  >
                    Create the first task
                  </button>
                </div>
              )}
            </>
          )}
        </div>
        {((edit && cards) || step) && (
          <SideEdge {...side} label="Resize task panel" />
        )}
        {edit && cards ? (
          <TaskEditor
            key={edit.token}
            {...edit}
            live={live}
            leadsOn={
              !!edited &&
              [...followers(edited.card.id, cards)].some(
                (id) => all.get(id)?.phase === "next",
              )
            }
            stops={edited?.phase === "running" && !leads(edited)}
            done={
              edited?.phase === "done" && doneAfter(edited.card.id, all) > 0
            }
            again={
              !live && (edited?.phase === "needs" || edited?.stopped === true)
            }
            why={
              /^(failed|interrupted|review)$/.test(
                edited?.activity?.status ?? "",
              )
                ? edited!.line
                : undefined
            }
            ran={
              !!edited?.activity?.attempt &&
              ["done", "idle"].includes(edited.phase)
            }
            joins={joins}
            next={next}
            nextDone={nextStep?.phase === "done"}
            beside={beside}
            idOf={(id) => (id < 0 && stepIn(-id)?.card.id) || id}
            cards={nodes.filter(({ id }) => canFollow(id))}
            project={project}
            folders={folders}
            here={project === current ? folder : undefined}
            images={taskImages}
            choose={chooseFolders}
            check={checkFolder}
            suggest={suggest}
            listModels={listModels}
            listFolders={listFolders}
            localCodex={localCodex}
            checkpoint={control ? checkpoint : undefined}
            save={save}
            cancel={() => {
              checkpoint(null);
              closeEditor();
            }}
            changed={(value) => {
              dirty.current = value;
              setStays("");
            }}
            stays={stays}
          />
        ) : (
          step && (
            <TaskPanel
              key={step.card.id}
              step={step}
              move={moves(step.card.id)}
              all={all}
              now={now}
              restarts={restarting.has(step.card.id)}
              request={progress}
              readImage={taskImages?.read}
              readTurn={turn}
              openTerminal={
                queue && currentPlatform() === "mac"
                  ? () => void openTerminal(step)
                  : step.terminal !== undefined
                    ? () => showTerminal(step.terminal!)
                    : undefined
              }
              openLink={openLink}
              close={() => setSelected(undefined)}
              actions={(resume) =>
                step.card.id < 0 ? (
                  <button
                    title="Remove from Tasks and keep the terminal open"
                    onClick={() => {
                      setHidden([...hidden, -step.card.id]);
                      setSelected(undefined);
                    }}
                  >
                    Remove
                  </button>
                ) : (
                  <>
                    {actionsFor(step)}
                    {step.phase === "done" && !isTerminal(step.card.draft) && (
                      <ActionButton
                        waits={settling}
                        title={startsOver(step.card.draft.provider)}
                        act={() => void run([step.card.id], false)}
                      >
                        Run again
                      </ActionButton>
                    )}
                    {step.phase === "done" &&
                      !isTerminal(step.card.draft) &&
                      doneAfter(step.card.id, all) > 0 && (
                        <ActionButton
                          waits={settling}
                          title="Run this task again, and then every task after it"
                          act={() =>
                            void run(fromHere(step.card.id, all), turns)
                          }
                        >
                          Run from here ({fromHere(step.card.id, all).length})
                        </ActionButton>
                      )}
                    {resume}
                    {!isTerminal(step.card.draft) && (
                      <button onClick={() => openEditor({ card: step.card })}>
                        Edit
                      </button>
                    )}
                    {!inProgress(step) && (
                      <RemoveButton
                        undo={canUndo([step.card.id])}
                        note={removal(step.card.id, all)}
                        remove={() => remove(step.card.id)}
                      />
                    )}
                    {ofChain.length > 1 && canUndo(ofChain) && (
                      <button onClick={() => takeOff(ofChain)}>
                        Remove chain ({ofChain.length})
                      </button>
                    )}
                    {step.phase !== "needs" && (
                      <AddBeside id={step.card.id} all={all} add={add} />
                    )}
                  </>
                )
              }
            />
          )
        )}
        <div className="board-undo" role="status">
          {offered && (
            <p>
              <span dir="auto">{offered.words}</span>
              <button
                title={`Undo (${undoKey().label})`}
                aria-keyshortcuts={undoKey().aria}
                onClick={() => offered.undo()}
              >
                Undo
              </button>
            </p>
          )}
        </div>
      </div>
    </dialog>
  );
}

/** The button in the footer. It says what the tasks of every project do while
 * the page is closed, so a person only opens the page when there is a reason. */
/** The way to this page. It says what the tasks of every project do. */
export function TasksButton({
  activity,
  seen,
  lost,
  ...button
}: {
  activity: ActivityV1[];
  /** The results that a person has opened, once the tasks are read. */
  seen?: ReadonlySet<number>;
  lost: boolean;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const count = (test: (item: ActivityV1) => boolean) =>
    activity.filter(test).length;
  const needs = count((item) => phaseOf(item) === "needs");
  const fresh = seen ? count((item) => isNew(item, seen)) : 0;
  const running = count((item) => phaseOf(item) === "running");
  const notes: [Phase, string][] = [];
  if (needs)
    notes.push(["needs", `${needs} ${needs > 1 ? "need" : "needs"} you`]);
  if (fresh) notes.push(["done", `${fresh} new`]);
  if (running) notes.push(["running", `${running} running`]);
  return (
    <button {...button} className="tasks">
      <span>
        Tasks
        {notes.map(([phase, words]) => (
          <span key={phase} data-phase={phase}>
            {" · "}
            {words}
          </span>
        ))}
        {/* With no counts at all, the button would look as if all is calm. */}
        {lost && !seen && " · could not load"}
      </span>
    </button>
  );
}
