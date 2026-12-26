import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CardV1 } from "./board-api";
import { neighborhood, type Link } from "./dependencies";
import "./dependency-graph.css";

function Summary({ card }: { card: CardV1 }) {
  return (
    <>
      <span className="graph-meta">
        <span>#{card.id}</span>
        <bdi>{card.draft.project || "No project"}</bdi>
      </span>
      <strong dir="auto">{card.draft.title}</strong>
      <span className="graph-state">
        {card.state} · {card.draft.provider}
      </span>
    </>
  );
}

function Branch({
  title,
  links,
  visit,
}: {
  title: string;
  links: Link[];
  visit: (id: number) => void;
}) {
  return (
    <section aria-label={title} className="graph-branch">
      <h3>
        {title} <span>{links.length}</span>
      </h3>
      {links.length === 0 ? (
        <p>None</p>
      ) : (
        <ul>
          {links.map(({ id, card, labels }) => {
            const edge = (
              <span className="graph-edge">
                {labels.map((label) => (
                  <bdi key={label}>{label}</bdi>
                ))}
              </span>
            );
            return (
              <li key={id}>
                {card ? (
                  <button
                    aria-label={"Explore #" + id}
                    aria-describedby={"link-" + title + "-" + id}
                    onClick={() => visit(id)}
                  >
                    <span id={"link-" + title + "-" + id}>
                      <Summary card={card} />
                      {edge}
                    </span>
                  </button>
                ) : (
                  <div className="graph-missing">
                    #{id} · Unavailable{edge}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

// An open snapshot is read-only. Polling the board must not move the user's
// focus, change links under the cursor, or issue any queue requests.
export const DependencyGraph = memo(function DependencyGraph({
  cards,
  start,
  close,
}: {
  cards: CardV1[];
  start: number;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLSelectElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [history, setHistory] = useState([start]);
  const id = history[history.length - 1];
  const current = cards.find((c) => c.id === id)!;
  const { incoming, outgoing } = useMemo(
    () => neighborhood(cards, id),
    [cards, id],
  );
  const visit = (next: number) => {
    if (next !== id) setHistory((previous) => [...previous.slice(-99), next]);
  };
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useLayoutEffect(() => {
    if (document.activeElement !== picker.current)
      heading.current?.focus({ preventScroll: true });
  }, [id]);
  return (
    <dialog
      className="dependency-graph"
      ref={dialog}
      aria-label="Dependency graph"
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header className="dialog-header">
        <h2 className="dialog-title">Dependency graph</h2>
        <button
          className="dialog-close"
          onClick={close}
          aria-label="Close graph"
          aria-keyshortcuts="Escape"
        >
          Close <kbd>Esc</kbd>
        </button>
      </header>
      <div className="graph-nav">
        <button
          disabled={history.length === 1}
          onClick={() => setHistory((h) => h.slice(0, -1))}
        >
          ← Back
        </button>
        <select
          ref={picker}
          aria-label="Explore task"
          value={id}
          onChange={(e) => visit(Number(e.target.value))}
        >
          {cards.map((c) => (
            <option key={c.id} value={c.id}>
              #{c.id} · {c.draft.title}
            </option>
          ))}
        </select>
      </div>
      <div key={id} className="graph-flow">
        <Branch title="Prerequisites" links={incoming} visit={visit} />
        <section className="graph-center">
          <h3
            ref={heading}
            tabIndex={-1}
            aria-label={"Current task #" + id + " " + current.draft.title}
          >
            Current task
          </h3>
          <div data-graph-current="">
            <Summary card={current} />
            {current.reason && <p dir="auto">{current.reason}</p>}
          </div>
        </section>
        <Branch title="Dependents" links={outgoing} visit={visit} />
      </div>
      <p className="graph-note">
        All projects · Snapshot when opened. Exploring tasks leaves the queue
        unchanged.
      </p>
    </dialog>
  );
});
