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
  arrange,
  flows,
  phaseWord,
  steps,
  toRun,
  type Flow,
  type Phase,
  type Spot,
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
  const position = useRef(0);
  /** Counts how often a person came to the page and saw the tasks anew. */
  const [visit, setVisit] = useState(0);
  const [stopping, setStopping] = useState<ReadonlySet<number>>(new Set());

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
    () => steps(cards ?? [], activity, seen ?? new Set(), now, stopping),
    [cards, activity, now, seen, stopping],
  );
  // Each visit to a project puts what needs the person at the top.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const spots = useMemo(() => new Map<number, Spot>(), [visit, project]);
  const { open, singles, settled } = useMemo(
    () => arrange(flows(mine), all, spots),
    [mine, all, spots],
  );
  // One of these can run again in its place. It is then not done.
  const settledIds = settled
    .map((flow) => flow.places.map((p) => p.id))
    .filter((ids) => ids.every((id) => all.get(id)!.phase === "done"))
    .flat();
  const settledNew = settledIds.filter((id) => all.get(id)!.fresh).length;
  // In the order of the page, so the first that needs a person is the top one.
  // What is done has the last one at the top, and is read from the first on.
  const list = [...open, ...singles, ...[...settled].reverse()]
    .flatMap((flow) => flow.places)
    .map((place) => all.get(place.id)!);
  // The footer counts every project, so the page names the other ones.
  const elsewhere = [...all.values()].find(
    (s) => s.phase === "needs" && s.card.draft.project !== project,
  )?.card.draft.project;
  const idle = list.filter((step) => step.phase === "idle");
  const busy = list.filter((s) => s.phase === "running" || s.phase === "next");
  // Each of them was asked to stop, and an agent can take a while to end.
  const ending =
    busy.length > 0 &&
    busy.every(
      (s) => s.phase === "running" && stopping.has(s.activity!.attempt!),
    );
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
      if (spots.get(id)?.part === "settled") setShowSettled(true);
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
  const run = (ids: number[], at?: number) =>
    act(() => queue?.({ kind: "run", ids, at: at ? String(at) : null }));
  function stop(ids: number[]) {
    const now = ids.flatMap((id) => {
      const step = all.get(id);
      return step?.phase === "running" ? (step.activity!.attempt ?? []) : [];
    });
    setStopping((old) => new Set([...old, ...now]));
    return act(async () => {
      try {
        await queue?.({ kind: "stop", ids });
      } catch (reason) {
        setStopping((old) => new Set([...old].filter((n) => !now.includes(n))));
        throw reason;
      }
    });
  }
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

  function actionsFor({ card, phase, activity: item }: Step): ReactNode {
    const { id } = card;
    const attemptId = item?.attempt;
    const again = (label: string) => (
      <ActionButton
        waits={settling}
        className="primary"
        act={() =>
          void act(async () => {
            if (item?.status === "review" && attemptId)
              await control?.({ kind: "confirm", attempt: attemptId });
            await queue?.({ kind: "run", ids: toRun(id, all), at: null });
          })
        }
      >
        {label}
      </ActionButton>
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
              <ActionButton
                waits={settling}
                title="Go on with the next tasks"
                act={() =>
                  void act(() => control?.({ kind: "accept", task: id }))
                }
              >
                Mark as done
              </ActionButton>
            )}
          </>
        )}
        {phase === "idle" && again("Run")}
        {phase === "running" &&
          (stopping.has(attemptId!) ? (
            <ActionButton waits act={() => {}}>
              Stopping…
            </ActionButton>
          ) : (
            <ActionButton waits={settling} act={() => void stop([id])}>
              Stop
            </ActionButton>
          ))}
        {phase === "next" && (
          <ActionButton waits={settling} act={() => void stop([id])}>
            Don’t run
          </ActionButton>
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
          <ActionButton
            waits={ending}
            act={() => void stop(busy.map((s) => s.card.id))}
          >
            {ending ? "Stopping…" : "Stop all"}
          </ActionButton>
        )}
        {idle.length > 0 && queue && (
          <div className="run-group">
            <button
              className="primary"
              onClick={() => void run(idle.map((s) => s.card.id))}
            >
              {idle.length === 1 ? "Run 1 task" : `Run ${idle.length} tasks`}
            </button>
            <RunLater
              start={(at) =>
                void run(
                  idle.map((s) => s.card.id),
                  at,
                )
              }
            />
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
              {open.map(chart)}
              {singles.length > 0 && (
                <div className="singles">{singles.map(chart)}</div>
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
                  {step.phase === "done" && (
                    <ActionButton
                      waits={settling}
                      act={() => void run([step.card.id])}
                    >
                      Run again
                    </ActionButton>
                  )}
                  <button onClick={() => openEditor({ card: step.card })}>
                    Edit
                  </button>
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
