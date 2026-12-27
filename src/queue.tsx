import { useLayoutEffect, useRef, useState } from "react";
import type { CardV1, DraftV1 } from "./board-api";
import { currentPlatform } from "./commands";
import "./queue.css";

import type { LimitsV1, ReuseV1 } from "./queue-api";
type Props = {
  fixture: boolean;
  port?: number | null;
  cards: CardV1[];
  ordered: CardV1[];
  version: number;
  reusable?: ReuseV1[];
  replace: (next: CardV1[]) => Promise<void>;
  start: (
    concurrency: number,
    limits: LimitsV1,
    reuse: ReuseV1[],
  ) => Promise<void>;
  close: () => void;
};

function isGoal(text: string) {
  return text.startsWith("/goal ") && !!text.slice(6).trim();
}

export function unsupported(
  d: DraftV1,
  port?: number | null,
  platform = currentPlatform(),
) {
  if (platform === "mac" && d.provider !== "shell") {
    if (d.mode !== "new" || d.checks.length || d.workspace !== null)
      return "An agent starts a fresh session here. Remove the session, success checks and workspace source.";
    return;
  }
  if (port && d.provider === "codex") {
    if (
      d.mode !== "new" ||
      (d.instruction.trimStart().startsWith("/") && !isGoal(d.instruction)) ||
      d.checks.length ||
      d.workspace !== null ||
      d.retries
    )
      return "Use a new prompt or /goal objective without checks, workspace bindings or retries.";
    return;
  }
  if (d.provider !== "shell") return "Agent execution is unavailable.";
  if (d.mode !== "new") return "Shell commands require a new session.";
  if (d.inputs.length) return "Shell commands cannot receive named inputs.";
  if (d.checks.some((check) => !/^stdout contains:.+/.test(check)))
    return "Shell checks must use “stdout contains:” followed by text.";
}

function Changes({ card, current }: { card: CardV1; current?: CardV1 }) {
  if (!current)
    return (
      <div className="queue-changed">
        Task unavailable. Remove it before starting.
      </div>
    );
  const fields = Object.keys(card.draft) as (keyof DraftV1)[];
  return (
    <div className="queue-changed">
      <strong>
        Changed since inclusion · r{card.revision} → r{current.revision}
      </strong>
      {fields.map((field) => {
        const before = JSON.stringify(card.draft[field]);
        const after = JSON.stringify(current.draft[field]);
        return (
          before !== after && (
            <div key={field}>
              {field} <code>{before}</code> → <code>{after}</code>
            </div>
          )
        );
      })}
      Remove this revision and add the current task to the queue again.
    </div>
  );
}

export function Queue({
  port,
  fixture,
  cards,
  ordered,
  version,
  reusable = [],
  replace,
  start,
  close,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [awake, setAwake] = useState(false);
  const cutoff = useRef<HTMLInputElement>(null);
  const [deadline, setDeadline] = useState("");
  const [max, setMax] = useState("100");
  const [limit, setLimit] = useState(1);
  const [target, setTarget] = useState<number>();
  const [pins, setPins] = useState<ReuseV1[]>([]);
  const byId = new Map(cards.map((c) => [c.id, c]));
  const previewKey = JSON.stringify([
    version,
    ordered.map(({ id, revision }) => [id, revision]),
    reusable.map(({ source, attempt, revision }) => [
      source,
      attempt,
      revision,
      byId.get(source)?.revision,
    ]),
  ]);
  useLayoutEffect(() => setPins([]), [previewKey]);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  const selected = new Map(ordered.map((c) => [c.id, c]));
  const rows = ordered.map((card) => {
    const current = byId.get(card.id);
    const d = card.draft;
    const deps = new Set([...d.dependencies, ...d.inputs.map((i) => i.source)]);
    if (d.workspace !== null) deps.add(d.workspace);
    if (d.mode === "continue") deps.add(Number(d.session));
    return {
      card,
      current,
      stale: current?.revision !== card.revision,
      issue:
        fixture && d.provider !== "shell" ? undefined : unsupported(d, port),
      deps: [...deps],
    };
  });
  const goalCount =
    port && !fixture
      ? ordered.filter(
          ({ draft }) =>
            draft.provider === "codex" && isGoal(draft.instruction),
        ).length
      : 0;
  const tooMany =
    !!port &&
    !fixture &&
    ordered.filter((c) => c.draft.provider === "codex").length > 8;
  const blocked = tooMany || rows.some((row) => row.stale || row.issue);
  const pinned = new Map(pins.map((pin) => [pin.source, pin]));
  const waiting = rows.some((row) =>
    row.deps.some((id) => !selected.has(id) && !pinned.has(id)),
  );

  async function submit(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }
  function edit(next: CardV1[]) {
    return submit(() => {
      setPins([]);
      return replace(next);
    });
  }
  function move(from: number, to?: number) {
    if (to === undefined || from === to || to < 0 || to >= ordered.length)
      return;
    const next = ordered.slice();
    next.splice(to, 0, ...next.splice(from, 1));
    void edit(next);
  }
  function destination(e: React.PointerEvent) {
    const row = document
      .elementFromPoint(e.clientX, e.clientY)
      ?.closest<HTMLElement>("[data-queued]");
    if (row && dialog.current?.contains(row))
      return Number(row.dataset.position);
  }

  return (
    <dialog
      ref={dialog}
      className="task-queue"
      aria-label="Queue preview"
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="queue-bar dialog-header">
        <h2 className="dialog-title">Queue preview</h2>
        {goalCount > 0 && (
          <span className="queue-warning">
            {goalCount} local Codex {goalCount === 1 ? "goal" : "goals"}
          </span>
        )}
        <button
          className="dialog-close"
          disabled={busy}
          onClick={close}
          aria-label="Close preview"
          aria-keyshortcuts="Escape"
        >
          Close <kbd>Esc</kbd>
        </button>
      </div>
      <ol aria-label="Selected tasks">
        {rows.map(({ card, current, stale, issue, deps }, index) => {
          const { id, revision, draft: d } = card;
          return (
            <li
              key={id}
              data-queued={id}
              data-position={index}
              className={target === index ? "queue-target" : undefined}
            >
              <div className="queue-row">
                <span
                  className="queue-grip"
                  title="Drag to reorder"
                  onPointerDown={(e) => {
                    if (!busy && e.isPrimary && e.button === 0)
                      e.currentTarget.setPointerCapture(e.pointerId);
                  }}
                  onPointerMove={(e) => {
                    if (e.currentTarget.hasPointerCapture(e.pointerId))
                      setTarget(destination(e));
                  }}
                  onPointerUp={(e) => {
                    if (e.currentTarget.hasPointerCapture(e.pointerId))
                      move(index, destination(e));
                  }}
                  onLostPointerCapture={() => setTarget(undefined)}
                >
                  ⠿ {index + 1}
                </span>
                <h3>
                  #{id} <bdi>{d.title}</bdi> <small>r{revision}</small>
                </h3>
                <button
                  disabled={busy || !index}
                  aria-label={"Move #" + id + " up"}
                  onClick={() => move(index, index - 1)}
                >
                  Up
                </button>
                <button
                  disabled={busy || index === ordered.length - 1}
                  aria-label={"Move #" + id + " down"}
                  onClick={() => move(index, index + 1)}
                >
                  Down
                </button>
                <button
                  disabled={busy}
                  aria-label={"Remove #" + id}
                  onClick={() => edit(ordered.filter((c) => c.id !== id))}
                >
                  Remove
                </button>
              </div>
              {stale && <Changes card={card} current={current} />}
              <div>
                <bdi>{d.project || "No project"}</bdi> · {d.provider} · {d.mode}{" "}
                <bdi>{d.session}</bdi>
              </div>
              {port && !fixture && d.provider === "codex" && (
                <div className="queue-warning">
                  {isGoal(d.instruction)
                    ? "Managed Codex goal · One automatic turn. Requires a complete goal and final answer. A crash or cleanup failure may leave temporary thread files."
                    : "Managed Codex · temporary thread."}{" "}
                  Read-only sandbox · prompts and named inputs go to 127.0.0.1:
                  {port}. In-sandbox reads may run. Approval requests can only
                  be declined.
                </div>
              )}
              <div className="queue-cwd">{d.cwd}</div>
              <pre aria-label="Instruction">{d.instruction}</pre>
              <div>
                Timeout {d.timeoutSeconds}s · Retries {d.retries} · Checks{" "}
                {d.checks.length
                  ? d.checks.map((check, i) => <code key={i}>{check}</code>)
                  : "none"}
              </div>
              {d.workspace !== null && <div>Workspace from #{d.workspace}</div>}
              {d.inputs.map((i) => (
                <div key={i.name}>
                  Input <code>{i.name}</code> ← #{i.source}.
                  <code>{i.output}</code>
                </div>
              ))}
              {deps.map((source) => {
                const included = selected.get(source);
                const other = included ?? byId.get(source);
                const pin = pinned.get(source);
                return (
                  <div
                    key={source}
                    className={
                      included || pin ? "queue-row" : "queue-row queue-excluded"
                    }
                  >
                    <span>
                      {pin ? (
                        <strong>
                          Pinned #{source} attempt #{pin.attempt} for all
                          selected dependents
                        </strong>
                      ) : (
                        <>
                          {included
                            ? "Requires"
                            : "Blocked · Excluded prerequisite"}{" "}
                          #{source}
                        </>
                      )}{" "}
                      {other && (
                        <bdi>
                          {other.draft.project} · {other.draft.title} r
                          {other.revision}
                        </bdi>
                      )}
                    </span>
                    {pin ? (
                      <button
                        disabled={busy}
                        onClick={() =>
                          setPins(pins.filter((p) => p.source !== source))
                        }
                      >
                        Undo reuse #{source}
                      </button>
                    ) : (
                      !included &&
                      other &&
                      !stale && (
                        <>
                          <button
                            disabled={busy}
                            onClick={() => edit([...ordered, other])}
                          >
                            Include #{source}
                          </button>
                          {reusable
                            .filter(
                              (candidate) =>
                                candidate.source === source &&
                                candidate.revision === other.revision,
                            )
                            .map((candidate) => (
                              <button
                                key={candidate.attempt}
                                disabled={busy}
                                onClick={() => setPins([...pins, candidate])}
                              >
                                Reuse #{source} attempt #{candidate.attempt}
                              </button>
                            ))}
                        </>
                      )
                    )}
                  </div>
                );
              })}
              {issue && <div className="queue-warning">{issue}</div>}
            </li>
          );
        })}
      </ol>
      {!rows.length && (
        <p>Select tasks on the board and choose Add to queue.</p>
      )}
      <div className="night-limits">
        <label>
          Attempt limit
          <input
            type="number"
            disabled={busy}
            min={1}
            max={10000}
            value={max}
            onChange={(e) => setMax(e.target.value)}
          />
        </label>
        <label>
          Stop launching at
          <input
            ref={cutoff}
            type="datetime-local"
            step="1"
            disabled={busy}
            value={deadline}
            onChange={(e) => setDeadline(e.target.value)}
          />
        </label>
        <label>
          <input
            type="checkbox"
            disabled={busy}
            checked={awake}
            onChange={(e) => setAwake(e.target.checked)}
          />
          Prevent system sleep
        </label>
        <small>
          Local time · Limits include retries. Running commands can finish. The
          display may sleep.
        </small>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="queue-bar">
        <div className="queue-note">
          {fixture && <strong>Offline provider simulation. </strong>}Shell
          commands run locally. Order breaks ties among ready tasks.
          {blocked ? (
            <div className="queue-warning">
              {tooMany
                ? "Select at most eight managed Codex tasks."
                : "Resolve changed or unsupported tasks before starting."}
            </div>
          ) : (
            waiting && (
              <div className="queue-warning">
                Tasks stay blocked for each excluded prerequisite without a
                pinned result.
              </div>
            )
          )}
        </div>
        <label>
          Concurrency{" "}
          <select
            value={limit}
            disabled={busy}
            onChange={(e) => setLimit(Number(e.target.value))}
          >
            {[1, 2, 3, 4].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <button
          className="queue-start"
          type="button"
          disabled={busy || blocked || !rows.length}
          onClick={() =>
            submit(async () => {
              const input = cutoff.current!;
              if (!input.validity.valid || input.value !== deadline)
                throw Error("Complete the stop time or clear it.");
              const stamp = deadline ? new Date(deadline).getTime() : null;
              if (stamp !== null && Number.isFinite(stamp)) {
                const local = new Date(
                  stamp - new Date(stamp).getTimezoneOffset() * 60000,
                );
                if (!local.toISOString().startsWith(deadline))
                  throw Error("This local time does not exist.");
              }
              if (
                stamp !== null &&
                (!Number.isFinite(stamp) || stamp <= Date.now())
              )
                throw Error("Choose a future local time.");
              if (!Number.isInteger(+max) || +max < 1 || +max > 10000)
                throw Error("Enter an attempt limit between 1 and 10000.");
              await start(
                limit,
                {
                  deadline: stamp?.toString() ?? null,
                  maxAttempts: +max,
                  awake,
                },
                pins,
              );
            })
          }
        >
          Start selected ({rows.length})
        </button>
      </div>
    </dialog>
  );
}
