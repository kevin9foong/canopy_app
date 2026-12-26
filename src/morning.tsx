import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CardV1 } from "./board-api";
import type {
  ActivityV1,
  AttemptV1,
  ProgressActionV1,
  ProgressV1,
} from "./progress-api";
import "./details.css";
import "./morning.css";

type Props = {
  lost: boolean;
  cards: CardV1[];
  activity: ActivityV1[];
  request: (action: ProgressActionV1) => Promise<ProgressV1>;
  close: () => void;
  open: (card: CardV1) => void;
};

const pageSize = 10;
const labels = ["Needs attention", "In progress", "Completed", "Cancelled"];

function group(status: string) {
  if (status === "queued" || status === "running") return 1;
  if (status === "done") return 2;
  if (status === "cancelled") return 3;
  return 0;
}

function Result({
  item,
  request,
}: {
  item: ActivityV1;
  request: Props["request"];
}) {
  const { id, attempt, revision, status } = item;
  const run = item.runs.at(-1);
  const [result, setResult] = useState<AttemptV1 | null>();
  useEffect(() => {
    let active = true;
    request({ kind: "details", id }).then(
      ({ history }) => {
        const match = history.find(
          (r) =>
            r.id === attempt &&
            r.revision === revision &&
            r.run === run &&
            r.status === status,
        );
        if (active) setResult(match ?? null);
      },
      () => {
        if (active) setResult(null);
      },
    );
    return () => {
      active = false;
    };
  }, [request, id, attempt, revision, run, status]);

  if (result === undefined) return <p>Loading result…</p>;
  if (!result) return <p>Result unavailable. Open evidence for details.</p>;
  const { checks, artifacts, outputs, finished, started } = result;
  const date = new Date(Number(finished || started));
  return (
    <>
      {(finished || started) && Number.isFinite(date.getTime()) && (
        <p>
          {finished ? "Finished" : "Started"} {date.toLocaleString()}
        </p>
      )}
      {checks.length > 0 && (
        <p>
          Checks · <bdi>{checks.join(" · ")}</bdi>
        </p>
      )}
      {artifacts.length > 0 && (
        <p>
          Artifacts · <bdi>{artifacts.join(" · ")}</bdi>
        </p>
      )}
      {outputs.length > 0 && <h4>Outputs</h4>}
      {outputs.map(({ name, text }, index) => (
        <div key={index}>
          <bdi>{name}</bdi>
          <pre aria-label={name}>
            {text.length > 240 ? text.slice(0, 240) + "…" : text}
          </pre>
        </div>
      ))}
    </>
  );
}

export function Morning({
  lost,
  cards,
  activity,
  request,
  close,
  open,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(0);
  const pages = Math.ceil(activity.length / pageSize);
  const current = Math.min(page, Math.max(0, pages - 1));
  const start = current * pageSize;
  const tasks = new Map(cards.map((card) => [card.id, card]));
  const groups = labels.map(() => [] as ActivityV1[]);
  for (const item of activity) {
    const card = tasks.get(item.id);
    groups[card?.revision === item.revision ? group(item.status) : 0].push(
      item,
    );
  }
  const visible = new Set(groups.flat().slice(start, start + pageSize));
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useLayoutEffect(() => {
    body.current!.scrollTop = 0;
  }, [current]);

  return (
    <dialog
      ref={dialog}
      className="task-evidence morning"
      aria-label="Morning report"
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <div className="evidence-bar dialog-header">
        <h2 className="dialog-title">Morning report</h2>
        <button
          className="dialog-close"
          onClick={close}
          aria-label="Close report"
          aria-keyshortcuts="Escape"
        >
          Close <kbd>Esc</kbd>
        </button>
      </div>
      <div className="attempts" tabIndex={0} ref={body}>
        {lost && (
          <p role="alert">
            Live updates unavailable. Showing the last known results.
          </p>
        )}
        <p>Latest selection per task across all runs · Local times</p>
        {!activity.length ? (
          <p>No tasks selected for a run yet.</p>
        ) : (
          <ul className="morning-counts">
            {labels.map((label, i) => (
              <li key={label}>
                <strong>{groups[i].length}</strong> {label}
              </li>
            ))}
          </ul>
        )}
        {groups.map((items, i) => {
          const rows = items.filter((item) => visible.has(item));
          if (!rows.length) return null;
          return (
            <section key={i}>
              <h2>{labels[i]}</h2>
              {rows.map((item) => {
                const { id, revision, status, reason, attempt, runs } = item;
                const card = tasks.get(id);
                const message = reason.replace(
                  `Run #${runs.at(-1)} · Attempt #${attempt} · `,
                  "",
                );
                return (
                  <article key={id} data-report-task={id} data-status={status}>
                    <div className="attempt-heading">
                      <h3>
                        #{id}{" "}
                        <bdi>{card?.draft.title ?? "Task unavailable"}</bdi>
                      </h3>
                      {card && attempt !== null && (
                        <button onClick={() => open(card)}>
                          Evidence #{id}
                        </button>
                      )}
                    </div>
                    <p>
                      <strong>{status}</strong> · Run #{runs.at(-1)} · Revision{" "}
                      {revision}
                      {attempt !== null && <> · Attempt #{attempt}</>}
                    </p>
                    {card && card.revision !== revision && (
                      <p>
                        Revision changed · Current title shown for revision{" "}
                        {card.revision}. Review before selecting again.
                      </p>
                    )}
                    {message && message !== status && <p>{message}</p>}
                    {attempt === null && <p>No attempt for this selection.</p>}
                    {attempt !== null && (
                      <Result
                        key={attempt + status}
                        item={item}
                        request={request}
                      />
                    )}
                  </article>
                );
              })}
            </section>
          );
        })}
      </div>
      {pages > 1 && (
        <div className="evidence-bar">
          <span>
            Page {current + 1} of {pages}
          </span>
          <button disabled={!current} onClick={() => setPage(current - 1)}>
            Previous
          </button>
          <button
            disabled={current + 1 >= pages}
            onClick={() => setPage(current + 1)}
          >
            Next
          </button>
        </div>
      )}
    </dialog>
  );
}
