import { memo } from "react";
import { AgentLogo, hasLogo } from "./agent-logos";
import { phaseWord, stateWord, type Flow, type Phase, type Step } from "./flow";

// The page places each task itself, so there is nothing to arrange.
const WIDTH = 240;
const HEIGHT = 68;
const ACROSS = 60;
const DOWN = 18;

/** A filled circle asks a person to look. The others only inform. */
export function PhaseIcon({
  phase,
  fresh,
  stopped,
}: {
  phase: Phase;
  fresh?: boolean;
  stopped?: boolean;
}) {
  return (
    <svg
      className="phase"
      data-phase={phase}
      viewBox="0 0 16 16"
      aria-hidden="true"
    >
      {phase === "needs" ? (
        <>
          <circle cx="8" cy="8" r="7" className="phase-fill" />
          <path d="M8 4.4v4.4M8 11.4v.1" className="phase-mark" />
        </>
      ) : fresh ? (
        <>
          <circle cx="8" cy="8" r="7" className="phase-fill" />
          <path d="m5.1 8.2 2 2 3.8-4.2" className="phase-mark" />
        </>
      ) : phase === "done" ? (
        <>
          <circle cx="8" cy="8" r="6.25" />
          <path d="m5.3 8.2 1.9 1.9 3.6-4" />
        </>
      ) : phase === "running" ? (
        <>
          <circle cx="8" cy="8" r="6.25" opacity="0.3" />
          <path d="M8 1.75A6.25 6.25 0 0 1 14.25 8" className="phase-turn" />
        </>
      ) : phase === "next" ? (
        <>
          <circle cx="8" cy="8" r="6.25" />
          <path d="M8 4.8V8l2.1 1.5" />
        </>
      ) : stopped ? (
        <>
          <circle cx="8" cy="8" r="6.25" />
          <path d="M5.75 5.75h4.5v4.5h-4.5z" className="phase-fill" />
        </>
      ) : (
        <circle cx="8" cy="8" r="6.25" strokeDasharray="2.4 2.5" />
      )}
    </svg>
  );
}

export function AgentMark({ provider }: { provider: string }) {
  return hasLogo(provider) ? (
    <AgentLogo agent={provider} />
  ) : (
    <svg className="agent-logo" data-agent="shell" viewBox="0 0 16 16">
      <path d="m3 4.5 3.5 3.5L3 11.5M8.5 12H13" aria-hidden="true" />
    </svg>
  );
}

function StepCard({
  step,
  name,
  folder,
  follows,
  selected,
  select,
  add,
}: {
  step: Step;
  name: string;
  folder?: string;
  /** What the narrow layout says above the card. */
  follows: string;
  selected: boolean;
  select: (id: number) => void;
  add: (after: number) => void;
}) {
  const { card, phase, line, fresh, stopped } = step;
  const { title, provider, cwd } = card.draft;
  return (
    <>
      <button
        className="step-card"
        aria-label={`${title}, ${stateWord(step).toLowerCase()}`}
        aria-description={folder ? `${line}. In ${folder}` : line}
        title={[title, line, folder && cwd].filter(Boolean).join("\n")}
        aria-pressed={selected}
        onClick={() => select(card.id)}
      >
        <PhaseIcon phase={phase} fresh={fresh} stopped={stopped} />
        <strong dir="auto">{name}</strong>
        {/* The list of a narrow window has room for all of it. */}
        {name !== title && (
          <strong className="step-full" dir="auto">
            {title}
          </strong>
        )}
        <AgentMark provider={provider} />
        <span className="step-foot">
          <span
            className="step-line"
            dir="auto"
            data-repeats={line === follows || undefined}
          >
            {fresh && <b>New</b>}
            {fresh && line !== phaseWord.done && " · "}
            {!(fresh && line === phaseWord.done) && line}
          </span>
          {folder && (
            <span className="step-folder" dir="auto">
              {folder}
            </span>
          )}
        </span>
      </button>
      <button
        className="step-add"
        aria-label={"Add a task after " + title}
        title="Add a task after this one"
        onClick={() => add(card.id)}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M8 4v8M4 8h8" />
        </svg>
      </button>
    </>
  );
}

export const FlowChart = memo(function FlowChart({
  flow,
  all,
  names,
  folders,
  selected,
  select,
  add,
}: {
  flow: Flow;
  all: Map<number, Step>;
  /** What a card calls the task of each name. */
  names: Map<string, string>;
  /** The short name of the folder of each task, when they use several. */
  folders: Map<number, string>;
  selected?: number;
  select: (id: number) => void;
  add: (after: number) => void;
}) {
  const places = new Map(flow.places.map((place) => [place.id, place]));
  const left = (column: number) => column * (WIDTH + ACROSS);
  const top = (row: number) => row * (HEIGHT + DOWN);
  const sources = new Set(flow.edges.map(([from]) => from));
  return (
    <div className="flow-scroll">
      <ol
        className="flow"
        style={{
          // Room for the button after the last task.
          width: left(flow.columns - 1) + WIDTH + 44,
          height: top(flow.rows - 1) + HEIGHT,
        }}
      >
        <svg
          className="flow-lines"
          width={left(flow.columns - 1) + WIDTH}
          height={top(flow.rows - 1) + HEIGHT}
          aria-hidden="true"
        >
          {flow.edges.map(([from, to]) => {
            const a = places.get(from)!;
            const b = places.get(to)!;
            const x1 = left(a.column) + WIDTH;
            const y1 = top(a.row) + HEIGHT / 2;
            const x2 = left(b.column);
            const y2 = top(b.row) + HEIGHT / 2;
            const bend = ACROSS / 2;
            const done = all.get(from)?.phase === "done";
            return (
              <path
                key={from + "-" + to}
                data-state={
                  done && all.get(to)?.phase === "running"
                    ? "moving"
                    : done
                      ? "done"
                      : undefined
                }
                d={`M${x1} ${y1}C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`}
              />
            );
          })}
        </svg>
        {flow.places.map(({ id, column, row }) => {
          const step = all.get(id)!;
          const after = flow.edges
            .filter(([, to]) => to === id)
            .map(([from]) => all.get(from)!.card.draft.title);
          return (
            <li
              key={id}
              className="step"
              data-task={id}
              data-status={step.activity?.status ?? "idle"}
              data-phase={step.phase}
              data-last={sources.has(id) ? undefined : ""}
              style={{
                left: left(column),
                top: top(row),
                width: WIDTH,
                height: HEIGHT,
              }}
            >
              {after.length > 0 && (
                <p className="step-after">After {after.join(" and ")}</p>
              )}
              <StepCard
                step={step}
                name={names.get(step.card.draft.title)!}
                folder={folders.get(id)}
                follows={`After “${after.join(" and ")}”`}
                selected={selected === id}
                select={select}
                add={add}
              />
            </li>
          );
        })}
      </ol>
    </div>
  );
});
