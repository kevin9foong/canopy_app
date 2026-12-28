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
  flows,
  phaseWord,
  steps,
  toRun,
  type Flow,
  type Phase,
  type Step,
} from "./flow";
import { FlowChart, PhaseIcon, cardBeside } from "./flow-chart";
import type { ActivityV1, AttemptV1 } from "./progress-api";
import type { ProjectV1 } from "./projects";
import { TaskEditor, nameOf } from "./task-editor";
import { SideEdge, taskSide, useCovered, useSide } from "./side-edge";
import { TaskPanel } from "./task-panel";
import { currentPlatform, pressed } from "./commands";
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

const ranks: Record<Phase, number> = {
  needs: 0,
  running: 1,
  next: 2,
  idle: 4,
  done: 5,
};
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
  const covered = useCovered();
  const dirty = useRef(false);
  const [seen, setSeen] = useState<Set<number>>();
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
  const { open, singles, settled } = useMemo(() => {
    const phases = (flow: Flow) => flow.places.map((p) => all.get(p.id)!);
    // A done task stays with its chain while the rest of the chain goes on.
    const over = (flow: Flow) => phases(flow).every((s) => s.phase === "done");
    const ended = (flow: Flow) =>
      Math.max(...phases(flow).map((s) => Number(s.activity?.finished)));
    // What needs a person comes first, then what goes on by itself.
    const rank = (flow: Flow) =>
      Math.min(...phases(flow).map((s) => (s.fresh ? 3 : ranks[s.phase])));
    const found = flows(mine);
    const left = found
      .filter((flow) => !over(flow))
      .sort((a, b) => rank(a) - rank(b));
    return {
      open: left.filter((flow) => flow.places.length > 1),
      singles: left.filter((flow) => flow.places.length === 1),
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
    // A panel that is still open has the next step, so it gets the keyboard.
    (node.querySelector<HTMLElement>(".side h2") ?? node).focus();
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

  // Tab stops once in the chart, at this task, and at the buttons beside it and
  // beside its chain. The arrow keys go to the other tasks.
  const tabStop = useRef<number>(undefined);
  function stopAt(id?: number) {
    const body = dialog.current!.querySelector(".board-body")!;
    const here =
      body.querySelector(`[data-task="${id}"]`) ??
      body.querySelector("[data-task]");
    tabStop.current = here ? Number(here.getAttribute("data-task")) : undefined;
    const buttons = ":is(.step, .chain-turn) button";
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
      node.querySelector<HTMLElement>(`[data-task="${id}"] .step-card`);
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
    const from = document.activeElement;
    opener.current = from instanceof HTMLButtonElement ? from : null;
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
  /** The panel that just opened gets the keyboard. Its card is in view beside
   * it, because the panel takes a part of the page. */
  function reveal(id: number) {
    const node = dialog.current!;
    opener.current = node.querySelector(".board-summary :focus");
    node
      .querySelector(`[data-task="${id}"] .step-card`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    node.querySelector<HTMLElement>(".side h2")?.focus();
  }
  const select = useCallback(
    (id: number) => {
      if (edit && dirty.current) {
        setWarning("Save or cancel this task first.");
        return;
      }
      flushSync(() => {
        setEdit(undefined);
        setWarning("");
        setSelected((old) => (old === id && !edit ? undefined : id));
      });
      reveal(id);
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
    reveal(id);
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
    const again = (label: string) => (
      <button
        className="primary"
        onClick={() =>
          void act(async () => {
            if (item?.status === "review" && attemptId)
              await control?.({ kind: "confirm", attempt: attemptId });
            await queue?.({ kind: "run", ids: toRun(id, all), at: null });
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
        {phase === "idle" && again("Run")}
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
        <div
          className="board-body"
          tabIndex={-1}
          // Nobody can see what has the keyboard under the panel.
          inert={covered && (!!step || !!edit)}
          // A browser leaves a card that is cut off as it is. With the pointer,
          // a person can have scrolled to something else.
          onFocus={({ target }) => {
            const task = target.closest("[data-task]");
            if (task) stopAt(Number(task.getAttribute("data-task")));
            if (target.matches(":focus-visible"))
              target.scrollIntoView({ block: "nearest", inline: "nearest" });
          }}
        >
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
                    <button onClick={() => void run([step.card.id])}>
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
