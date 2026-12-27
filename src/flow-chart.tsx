import { memo } from "react";
import { AgentLogo, hasLogo } from "./agent-logos";
import { phaseWord, stateWord, type Flow, type Phase, type Step } from "./flow";

// The page places each task itself, so there is nothing to arrange.
const WIDTH = 240;
const HEIGHT = 68;
const ACROSS = 60;
const DOWN = 18;
type Place = Flow["places"][number];
/** How far a line stays from a card that it goes around. */
const CLEAR = 7;
const left = (column: number) => column * (WIDTH + ACROSS);
const top = (row: number) => row * (HEIGHT + DOWN);
const middle = (row: number) => top(row) + HEIGHT / 2;

/** The line from one task to a later one. It goes around the cards of the
 * columns that it passes, so it never seems to join a task between them. */
function route(places: Place[], a: Place, b: Place) {
  let x = left(a.column) + WIDTH;
  let y = middle(a.row);
  let path = `M${x} ${y}`;
  const curve = (toX: number, toY: number) => {
    const bend = ACROSS / 2;
    path += `C${x + bend} ${y} ${toX - bend} ${toY} ${toX} ${toY}`;
    [x, y] = [toX, toY];
  };
  const end = middle(b.row);
  for (let column = a.column + 1; column < b.column; column++) {
    const cards = places.filter((p) => p.column === column);
    const free = (at: number) =>
      cards.every((p) => Math.abs(middle(p.row) - at) >= HEIGHT / 2 + CLEAR);
    const far = (at: number) => Math.abs(at - y) + Math.abs(at - end);
    // Straight on where there is room, or else above or below a card.
    const [best] = [
      end,
      y,
      ...cards.flatMap((p) => [
        top(p.row) - CLEAR,
        top(p.row) + HEIGHT + CLEAR,
      ]),
    ]
      .filter(free)
      .sort((one, other) => far(one) - far(other));
    curve(left(column), best);
    x += WIDTH;
    path += `H${x}`;
  }
  curve(left(b.column), end);
  return path;
}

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
  selected,
  select,
  add,
}: {
  step: Step;
  selected: boolean;
  select: (id: number) => void;
  add: (after: number) => void;
}) {
  const { card, phase, line, fresh, stopped } = step;
  const { title, provider } = card.draft;
  return (
    <>
      <button
        className="step-card"
        aria-label={`${title}, ${stateWord(step).toLowerCase()}`}
        aria-description={line}
        aria-pressed={selected}
        onClick={() => select(card.id)}
      >
        <PhaseIcon phase={phase} fresh={fresh} stopped={stopped} />
        <strong dir="auto">{title}</strong>
        <AgentMark provider={provider} />
        <span className="step-line" dir="auto">
          {fresh && <b>New</b>}
          {fresh && line !== phaseWord.done && " · "}
          {!(fresh && line === phaseWord.done) && line}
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
  selected,
  select,
  add,
}: {
  flow: Flow;
  all: Map<number, Step>;
  selected?: number;
  select: (id: number) => void;
  add: (after: number) => void;
}) {
  const places = new Map(flow.places.map((place) => [place.id, place]));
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
                d={route(flow.places, a, b)}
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
