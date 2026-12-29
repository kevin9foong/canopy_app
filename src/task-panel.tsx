import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { ReadTurn, TerminalDetails } from "./terminal-details";
import type { ProgressActionV1, ProgressV1, AttemptV1 } from "./progress-api";
import { hasLogo } from "./agent-logos";
import {
  before,
  clock,
  holds,
  isTerminal,
  moment,
  plain,
  reason,
  span,
  stateWord,
  type Step,
} from "./flow";
import { AgentMark, PhaseIcon } from "./flow-chart";
import { Markdown } from "./markdown";
import { Pictures } from "./picture-viewer";
import { whyTask } from "./task-failures";
import { effortName } from "./task-model";
import { Thumbnails, type TaskImages } from "./task-images";

/** What a new run does, for the buttons that start one. */
export const startsOver = (provider: string) =>
  provider === "shell"
    ? "Run the command again from the start"
    : "Start over with a fresh context";

export const agentName = (provider: string) =>
  ({ claude: "Claude Code", codex: "Codex", shell: "Command" })[provider] ??
  "Terminal";

function when(attempt: AttemptV1, now: number) {
  const started = Number(attempt.started);
  if (!attempt.finished)
    return `Started ${clock(started)} · ${span(now - started)} ago`;
  const finished = Number(attempt.finished);
  return `${span(now - finished)} ago · took ${span(finished - started)}`;
}

/** How much of a reason has room above the buttons, about four lines. */
const ROOM = 200;
/** A rest shorter than this is worth its line or two there. */
const REST = 100;

/** What a run left, without the words that the page already `said` about it.
 * When those were `cut`, it goes on from there. */
function Result({
  title,
  attempt,
  said = "",
  cut,
  open,
}: {
  title: string;
  attempt: AttemptV1;
  said?: string;
  cut?: boolean;
  open: (url: string) => void;
}) {
  const text = (name: string) =>
    attempt.outputs.find((o) => o.name === name)?.text.trim();
  const answer = text("output");
  const good = attempt.status === "done" || attempt.status === "stale";
  const error = reason(text("error") ?? "");
  const errors = text("stderr");
  const problems = [
    ...attempt.evidence.filter((line) =>
      good
        ? /^(Not allowed|Marked)/.test(line)
        : !/^stdout comparison/.test(line),
    ),
    ...attempt.checks.filter((line) => line.endsWith("· failed")),
  ]
    .map(reason)
    // The code of a process adds nothing to its own words.
    .filter((line) => line && !(/^Ended /.test(line) && (error || errors)));
  const printed = [error, errors, text("stdout")].flatMap((part) => part || []);
  const isNew = (part: string) => plain(part) !== said;
  const notes = problems.filter(isNew);
  const parts = printed
    .filter(isNew)
    .map((part) =>
      cut && part.startsWith(said)
        ? "…" + part.slice(said.length).trimStart()
        : part,
    );
  const empty = !answer && !problems.length && !printed.length;
  const nothing = attempt.status === "cancelled" ? "Stopped" : "No output";
  if (!answer && !notes.length && !parts.length && !(empty && isNew(nothing)))
    return null;
  return (
    <section aria-label={title}>
      <h3>{title}</h3>
      {notes.length > 0 && (
        <ul className="panel-notes">
          {notes.map((line) => (
            <li
              key={line}
              className={/^Marked/.test(line) ? "panel-quiet" : undefined}
            >
              {line}
            </li>
          ))}
        </ul>
      )}
      {answer && (
        <div className="panel-answer preview-body">
          <Pictures of={answer}>
            <Markdown source={answer} onLink={open} />
          </Pictures>
        </div>
      )}
      {parts.map((part, i) => (
        <pre key={i}>{part}</pre>
      ))}
      {empty && <p className="panel-quiet">{nothing}</p>}
    </section>
  );
}

/** What the agent got from the tasks before it, each on one line that opens to
 * the exact words. It says when that task has other words since. */
function Used({
  attempt,
  nameOf,
  now,
  open,
}: {
  attempt: AttemptV1;
  nameOf: (task: number) => string | undefined;
  now: number;
  open: (url: string) => void;
}) {
  return attempt.used.map(
    ({ task, title, output, finished, newer, newerOutput, text }, i) => (
      <details key={i} className="panel-used">
        <summary>
          <span dir="auto">
            Used the {output === "stdout" ? "output" : "reply"} from{" "}
            {nameOf(task) ?? title}, {moment(Number(finished), now)}
          </span>
          {newer && (
            <span className="panel-newer">
              Newer {(newerOutput ?? output) === "stdout" ? "output" : "reply"}{" "}
              at {moment(Number(newer), now)}
            </span>
          )}
        </summary>
        {output === "stdout" ? (
          <pre>{text}</pre>
        ) : (
          <div className="panel-answer preview-body">
            <Markdown source={text} onLink={open} />
          </div>
        )}
      </details>
    ),
  );
}

/** One task: what it did, what it was asked, and what a person can do now. */
export function TaskPanel({
  step,
  move,
  all,
  now,
  restarts,
  request,
  readTurn,
  readImage,
  actions,
  openTerminal,
  openLink,
  close,
}: {
  step: Step;
  /** The buttons that change the place of the task in its chain. */
  move?: ReactNode;
  all: Map<number, Step>;
  now: number;
  /** It stops now, and then runs again with the last change. */
  restarts: boolean;
  request?: (action: ProgressActionV1) => Promise<ProgressV1>;
  readTurn?: ReadTurn;
  readImage?: TaskImages["read"];
  /** The buttons, with the one for a terminal in its place. */
  actions: (terminal: ReactNode) => ReactNode;
  /** Show the terminal of this step, or go on with its session in a new one. */
  openTerminal?: () => void;
  openLink: (url: string) => void;
  close: () => void;
}) {
  const { card, phase, activity } = step;
  const open = step.terminal !== undefined;
  const { draft, id } = card;
  const agent = draft.provider === "claude" || draft.provider === "codex";
  const [turn, setTurn] = useState<TerminalDetails>();
  useLayoutEffect(() => {
    if (!readTurn) {
      setTurn(undefined);
      return;
    }
    const update = () => {
      setTurn(readTurn(agent));
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [readTurn, agent, phase]);
  const [loaded, setLoaded] = useState<{ id: number; history: AttemptV1[] }>();
  const [lost, setLost] = useState<string>();
  const [tries, setTries] = useState(0);
  // A new reply of a task before this one shows here too.
  const sources = before(draft)
    .map((source) => all.get(source)?.activity)
    .map((item) => `${item?.attempt} ${item?.status}`)
    .join();
  useEffect(() => {
    if (!request || id < 0) return;
    let live = true;
    request({ kind: "details", id }).then(
      ({ history }) => {
        if (!live) return;
        setLoaded({ id, history });
        setLost(undefined);
      },
      (reason) => live && setLost(whyTask(reason)),
    );
    return () => {
      live = false;
    };
  }, [request, id, activity?.attempt, activity?.status, sources, tries]);
  // The button that tried again goes away, and the keyboard with it.
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (tries && lost === undefined && document.activeElement === document.body)
      heading.current!.focus();
  }, [tries, lost]);
  const history = loaded?.id === id ? loaded.history : [];
  const last: AttemptV1 | undefined = history[0];
  const why = activity?.summary ?? "";
  // A run that could not start leaves nothing. The last result is then of an
  // older run, and does not have the reason.
  const unstarted =
    activity?.status === "failed" &&
    !!last?.finished &&
    last.id === activity.attempt &&
    !last.outputs.some((o) => o.text.includes(why)) &&
    !last.evidence.some((line) => line.includes(why));
  // One that waits to run again, or just started to, has no result now. The
  // person can come back to read how the last run went.
  const past =
    unstarted ||
    ((["next", "running"].includes(phase) || activity?.status === "missed") &&
      !!last?.finished);
  const latest = past ? undefined : last;
  const earlier = past ? history : history.slice(1);
  const word = stateWord(step);
  const because = plain(reason(why));
  // A whole long reason above the buttons moves them away. The result has the
  // rest of it.
  const long = phase === "needs" && !!latest && because.length > ROOM + REST;
  const start = long ? because.slice(0, ROOM).replace(/\s+\S*$/, "") : because;
  const line = unstarted
    ? `Could not start · ${because}`
    : phase === "done"
      ? word
      : long
        ? step.line.replace(because, () => start + "…")
        : step.line;
  const said = phase === "needs" ? start : word;
  const hint =
    activity?.status === "review"
      ? "Canopy cannot know how it ended. Check the folder. Then mark the task as done, or run it again."
      : because.startsWith("Not allowed")
        ? "To allow it, type /permissions in Claude Code. Then run it again."
        : phase === "running" &&
            openTerminal &&
            !open &&
            draft.provider !== "shell"
          ? "After a stop, you can continue in a terminal."
          : "";
  const after = before(draft)
    .map((source) => all.get(source)?.card.draft.title)
    .filter(Boolean);
  // Someone who comes back reads the prompt as the one that the agent has.
  const missed =
    (phase === "running" || activity?.status === "waiting") &&
    latest &&
    latest.id === activity?.attempt &&
    latest.revision < card.revision;
  // An agent that ended can go on from where it was.
  const resumes =
    last &&
    ["claude", "codex"].includes(last.provider) &&
    last.finished &&
    !/^$|^(new|terminal)\//.test(last.session);
  const asks = phase === "needs" && (id < 0 || activity?.status === "waiting");
  // The next step for work that goes on is in its terminal.
  const first = open && (id < 0 || asks || phase === "running");
  const terminal = openTerminal && (open || resumes) && (
    <button
      className={first ? "primary" : undefined}
      title={
        open
          ? undefined
          : "Go on with the conversation of this run, in a new tab"
      }
      onClick={openTerminal}
    >
      {open ? "Show terminal" : "Continue in terminal"}
    </button>
  );
  return (
    <aside className="side" aria-label={draft.title}>
      <header className="side-head">
        <h2 ref={heading} dir="auto" tabIndex={-1}>
          {draft.title}
        </h2>
        <button className="side-close" aria-label="Close task" onClick={close}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="m4 4 8 8M12 4l-8 8" />
          </svg>
        </button>
      </header>
      <div className="side-body">
        <div className="panel-top">
          <p className="panel-state" data-phase={phase} role="status">
            <PhaseIcon phase={phase} stopped={step.stopped} />
            <span>
              <strong>{word}</strong>
              {line !== word && phase !== "running" && (
                <span dir="auto"> · {line}</span>
              )}
              {latest && phase !== "next" && <small>{when(latest, now)}</small>}
              {hint && <small>{hint}</small>}
              {holds(step) && (
                <small>
                  Later tasks wait until you{" "}
                  {isTerminal(draft)
                    ? "mark it as done"
                    : activity!.attempt
                      ? "run it again or mark it as done"
                      : "run it"}
                  .
                </small>
              )}
            </span>
          </p>
          {move}
        </div>
        <div className="panel-actions">
          {first && terminal}
          {actions(!first && terminal)}
        </div>
        {/* It changes all the time, so it is not above the buttons. */}
        {phase === "running" && (
          <section className="panel-now">
            <h3>Now</h3>
            <p dir="auto">{line}</p>
          </section>
        )}
        {lost !== undefined && (
          <p role="alert" className="panel-lost">
            {`Could not load the result. ${lost}`.trim()}
            <button onClick={() => setTries(tries + 1)}>Try again</button>
          </p>
        )}
        {latest?.finished && phase !== "next" && (
          <Result
            title={latest.provider === "shell" ? "Output" : "Result"}
            attempt={latest}
            said={said}
            cut={long}
            open={openLink}
          />
        )}
        {turn?.result && !latest?.finished && (
          <section>
            <h3>
              {agent ? (phase === "running" ? "Progress" : "Result") : "Output"}
            </h3>
            {turn.cut && <p>The start of the output is no longer available.</p>}
            <pre className="panel-prompt" dir="auto">
              {turn.result}
            </pre>
          </section>
        )}
        {turn?.prompt && (
          <section>
            <h3>{agent ? "Prompt" : "Command"}</h3>
            <pre className="panel-prompt" dir="auto">
              {turn.prompt}
            </pre>
          </section>
        )}
        {!isTerminal(draft) && (
          <section>
            <h3>{draft.provider === "shell" ? "Command" : "Prompt"}</h3>
            {missed && (
              <p className="run-note">
                <strong>
                  {restarts
                    ? "This run stops now."
                    : "This run started before the last change."}
                </strong>{" "}
                {restarts
                  ? "Then the task runs again with the last change."
                  : "To use the change, stop the task and run it again, or run it again when it ends."}
              </p>
            )}
            <pre className="panel-prompt" dir="auto">
              {draft.instruction}
            </pre>
            {readImage && (
              <Thumbnails images={draft.images ?? []} read={readImage} />
            )}
            {latest && (
              <Used
                key={latest.id}
                attempt={latest}
                nameOf={(task) => all.get(task)?.card.draft.title}
                now={now}
                open={openLink}
              />
            )}
          </section>
        )}
        <dl>
          <dt>Runs with</dt>
          <dd>
            <AgentMark provider={draft.provider} /> {agentName(draft.provider)}
          </dd>
          {draft.model && (
            <>
              <dt>Model</dt>
              <dd>{draft.model}</dd>
            </>
          )}
          {draft.effort && (
            <>
              <dt>Effort</dt>
              <dd>{effortName(draft.effort)}</dd>
            </>
          )}
          <dt>Folder</dt>
          <dd>{draft.cwd || "Not set"}</dd>
          <dt>Done when</dt>
          <dd>
            {hasLogo(draft.provider)
              ? "The agent ends its turn"
              : "The command ends"}
          </dd>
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
              <Result
                key={attempt.id}
                title={when(attempt, now)}
                attempt={attempt}
                open={openLink}
              />
            ))}
          </details>
        )}
      </div>
    </aside>
  );
}
