import {
  memo,
  useCallback,
  type ReactNode,
  type Dispatch,
  type SetStateAction,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { BoardActionV1, CardV1, DraftV1 } from "./board-api";
import type { ProjectV1 } from "./projects";
import { TaskEditor } from "./task-editor";
import "./board.css";

import { Queue } from "./queue";
import type { SessionManager } from "./client";
import type { QueueV1 } from "./queue-api";
import type { ProgressV1, AttemptV1 } from "./progress-api";
import { Morning } from "./morning";
import { DependencyGraph } from "./dependency-graph";
import { dependencyEdges } from "./dependencies";
import { Details } from "./details";
import type { ControlV1, BackupV1 } from "./control-api";
type BoardProps = {
  managed?: SessionManager["managed"];
  control: SessionManager["control"];
  progress: SessionManager["progress"];
  visibleBoard: boolean;
  queue: SessionManager["queue"];
  request: (action: BoardActionV1) => Promise<CardV1[]>;
  projects: ProjectV1[];
  initialText?: string;
  close: () => void;
};

const lanes = ["Draft", "Blocked", "Running", "Done"];

const picks = (next: CardV1[]) =>
  next.map(({ id, revision }) => ({ id, revision }));

function Filter({
  field,
  values,
  value,
  change,
}: {
  field: "project" | "provider" | "folder" | "run" | "state";
  values: string[];
  value: string;
  change: (value: string) => void;
}) {
  return (
    <select
      aria-label={"Filter by " + field}
      value={value}
      onChange={(e) => change(e.target.value)}
    >
      <option value="">All {field}s</option>
      {[...new Set([...values, value])]
        .filter(Boolean)
        .sort()
        .map((name) => (
          <option key={name} value={name} title={name}>
            {field === "folder" ? name.split(/[\\/]/).at(-1) || name : name}
          </option>
        ))}
    </select>
  );
}

export function Board({
  managed,
  control,
  progress,
  visibleBoard,
  queue,
  request,
  projects,
  initialText,
  close,
}: BoardProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [cards, setCards] = useState<CardV1[]>();
  const [error, setError] = useState("");
  const [release, setRelease] = useState<number>();
  const [session, setSession] = useState<ControlV1>();
  const [backups, setBackups] = useState<BackupV1[]>([]);
  const [backupStatus, setBackupStatus] = useState("");
  const checkpointVersion = useRef(0);
  const saves = useRef(Promise.resolve());
  const [editor, updateEditor] = useState<{
    token: string;
    restored?: DraftV1;
    card?: CardV1;
    initialText?: string;
  }>();
  const setEditor = useCallback(function setEditor(value?: {
    card?: CardV1;
    initialText?: string;
    token?: string;
    restored?: DraftV1;
  }) {
    setBackupStatus(value?.restored ? "Recovered draft" : "");
    updateEditor(value ? { token: crypto.randomUUID(), ...value } : undefined);
  }, []);
  function checkpoint(draft: DraftV1 | null) {
    if (!control || !editor) return;
    const { token, card } = editor;
    const version = ++checkpointVersion.current;
    if (draft) setBackupStatus("Backing up…");
    saves.current = saves.current
      .then(async () => {
        if (draft && version !== checkpointVersion.current) return;
        if (draft) {
          await control({
            kind: "backup",
            data: {
              token,
              id: card?.id ?? null,
              revision: card?.revision ?? null,
              draft,
            },
          });
          if (version === checkpointVersion.current)
            setBackupStatus("Draft backed up");
        } else {
          await control({ kind: "remove", token });
          setBackups((list) => list.filter((b) => b.token !== token));
        }
      })
      .catch(() => {
        if (version === checkpointVersion.current) {
          setBackupStatus("Draft backup failed");
          setWarning(
            "Draft backup unavailable. Keep the editor open until saved.",
          );
        }
      });
  }
  useLayoutEffect(() => {
    if (!control || !visibleBoard) return;
    let mounted = true;
    void saves.current
      .then(() => control({ kind: "list" }))
      .then(
        (data) => {
          if (mounted) {
            setSession(data);
            setBackups(data.backups);
          }
        },
        () => {
          if (mounted) setWarning("Cannot read draft backups");
        },
      );
    return () => {
      mounted = false;
    };
  }, [control, visibleBoard]);
  async function changeRun(kind: "pause" | "resume" | "cancel" | "stop") {
    if (!control || !session?.run) return;
    try {
      setSession(await control({ kind, run: session.run }));
    } catch (reason) {
      setWarning(String(reason));
    }
  }
  const [port, setPort] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!managed || !visibleBoard) return;
    let live = true;
    void managed({ kind: "status" }).then(
      (p) => {
        if (live) setPort(p);
      },
      () => {
        if (live) setPort(null);
      },
    );
    return () => {
      live = false;
    };
  }, [managed, visibleBoard]);
  const [queued, setQueued] = useState<QueueV1>();
  const [graph, setGraph] = useState<{ cards: CardV1[]; start: number }>();
  const closeGraph = useCallback(() => setGraph(undefined), []);
  const [morning, setMorning] = useState(false);
  const [preview, setPreview] = useState(false);
  const [checked, setChecked] = useState<CardV1[]>([]);
  const [updating, setUpdating] = useState(false);
  const [warning, setWarning] = useState("");
  const replace = useCallback(
    async function replace(next: CardV1[]) {
      if (!queued || !queue) throw Error("Queue unavailable");
      setQueued(
        await queue({
          kind: "replace",
          version: queued.version,
          ordered: picks(next),
        }),
      );
    },
    [queue, queued],
  );
  const openQueue = useCallback(
    async function openQueue(add: CardV1[] = []) {
      if (!queue || !queued || updating) return;
      setUpdating(true);
      setWarning("");
      try {
        if (add.length) {
          const more = add.filter(
            (c) => !queued.ordered.some((q) => q.id === c.id),
          );
          if (more.length) await replace([...queued.ordered, ...more]);
          else setQueued(await queue({ kind: "list" }));
        } else setQueued(await queue({ kind: "list" }));
        setChecked([]);
        setCards(await request({ kind: "list" }));
        setPreview(true);
      } catch (reason) {
        setWarning(String(reason));
      } finally {
        setUpdating(false);
      }
    },
    [queue, queued, updating, replace, request],
  );
  useLayoutEffect(() => {
    let live = true;
    if (!visibleBoard) return;
    queue?.({ kind: "list" }).then(
      (q) => {
        if (live) setQueued(q);
      },
      () => {
        if (live) setWarning("Queue unavailable");
      },
    );
    return () => {
      live = false;
    };
  }, [queue, visibleBoard]);
  const [live, setLive] = useState<ProgressV1>();
  const [detail, setDetail] = useState<{
    card: CardV1;
    history: AttemptV1[];
  }>();
  const [lost, setLost] = useState(false);
  const [folder, setFolder] = useState("");
  const [run, setRun] = useState("");
  const [stateFilter, setStateFilter] = useState("");
  const jump = useRef<number | null>(null);
  const savedFocus = useRef<HTMLElement | null>(null);
  const position = useRef(0);
  const [project, setProject] = useState("");
  const [provider, setProvider] = useState("");
  const [query, setQuery] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [load] = useState(() => () => request({ kind: "list" }));

  useLayoutEffect(() => {
    const node = dialog.current!;
    if (!visibleBoard) return;
    node.showModal();
    if (savedFocus.current?.isConnected)
      savedFocus.current.focus({ preventScroll: true });
    node.scrollTop = position.current;
    return () => {
      position.current = node.scrollTop;
      savedFocus.current = jump.current
        ? node.querySelector<HTMLElement>(
            '[data-task="' + jump.current + '"] [data-details]',
          )
        : document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      jump.current = null;
      node.close();
    };
  }, [visibleBoard]);
  useLayoutEffect(() => {
    if (!visibleBoard || !progress) return;
    let stop = false;
    let timer: number;
    async function refresh() {
      try {
        const data = await progress!({ kind: "list" });
        const controls = await control?.({ kind: "status" });
        if (!stop) {
          setLive(data);
          setSession(controls);
          setLost(false);
        }
      } catch {
        if (!stop) setLost(true);
      }
      if (!stop) timer = window.setTimeout(refresh, 750);
    }
    void refresh();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [visibleBoard, progress, control]);
  const evidence = useCallback(
    async function evidence(card: CardV1, report = false) {
      if (!progress) return;
      try {
        const { history } = await progress({ kind: "details", id: card.id });
        if (
          dialog.current?.open &&
          (report
            ? dialog.current.querySelector("dialog.morning[open]")
            : !dialog.current.querySelector("dialog[open]"))
        )
          setDetail({ card, history });
      } catch {
        setWarning("Could not load evidence");
      }
    },
    [progress],
  );
  const detailId = detail?.card.id;
  const latest = live?.activity.find((a) => a.id === detailId);
  useLayoutEffect(() => {
    if (!detailId || !progress || !latest) return;
    let valid = true;
    progress({ kind: "details", id: detailId }).then(
      ({ history }) => {
        if (valid)
          setDetail((d) =>
            d && d.card.id === detailId ? { ...d, history } : d,
          );
      },
      () => {
        if (valid) setWarning("Could not refresh evidence");
      },
    );
    return () => {
      valid = false;
    };
  }, [detailId, progress, latest?.status, latest?.attempt]);
  const activities = new Map(live?.activity.map((a) => [a.id, a]));
  function display(card: CardV1) {
    const a = activities.get(card.id);
    if (!a) return card;
    if (a.revision !== card.revision && a.status === "waiting")
      return {
        ...card,
        state: a.status,
        reason: "Earlier revision r" + a.revision + " · " + a.reason,
      };
    if (a.revision !== card.revision)
      return { ...card, reason: "Revision changed · select again" };
    return { ...card, state: a.status, reason: a.reason };
  }

  useLayoutEffect(() => {
    if (!visibleBoard) return;
    let active = true;
    load().then(
      (result) => {
        if (!active) return;
        setCards(result);
        setError("");
        if (initialText !== undefined) setEditor({ initialText });
      },
      (reason) => {
        if (active) setError(String(reason));
      },
    );
    return () => {
      active = false;
    };
  }, [load, initialText, attempt, visibleBoard]);

  const term = query.trim().toLowerCase();
  function matches({ id, draft, reason, state }: CardV1) {
    return (
      (!folder || draft.cwd === folder) &&
      (!run || activities.get(id)?.runs.includes(Number(run))) &&
      (!stateFilter || state === stateFilter) &&
      (!project || draft.project === project) &&
      (!provider || draft.provider === provider) &&
      (!term ||
        [
          "#" + id,
          draft.title,
          draft.instruction,
          draft.project,
          draft.cwd,
          draft.provider,
          draft.session,
          reason,
        ].some((value) => value.toLowerCase().includes(term)))
    );
  }
  function reset() {
    setRun("");
    setFolder("");
    setStateFilter("");
    setProject("");
    setProvider("");
    setQuery("");
  }
  async function save(draft: DraftV1) {
    const card = editor?.card;
    const result = await request({
      kind: "save",
      id: card?.id ?? null,
      revision: card?.revision ?? null,
      draft,
    });
    setCards(result);
    setChecked([]);
    if (
      card
        ? !result.some((item) => item.id === card.id && matches(item))
        : (project && draft.project !== project) ||
          (provider && draft.provider !== provider) ||
          query.trim()
    )
      reset();
    setEditor(undefined);
  }
  const projected = cards?.map(display) ?? [];
  const visible = projected.filter(matches);
  const checkedIds = new Set(checked.map((c) => c.id));
  const queuedIds = new Set(queued?.ordered.map((c) => c.id));
  return (
    <dialog
      ref={dialog}
      className="task-board"
      aria-label="Task board"
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        if (!graph && !editor && !detail && !preview && !morning) close();
      }}
      onKeyDown={(e) => {
        if (
          graph ||
          morning ||
          detail ||
          preview ||
          editor ||
          e.defaultPrevented ||
          e.nativeEvent.isComposing ||
          e.altKey ||
          e.metaKey
        )
          return;
        if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "b") {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) close();
        } else if (
          cards &&
          !e.ctrlKey &&
          !e.shiftKey &&
          e.key.toLowerCase() === "n" &&
          !(
            e.target instanceof HTMLInputElement ||
            e.target instanceof HTMLSelectElement
          )
        ) {
          e.preventDefault();
          setEditor({});
        }
      }}
    >
      <div className="board-tools">
        <div>
          <button
            onClick={close}
            title="Return to terminal (Ctrl+Shift+B)"
            aria-keyshortcuts="Control+Shift+B"
          >
            Terminal
          </button>
          <h1>Task board</h1>
          {backups.length > 0 && cards && (
            <button
              title={backups[0].draft.title}
              onClick={() => {
                const b = backups[0];
                const card = cards.find((c) => c.id === b.id);
                void control?.({ kind: "claim", token: b.token })
                  .then(() =>
                    setEditor({
                      token: b.token,
                      restored: b.draft,
                      card:
                        card && card.revision === b.revision ? card : undefined,
                    }),
                  )
                  .catch(() =>
                    setWarning(
                      "Draft already open or removed. Reopen the board.",
                    ),
                  );
              }}
            >
              Recover draft
            </button>
          )}
          {session?.run && (
            <>
              {session.state === "active" && (
                <button onClick={() => void changeRun("pause")}>
                  Pause run
                </button>
              )}
              {session.state === "paused" && (
                <button onClick={() => void changeRun("resume")}>
                  Resume run
                </button>
              )}
              {session.state !== "cancelled" && (
                <button
                  title="Cancel pending work and let running commands finish"
                  onClick={() => void changeRun("cancel")}
                >
                  Cancel run
                </button>
              )}
              <button
                title="Cancel the run and stop owned commands"
                onClick={() => void changeRun("stop")}
              >
                Stop processes
              </button>
            </>
          )}
          {queued && (
            <>
              <button
                disabled={updating || !checked.length}
                onClick={() => void openQueue(checked)}
              >
                Add to queue
              </button>
              <button disabled={updating} onClick={() => void openQueue()}>
                Queue ({queued.ordered.length})
              </button>
              {(live?.notice || queued.notice) && (
                <span role="status">{live?.notice || queued.notice}</span>
              )}
              {live && cards && progress && (
                <button disabled={lost} onClick={() => setMorning(true)}>
                  Morning report
                </button>
              )}
              {live?.fixture && <span>Offline simulation</span>}
              {port && !live?.fixture && (
                <span>Managed Codex · local only</span>
              )}
              {lost && <span role="alert">Live updates unavailable</span>}
            </>
          )}
          {projected.length > 0 && (
            <button
              disabled={updating}
              aria-haspopup="dialog"
              onClick={() =>
                setGraph({
                  cards: projected,
                  start:
                    projected.find((c) => c.id === checked[0]?.id)?.id ??
                    visible[0]?.id ??
                    projected[0].id,
                })
              }
            >
              Dependency graph
            </button>
          )}
          {warning && <span role="alert">{warning}</span>}
          <button
            className="board-new"
            aria-keyshortcuts="N"
            disabled={!cards}
            onClick={() => setEditor({})}
          >
            New task <kbd aria-hidden="true">N</kbd>
          </button>
        </div>
        {cards && (
          <div>
            <input
              type="search"
              aria-label="Search tasks"
              placeholder="Search tasks"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <Filter
              field="project"
              values={[
                ...projects.map((p) => p.name),
                ...cards.map((c) => c.draft.project),
              ]}
              value={project}
              change={setProject}
            />
            <Filter
              field="provider"
              values={cards.map((c) => c.draft.provider)}
              value={provider}
              change={setProvider}
            />
            <Filter
              field="folder"
              value={folder}
              values={cards.map((c) => c.draft.cwd)}
              change={setFolder}
            />
            <Filter
              field="run"
              value={run}
              values={live?.activity.flatMap((a) => a.runs.map(String)) ?? []}
              change={setRun}
            />
            <Filter
              field="state"
              value={stateFilter}
              values={projected.map((c) => c.state)}
              change={setStateFilter}
            />
            {run && <span>Run membership · latest status</span>}
            {(folder || run || stateFilter || project || provider || query) && (
              <button onClick={reset}>Clear filters</button>
            )}
            <span role="status">
              {visible.length} of {cards.length} tasks
            </span>
          </div>
        )}
      </div>
      {error ? (
        <div className="board-message" role="alert">
          Could not load tasks. {error}{" "}
          <button
            onClick={() => {
              setError("");
              setAttempt(attempt + 1);
            }}
          >
            Retry
          </button>
        </div>
      ) : !cards ? (
        <p className="board-message" role="status">
          Loading tasks…
        </p>
      ) : (
        <div className="board-lanes">
          {lanes.map((label) => {
            const state = label.toLowerCase();
            const items = visible.filter(
              (item) =>
                (["throttled", "waiting", "queued"].includes(item.state)
                  ? "running"
                  : [
                        "failed",
                        "interrupted",
                        "review",
                        "stale",
                        "cancelled",
                      ].includes(item.state)
                    ? "blocked"
                    : item.state) === state,
            );
            return (
              <section key={state} data-state={state} aria-label={label}>
                <h2>
                  {label} <span>{items.length}</span>
                </h2>
                {items.length === 0 && (
                  <p>
                    {!cards.length && state === "draft"
                      ? "Choose New task or press N to create a draft."
                      : cards.length && !visible.length
                        ? "No matches"
                        : "No tasks"}
                  </p>
                )}
                {items.map((card) => {
                  const id = card.id;
                  const attemptId = activities.get(id)?.attempt;
                  return (
                    <TaskChoice
                      key={id}
                      {...card}
                      queueEnabled={!!queued}
                      hasQueue={!!queued?.ordered.length}
                      inQueue={queuedIds.has(id)}
                      selected={checkedIds.has(id)}
                      updating={updating}
                      setChecked={setChecked}
                      openQueue={openQueue}
                      setEditor={setEditor}
                      showDetails={!!progress}
                      evidence={evidence}
                    >
                      {managed &&
                      port &&
                      !live?.fixture &&
                      card.state === "waiting" &&
                      attemptId ? (
                        <button
                          onClick={() =>
                            void managed({
                              kind: "decline",
                              attempt: attemptId,
                            }).catch(() =>
                              setWarning(
                                "Command request is no longer pending",
                              ),
                            )
                          }
                        >
                          Decline command
                        </button>
                      ) : progress &&
                        card.state === "review" &&
                        attemptId &&
                        control ? (
                        <button
                          onClick={() => {
                            if (release !== attemptId) {
                              setRelease(attemptId);
                              return;
                            }
                            void control({
                              kind: "confirm",
                              attempt: attemptId,
                            })
                              .then(() => setRelease(undefined))
                              .catch(() =>
                                setWarning("Cannot release this attempt"),
                              );
                          }}
                        >
                          {release === attemptId
                            ? "I verified it stopped · Mark interrupted"
                            : "Review held lease"}
                        </button>
                      ) : progress &&
                        card.state === "waiting" &&
                        live?.fixture &&
                        attemptId ? (
                        <button
                          onClick={() =>
                            void progress({
                              kind: "approve",
                              attempt: attemptId,
                            })
                              .then(setLive)
                              .catch(() =>
                                setWarning("Approval no longer available"),
                              )
                          }
                        >
                          Approve fixture
                        </button>
                      ) : null}
                    </TaskChoice>
                  );
                })}
              </section>
            );
          })}
        </div>
      )}
      {preview && cards && queued && queue && (
        <Queue
          fixture={!!live?.fixture}
          port={port}
          cards={cards}
          ordered={queued.ordered}
          version={queued.version}
          reusable={queued.reusable}
          replace={replace}
          close={() => setPreview(false)}
          start={async (concurrency, limits, reuse) => {
            setQueued(
              await queue(
                {
                  kind: "start",
                  version: queued.version,
                  ordered: picks(queued.ordered),
                  concurrency,
                  ...(reuse.length ? { reuse } : {}),
                },
                limits,
              ),
            );
            setPreview(false);
            setChecked([]);
          }}
        />
      )}
      {morning && cards && progress && live && (
        <Morning
          lost={lost}
          cards={cards}
          activity={live.activity}
          request={progress}
          close={() => setMorning(false)}
          open={(card) => void evidence(card, true)}
        />
      )}
      {graph && <DependencyGraph {...graph} close={closeGraph} />}
      {detail && (
        <Details
          title={detail.card.draft.title}
          history={detail.history}
          close={() => setDetail(undefined)}
          terminal={() => {
            setMorning(false);
            jump.current = detail.card.id;
            setDetail(undefined);
            close();
          }}
        />
      )}
      {editor && cards && (
        <TaskEditor
          localCodex={!!port && !live?.fixture}
          key={editor.token}
          checkpoint={control ? checkpoint : undefined}
          backupStatus={backupStatus}
          {...editor}
          cards={cards}
          projects={projects}
          save={save}
          cancel={() => setEditor(undefined)}
        />
      )}
    </dialog>
  );
}

// Pass the projected fields separately so an unchanged live status can skip rendering.
const TaskChoice = memo(function TaskChoice({
  queueEnabled,
  hasQueue,
  inQueue,
  selected,
  updating,
  setChecked,
  openQueue,
  setEditor,
  showDetails,
  evidence,
  children,
  ...card
}: CardV1 & {
  queueEnabled: boolean;
  hasQueue: boolean;
  inQueue: boolean;
  selected: boolean;
  updating: boolean;
  setChecked: Dispatch<SetStateAction<CardV1[]>>;
  openQueue: (add: CardV1[]) => Promise<void>;
  setEditor: (value: { card: CardV1 }) => void;
  showDetails: boolean;
  evidence: (card: CardV1) => Promise<void>;
  children: ReactNode;
}) {
  const { id, draft, reason } = card;
  const count = dependencyEdges(draft).size;
  return (
    <div className="task-choice" data-task={id} data-status={card.state}>
      {queueEnabled && (
        <input
          type="checkbox"
          aria-label={"Select " + draft.title}
          disabled={updating || inQueue}
          checked={selected}
          onChange={(e) => {
            const select = e.target.checked;
            setChecked((checked) =>
              select ? [...checked, card] : checked.filter((c) => c.id !== id),
            );
          }}
        />
      )}
      <button
        className="board-card"
        aria-label={"Edit " + draft.title}
        aria-description={reason || undefined}
        onClick={() => setEditor({ card })}
      >
        <strong dir="auto">{draft.title}</strong>
        <span className="board-meta">
          <span>#{id}</span> <bdi>{draft.project || "No project"}</bdi>
          {" · "}
          {draft.provider} · {draft.session || draft.mode}
          {count > 0 &&
            ` · ${count} ${count === 1 ? "dependency" : "dependencies"}`}
        </span>
        {reason && <span className="board-reason">{reason}</span>}
      </button>
      {(showDetails || queueEnabled) && (
        <div className="task-actions">
          {showDetails && (
            <button
              data-details=""
              aria-label={"Details " + draft.title}
              onClick={() => void evidence(card)}
            >
              Details
            </button>
          )}
          {showDetails && children}
          {queueEnabled && (
            <button
              className="task-run"
              disabled={updating || hasQueue}
              title={
                hasQueue
                  ? "Clear the queue for a single task preview"
                  : "Preview this task"
              }
              aria-label={"Run now " + draft.title}
              onClick={() => void openQueue([card])}
            >
              Run now
            </button>
          )}
        </div>
      )}
    </div>
  );
});
