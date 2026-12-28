import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import type { BoardActionV1, CardV1, DraftV1 } from "./board-api";
import type { SessionManager } from "./client";
import type { BackupV1 } from "./control-api";
import {
  before,
  flows,
  phaseWord,
  steps,
  toRun,
  type Flow,
  type Phase,
  type Step,
} from "./flow";
import { FlowChart, PhaseIcon } from "./flow-chart";
import type { ActivityV1, AttemptV1 } from "./progress-api";
import type { ProjectV1 } from "./projects";
import { TaskEditor, nameOf } from "./task-editor";
import { SideEdge, taskSide, useSide } from "./side-edge";
import { TaskPanel } from "./task-panel";
import { currentPlatform } from "./commands";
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
  /** Run this line in a new terminal tab. */
  inTerminal?: (line: string) => void;
  openLink: (url: string) => void;
  close: () => void;
};

type Edit = {
  token: string;
  card?: CardV1;
  restored?: DraftV1;
  initialText?: string;
  after?: number;
};

const turnsKey = "canopy.tasks.turns";
const turnsHint =
  "Each chain waits for the one before it, so that agents of two chains do not change the same files at once.";
const seenKey = "canopy.tasks.seen";
function saveSeen(attempts: Set<number>) {
  localStorage.setItem(seenKey, JSON.stringify([...attempts].slice(-2000)));
}
/** The results that a person has opened. None is new at the first use. */
function loadSeen(activity: ActivityV1[]): Set<number> {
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

const ranks: Record<Phase, number> = {
  needs: 0,
  running: 1,
  next: 2,
  idle: 4,
  done: 5,
};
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
  const fresh = all.filter((s) => s.fresh);
  // What waits for a person is a button that goes to the one after the task
  // that is open, or to the first.
  const jump = (steps: Step[], words: string, title: string) =>
    steps.length > 0 && (
      <button
        data-phase={steps[0].phase}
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
        "Show the next task that needs you",
      )}
      {jump(
        fresh,
        fresh.length === 1 ? "new result" : "new results",
        "Show the next new result",
      )}
      {count("running")}
      {count("next")}
    </div>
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

/** The next time that the clock shows this, in milliseconds. */
export function nextTime(time: string, now: number) {
  const [hours, minutes] = time.split(":").map(Number);
  const at = new Date(now);
  at.setHours(hours, minutes, 0, 0);
  if (at.getTime() <= now) at.setDate(at.getDate() + 1);
  return at.getTime();
}

function RunLater({ start }: { start: (at: number) => void }) {
  const [open, setOpen] = useState(false);
  const [time, setTime] = useState("22:00");
  const at = time ? nextTime(time, Date.now()) : 0;
  const today = new Date(at).getDate() === new Date().getDate();
  return (
    <div
      className="run-later"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }}
    >
      <button
        className="icon"
        aria-label="Run later"
        title="Run later"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <PhaseIcon phase="next" />
      </button>
      {open && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setOpen(false);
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
          <span>{today ? "Today" : "Tomorrow"}</span>
          <button type="submit">Schedule</button>
          <small>Canopy must stay open. It keeps the computer awake.</small>
        </form>
      )}
    </div>
  );
}

/** It cannot be undone, so it takes two presses. */
function RemoveButton({
  count = 1,
  remove,
}: {
  count?: number;
  remove: () => void;
}) {
  const [sure, setSure] = useState(false);
  const what = count > 1 ? "Remove all" : "Remove";
  return (
    <button
      className={sure ? "danger" : undefined}
      onBlur={() => setSure(false)}
      // WebKit does not focus a pressed button, and takes the focus from one
      // that has it. So a press leaves the focus alone, and a click sets it.
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        if (sure) return remove();
        event.currentTarget.focus();
        setSure(true);
      }}
    >
      {sure ? `${what}${count > 1 ? ` ${count}` : ""} for good` : what}
    </button>
  );
}

export function Board({
  managed,
  control,
  progress,
  queue,
  taskImages,
  chooseFolders,
  checkFolder,
  suggest,
  listFolders,
  visibleBoard,
  request,
  projects,
  current,
  folder,
  initialText,
  inTerminal,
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
  const [attempt, setAttempt] = useState(0);
  const [backups, setBackups] = useState<BackupV1[]>([]);
  const [localCodex, setLocalCodex] = useState(false);
  const [chosen, setChosen] = useState<string>();
  const [selected, setSelected] = useState<number>();
  const [showSettled, setShowSettled] = useState(true);
  const [edit, setEdit] = useState<Edit>();
  const side = useSide(taskSide);
  const dirty = useRef(false);
  const [seen, setSeen] = useState<Set<number>>();
  /** The chains run one after the other. */
  const [turns, setTurns] = useState(
    () => localStorage.getItem(turnsKey) === "true",
  );
  const position = useRef(0);

  // The names of the projects, and of the tasks whose project has gone.
  const names = useMemo(() => {
    const known = projects.map((p) => p.name);
    const own = (cards ?? []).map((c) => c.draft.project);
    return [...new Set([...known, ...own])].filter(
      (name) => name || own.includes("") || !known.length,
    );
  }, [projects, cards]);
  const project =
    chosen ?? (names.includes(current) ? current : (names[0] ?? ""));
  const folders = projects.find((p) => p.name === project)?.folders ?? [];
  const mine = useMemo(
    () => (cards ?? []).filter((c) => c.draft.project === project),
    [cards, project],
  );
  const all = useMemo(
    () => steps(cards ?? [], activity, seen ?? new Set(), now),
    [cards, activity, now, seen],
  );
  const { open, settled } = useMemo(() => {
    const phases = (flow: Flow) => flow.places.map((p) => all.get(p.id)!);
    // A done task stays with its chain while the rest of the chain goes on.
    const over = (flow: Flow) => phases(flow).every((s) => s.phase === "done");
    const ended = (flow: Flow) =>
      Math.max(...phases(flow).map((s) => Number(s.activity?.finished)));
    // What needs a person comes first, then what goes on by itself.
    const rank = (flow: Flow) =>
      Math.min(...phases(flow).map((s) => (s.fresh ? 3 : ranks[s.phase])));
    const found = flows(mine);
    return {
      // The rest is in the order in which a person wrote or moved it.
      open: found
        .filter((flow) => !over(flow))
        .sort((a, b) => rank(a) - rank(b)),
      settled: found.filter(over).sort((a, b) => ended(b) - ended(a)),
    };
  }, [mine, all]);
  const settledIds = settled.flatMap((flow) => flow.places.map((p) => p.id));
  const settledNew = settledIds.filter((id) => all.get(id)!.fresh).length;
  const list = mine.map((card) => all.get(card.id)!);
  // The footer counts every project, so the page names the other ones.
  const elsewhere = [...all.values()].find(
    (s) => s.phase === "needs" && s.card.draft.project !== project,
  )?.card.draft.project;
  const idle = list.filter((step) => step.phase === "idle");
  // The tasks to run, chain by chain in the order of the page.
  const idsOf = (flow: Flow) => flow.places.map((place) => place.id);
  const chains = [...open, ...settled]
    .map((flow) => idsOf(flow).filter((id) => all.get(id)!.phase === "idle"))
    .filter((ids) => ids.length > 0);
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
    return !planned.length && some(flow, (s) => s.phase === "idle") ? 3 : 0;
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
  const busy = list.filter((s) => s.phase === "running" || s.phase === "next");
  const step = selected === undefined ? undefined : all.get(selected);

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
    visibleBoard && !edit && step?.fresh ? step.activity?.attempt : undefined;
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
    node.focus();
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
      if (!row.querySelector(`[data-task="${last.current}"]`))
        row.scrollLeft = 0;
  }, [visibleBoard, inUse]);

  useLayoutEffect(() => {
    if (!visibleBoard) return;
    let stop = false;
    let timer: number;
    async function look() {
      await refresh();
      if (stop) return;
      setNow((old) => (Date.now() - old > 15_000 ? Date.now() : old));
      timer = window.setTimeout(look, 750);
    }
    void look();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [visibleBoard, refresh]);

  // A button or a form that goes away takes the keyboard with it. The page
  // keeps it, so its keys go on working.
  useLayoutEffect(() => {
    if (visibleBoard && document.activeElement === document.body)
      dialog.current!.querySelector<HTMLElement>(".board-body")!.focus();
  });

  const saves = useRef(Promise.resolve());
  useLayoutEffect(() => {
    if (!visibleBoard) return;
    let live = true;
    request({ kind: "list" }).then(
      (result) => {
        if (!live) return;
        setCards(result);
        setError("");
        if (initialText !== undefined && !held()) {
          setSelected(undefined);
          setEdit({ token: crypto.randomUUID(), initialText });
        }
      },
      (reason) => live && setError(String(reason)),
    );
    void saves.current
      .then(() => control?.({ kind: "list" }))
      .then(
        (data) => live && data && setBackups(data.backups),
        () => live && setWarning("Cannot read unsaved tasks"),
      );
    void managed?.({ kind: "status" }).then(
      (port) => live && setLocalCodex(!!port),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [request, control, managed, initialText, attempt, visibleBoard]);

  // Typing is kept as it happens, so a crash does not lose it.
  const version = useRef(0);
  function checkpoint(draft: DraftV1 | null) {
    if (!control || !edit) return;
    const { token, card } = edit;
    const mine = ++version.current;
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
              draft,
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
    setWarning("Save or cancel this task first.");
    return true;
  }
  function openEditor(next: Omit<Edit, "token"> & { token?: string }) {
    if (held()) return;
    dirty.current = !!next.restored;
    setWarning("");
    setEdit({ token: crypto.randomUUID(), ...next });
  }
  function closeEditor() {
    dirty.current = false;
    setWarning("");
    setEdit(undefined);
  }
  function switchTo(name: string) {
    if (held()) return;
    setChosen(name);
    setSelected(undefined);
    setEdit(undefined);
  }
  const select = useCallback(
    (id: number) => {
      if (edit && dirty.current) {
        setWarning("Save or cancel this task first.");
        return;
      }
      setEdit(undefined);
      setWarning("");
      setSelected((old) => (old === id && !edit ? undefined : id));
    },
    [edit],
  );
  function show(id: number) {
    if (held()) return;
    flushSync(() => {
      setEdit(undefined);
      setSelected(id);
      if (settledIds.includes(id)) setShowSettled(true);
    });
    dialog
      .current!.querySelector(`[data-task="${id}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  const add = useCallback(
    (after: number) => openEditor({ after }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [edit],
  );

  async function act(work: () => Promise<unknown> | undefined) {
    setWarning("");
    try {
      await work();
      await refresh();
    } catch (reason) {
      setWarning(String(reason));
    }
  }
  // Without `turns`, a task does what its chain does.
  const run = (ids: number[], turns?: boolean, at?: number) =>
    act(() => queue?.({ kind: "run", ids, at: at ? String(at) : null, turns }));
  const runAll = (at?: number) =>
    void run(inTurn ? chains.flat() : idle.map((s) => s.card.id), inTurn, at);
  /** Let the chains take turns, or not. What still waits in a run does so too.
   * What runs goes on. */
  function takeTurns(on: boolean) {
    const ids = waiting.flatMap(idsOf);
    return act(async () => {
      if (ids.length) await queue?.({ kind: "turns", ids, turns: on });
      setTurns(on);
      localStorage.setItem(turnsKey, `${on}`);
    });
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
      flushSync(() => setCards(moved));
      // A chain that moves on the page loses the keyboard.
      if (field instanceof HTMLElement) field.focus();
    });
  }
  const stop = (ids: number[]) => act(() => queue?.({ kind: "stop", ids }));
  const joins = (after: number[]) =>
    after.some((id) =>
      ["running", "next"].includes(all.get(id)?.phase ?? "idle"),
    );

  async function save(draft: DraftV1) {
    const card = edit?.card;
    const known = new Set(cards?.map((c) => c.id));
    const result = await request({
      kind: "save",
      id: card?.id ?? null,
      revision: card?.revision ?? null,
      draft,
    });
    const id = card?.id ?? result.find((c) => !known.has(c.id))?.id;
    setCards(result);
    setSelected(id);
    closeEditor();
    // A new task after one that already runs is part of that run.
    if (id !== undefined && !card && joins(draft.dependencies)) await run([id]);
  }

  function actionsFor({ card, phase, activity: item }: Step): ReactNode {
    const { id } = card;
    const attemptId = item?.attempt;
    const ids = toRun(id, all);
    // With the tasks after it, and those beside them.
    const rest = chains.find((chain) => chain.includes(id)) ?? [];
    const chain = [...new Set([...ids, ...rest])];
    const more = phase === "idle" && chain.length > ids.length;
    const again = (label: string) => (
      <button
        className="primary"
        onClick={() =>
          void act(async () => {
            if (item?.status === "review" && attemptId)
              await control?.({ kind: "confirm", attempt: attemptId });
            // A task that needed the person keeps the place of its chain.
            const back = ids.some((id) => all.get(id)!.phase === "needs");
            await queue?.({
              kind: "run",
              ids,
              at: null,
              turns: back ? undefined : false,
            });
          })
        }
      >
        {label}
      </button>
    );
    if (item?.status === "waiting")
      return (
        <button
          className="primary"
          onClick={() =>
            void act(() => managed?.({ kind: "decline", attempt: attemptId! }))
          }
        >
          Decline command
        </button>
      );
    return (
      <>
        {phase === "needs" && (
          <>
            {again("Run again")}
            {attemptId && item?.status !== "review" && (
              <button
                title="Go on with the next tasks"
                onClick={() =>
                  void act(() => control?.({ kind: "accept", task: id }))
                }
              >
                Mark as done
              </button>
            )}
          </>
        )}
        {phase === "idle" && (
          <>
            {again(
              ids.length > 1
                ? more
                  ? `Run to here (${ids.length})`
                  : `Run ${ids.length} tasks`
                : more
                  ? "Run this task"
                  : "Run",
            )}
            {more && (
              <button
                title="Run every task of this chain"
                onClick={() => void run(chain, inTurn)}
              >
                Run chain ({chain.length})
              </button>
            )}
          </>
        )}
        {phase === "running" && (
          <button onClick={() => void stop([id])}>Stop</button>
        )}
        {phase === "next" && (
          <button onClick={() => void stop([id])}>Don’t run</button>
        )}
      </>
    );
  }
  function remove(id: number) {
    void act(async () => {
      setCards(await request({ kind: "remove", id }));
      setSelected(undefined);
    });
  }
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
      }
    });
  }

  function resume({ cwd, provider, session }: AttemptV1) {
    const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
    const command = provider === "claude" ? "claude --resume" : "codex resume";
    close();
    inTerminal!(`cd ${quote(cwd)} && ${command} ${quote(session)}`);
  }

  const chart = (flow: Flow) => (
    <FlowChart
      key={flow.places[0].id}
      flow={flow}
      all={all}
      ahead={numberAhead(flow)}
      selected={edit ? undefined : selected}
      select={select}
      add={add}
    />
  );
  const backup = backups[0];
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
        const typing =
          event.target instanceof HTMLInputElement ||
          event.target instanceof HTMLTextAreaElement ||
          event.target instanceof HTMLSelectElement;
        if (
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.altKey ||
          event.metaKey
        )
          return;
        if (
          event.ctrlKey &&
          event.shiftKey &&
          event.key.toLowerCase() === "b"
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) close();
        } else if (
          cards &&
          !typing &&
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
        <Summary all={list} selected={selected} show={show} />
        {elsewhere !== undefined && (
          <button className="elsewhere" onClick={() => switchTo(elsewhere)}>
            {elsewhere || "No project"} needs you
          </button>
        )}
        {lost && <span role="alert">Live updates stopped</span>}
        <span className="board-space" />
        {busy.length > 0 && (
          <button onClick={() => void stop(busy.map((s) => s.card.id))}>
            Stop all
          </button>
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
                <button className="primary" onClick={() => runAll()}>
                  {idle.length === 1
                    ? "Run 1 task"
                    : `Run ${idle.length} tasks`}
                </button>
                <RunLater start={runAll} />
              </>
            )}
          </div>
        )}
        <button
          className={idle.length ? undefined : "primary"}
          aria-keyshortcuts="N"
          title="New task (N)"
          disabled={!cards}
          onClick={() => openEditor({})}
        >
          New task
        </button>
      </header>
      <div
        className="board-main"
        style={{ "--side-width": side.width + "px" } as React.CSSProperties}
      >
        <div className="board-body" tabIndex={-1}>
          {warning && (
            <p className="board-warning" role="alert">
              {warning}
            </p>
          )}
          {error ? (
            <div className="board-message" role="alert">
              <p>Could not load the tasks. {error}</p>
              <button
                onClick={() => {
                  setError("");
                  setAttempt(attempt + 1);
                }}
              >
                Try again
              </button>
            </div>
          ) : !cards ? (
            <p className="board-message" role="status">
              Loading tasks…
            </p>
          ) : (
            <>
              {backup && !edit && (
                <p className="board-unsaved">
                  <span>
                    Unsaved task “
                    {backup.draft.title ||
                      nameOf(backup.draft.instruction) ||
                      "No name"}
                    ”
                  </span>
                  <button
                    onClick={() => {
                      const card = cards.find((c) => c.id === backup.id);
                      void act(async () => {
                        await control?.({ kind: "claim", token: backup.token });
                        setChosen(backup.draft.project);
                        openEditor({
                          token: backup.token,
                          restored: backup.draft,
                          card:
                            card?.revision === backup.revision
                              ? card
                              : undefined,
                        });
                      });
                    }}
                  >
                    Continue
                  </button>
                </p>
              )}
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
                        Done ({settledIds.length})
                        {settledNew > 0 && <b> · {settledNew} new</b>}
                      </summary>
                    </details>
                    <RemoveButton
                      count={settledIds.length}
                      remove={() => removeAll(settledIds)}
                    />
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
              {mine.length === 0 && (
                <div className="board-empty">
                  <h2>No tasks in {project || "Canopy"} yet</h2>
                  <p>
                    {currentPlatform() === "mac"
                      ? "A task is one agent with a fresh context and one job. Add the next task after it to make a chain, or two after the same one to run them side by side."
                      : "A task is one command with one job. Add the next task after it to make a chain, or two after the same one."}
                  </p>
                  <button onClick={() => openEditor({})}>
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
            joins={joins}
            cards={cards}
            project={project}
            folders={folders}
            here={project === current ? folder : undefined}
            images={taskImages}
            choose={chooseFolders}
            check={checkFolder}
            suggest={suggest}
            listFolders={listFolders}
            localCodex={localCodex}
            checkpoint={control ? checkpoint : undefined}
            save={save}
            cancel={() => {
              checkpoint(null);
              closeEditor();
            }}
            changed={(value) => (dirty.current = value)}
          />
        ) : (
          step && (
            <TaskPanel
              key={step.card.id}
              step={step}
              all={all}
              now={now}
              request={progress}
              readImage={taskImages?.read}
              resume={
                inTerminal && currentPlatform() === "mac" ? resume : undefined
              }
              openLink={openLink}
              close={() => setSelected(undefined)}
              actions={
                <>
                  {actionsFor(step)}
                  <button onClick={() => openEditor({ card: step.card })}>
                    Edit
                  </button>
                  {step.phase === "done" && (
                    <button onClick={() => void run([step.card.id], false)}>
                      Run again
                    </button>
                  )}
                  {step.phase !== "running" && (
                    <RemoveButton remove={() => remove(step.card.id)} />
                  )}
                </>
              }
            />
          )
        )}
      </div>
    </dialog>
  );
}

/** The button in the footer. It says what the tasks do while the page is
 * closed, so a person only opens the page when there is a reason. */
export function TasksButton({
  progress,
  watching,
  ...button
}: Pick<SessionManager, "progress"> & {
  watching: boolean;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const [activity, setActivity] = useState<ActivityV1[]>([]);
  useLayoutEffect(() => {
    if (!progress || !watching) return;
    let stop = false;
    let timer: number;
    async function look() {
      const next = await progress!({ kind: "list" }).catch(() => undefined);
      if (stop) return;
      if (next)
        setActivity((old) =>
          JSON.stringify(old) === JSON.stringify(next.activity)
            ? old
            : next.activity,
        );
      timer = window.setTimeout(look, 3000);
    }
    void look();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [progress, watching]);
  const count = (list: string[]) =>
    activity.filter((item) => list.includes(item.status)).length;
  const needs = count(["waiting", "failed", "interrupted", "review"]);
  const running = count(["running"]);
  const note = needs
    ? `${needs} ${needs === 1 ? "needs" : "need"} you`
    : running
      ? `${running} running`
      : "";
  return (
    <button {...button} data-tasks={needs ? "needs" : undefined}>
      Tasks{note && <span> · {note}</span>}
    </button>
  );
}
