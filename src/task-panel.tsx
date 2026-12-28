import { useEffect, useState, type ReactNode } from "react";
import type { ProgressActionV1, ProgressV1, AttemptV1 } from "./progress-api";
import {
  before,
  clock,
  holds,
  phaseWord,
  span,
  stateWord,
  type Step,
} from "./flow";
import { AgentMark, PhaseIcon } from "./flow-chart";
import { Markdown } from "./markdown";
import { Thumbnails, type TaskImages } from "./task-images";

export const agentName = (provider: string) =>
  ({ claude: "Claude Code", codex: "Codex" })[provider] ?? "Command";

function when(attempt: AttemptV1, now: number) {
  const started = Number(attempt.started);
  if (!attempt.finished) return `Started ${clock(started)}`;
  const finished = Number(attempt.finished);
  return `${span(now - finished)} ago · took ${span(finished - started)}`;
}

function Result({
  attempt,
  open,
}: {
  attempt: AttemptV1;
  open: (url: string) => void;
}) {
  const text = (name: string) =>
    attempt.outputs.find((o) => o.name === name)?.text.trim();
  const answer = text("output");
  const good = attempt.status === "done" || attempt.status === "stale";
  const problems = [
    ...attempt.evidence.filter((line) =>
      good
        ? /^(Not allowed|Marked)/.test(line)
        : !/exit=0$|^stdout comparison/.test(line),
    ),
    ...attempt.checks.filter((line) => line.endsWith("· failed")),
  ];
  const plain = [text("error"), text("stderr"), text("stdout")].filter(Boolean);
  return (
    <>
      {problems.length > 0 && (
        <ul className="panel-notes">
          {problems.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {answer && (
        <div className="panel-answer preview-body">
          <Markdown source={answer} onLink={open} />
        </div>
      )}
      {plain.map((part, i) => (
        <pre key={i}>{part}</pre>
      ))}
      {!answer && !plain.length && !problems.length && attempt.finished && (
        <p className="panel-quiet">No output</p>
      )}
    </>
  );
}

/** One task: what it did, what it was asked, and what a person can do now. */
export function TaskPanel({
  step,
  all,
  now,
  restarts,
  request,
  readImage,
  actions,
  resume,
  openLink,
  close,
}: {
  step: Step;
  all: Map<number, Step>;
  now: number;
  /** It stops now, and then runs again with the last change. */
  restarts: boolean;
  request?: (action: ProgressActionV1) => Promise<ProgressV1>;
  readImage?: TaskImages["read"];
  actions: ReactNode;
  /** Continue the session of this agent in a terminal. */
  resume?: (attempt: AttemptV1) => void;
  openLink: (url: string) => void;
  close: () => void;
}) {
  const { card, phase, line, activity } = step;
  const { draft, id } = card;
  const [loaded, setLoaded] = useState<{ id: number; history: AttemptV1[] }>();
  const [lost, setLost] = useState(false);
  useEffect(() => {
    if (!request) return;
    let live = true;
    request({ kind: "details", id }).then(
      ({ history }) => {
        if (!live) return;
        setLoaded({ id, history });
        setLost(false);
      },
      () => live && setLost(true),
    );
    return () => {
      live = false;
    };
  }, [request, id, activity?.attempt, activity?.status]);
  const history = loaded?.id === id ? loaded.history : [];
  const [latest, ...earlier] = history;
  const after = before(draft)
    .map((source) => all.get(source)?.card.draft.title)
    .filter(Boolean);
  // Someone who comes back reads the prompt as the one that the agent has.
  const missed =
    (phase === "running" || activity?.status === "waiting") &&
    latest &&
    latest.id === activity?.attempt &&
    latest.revision < card.revision;
  const session =
    latest &&
    latest.provider !== "shell" &&
    latest.finished &&
    !latest.session.startsWith("new/") &&
    latest.session;
  return (
    <aside className="side" aria-label={draft.title}>
      <header className="side-head">
        <h2 dir="auto">{draft.title}</h2>
        <button className="side-close" aria-label="Close task" onClick={close}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="m4 4 8 8M12 4l-8 8" />
          </svg>
        </button>
      </header>
      <div className="side-body">
        <p className="panel-state" data-phase={phase} role="status">
          <PhaseIcon phase={phase} stopped={step.stopped} />
          <span>
            <strong>{stateWord(step)}</strong>
            {phase === "next" || phase === "running"
              ? line !== phaseWord[phase] && <span dir="auto"> · {line}</span>
              : null}
            {latest && phase !== "next" && <small>{when(latest, now)}</small>}
            {step.line === "Out of date" && (
              <small>A task before it changed or ran again.</small>
            )}
            {holds(step) && (
              <small>
                Later tasks wait until you run it
                {activity!.attempt ? " again or mark it as done" : ""}.
              </small>
            )}
          </span>
        </p>
        <div className="panel-actions">
          {actions}
          {session && resume && (
            <button onClick={() => resume(latest)}>Open in terminal</button>
          )}
        </div>
        {lost && <p role="alert">Could not load the result.</p>}
        {latest?.finished && phase !== "next" && (
          <section
            aria-label={draft.provider === "shell" ? "Output" : "Result"}
          >
            <h3>{draft.provider === "shell" ? "Output" : "Result"}</h3>
            <Result attempt={latest} open={openLink} />
          </section>
        )}
        <section>
          <h3>{draft.provider === "shell" ? "Command" : "Prompt"}</h3>
          {missed && (
            <p className="panel-quiet">
              {restarts
                ? "This run stops now. Then the task runs again with the last change."
                : "This run started before the last change. To use the change, stop the task and run it again, or run it again when it ends."}
            </p>
          )}
          <pre className="panel-prompt" dir="auto">
            {draft.instruction}
          </pre>
          {readImage && (
            <Thumbnails images={draft.images ?? []} read={readImage} />
          )}
        </section>
        <dl>
          <dt>Runs with</dt>
          <dd>
            <AgentMark provider={draft.provider} /> {agentName(draft.provider)}
          </dd>
          <dt>Folder</dt>
          <dd>{draft.cwd || "Not set"}</dd>
          {after.length > 0 && (
            <>
              <dt>After</dt>
              <dd dir="auto">{after.join(", ")}</dd>
            </>
          )}
        </dl>
        {earlier.length > 0 && (
          <details>
            <summary>Earlier results ({earlier.length})</summary>
            {earlier.map((attempt) => (
              <section key={attempt.id}>
                <h3>{when(attempt, now)}</h3>
                <Result attempt={attempt} open={openLink} />
              </section>
            ))}
          </details>
        )}
      </div>
    </aside>
  );
}
