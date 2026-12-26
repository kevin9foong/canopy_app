import { useLayoutEffect, useRef } from "react";
import type { AttemptV1 } from "./progress-api";
import "./details.css";

type Props = {
  title: string;
  history: AttemptV1[];
  close: () => void;
  terminal: () => void;
};

function timestamp(value: string) {
  if (!value) return "—";
  const date = new Date(Number(value));
  if (!Number.isFinite(date.getTime())) return value;
  const iso = date.toISOString();
  return (
    <time dateTime={iso}>{iso.replace("T", " ").replace("Z", " UTC")}</time>
  );
}

function Records({ label, rows }: { label: string; rows: string[] }) {
  if (!rows.length) return null;
  return (
    <>
      <h4>{label}</h4>
      <ul>
        {rows.map((row, index) => (
          <li key={index}>{row}</li>
        ))}
      </ul>
    </>
  );
}

function Attempt({ item }: { item: AttemptV1 }) {
  return (
    <article data-attempt={item.id}>
      <div className="attempt-heading">
        <h3>Attempt #{item.id}</h3>
        <span>
          Run #{item.run} · Revision {item.revision}
        </span>
        <strong role="status">{item.status}</strong>
      </div>
      <dl>
        <dt>Session</dt>
        <dd>{item.session || "—"}</dd>
        <dt>Turn</dt>
        <dd>{item.turn || "—"}</dd>
        <dt>Started</dt>
        <dd>{timestamp(item.started)}</dd>
        <dt>Finished</dt>
        <dd>{timestamp(item.finished)}</dd>
      </dl>
      <Records label="Evidence" rows={item.evidence} />
      <Records label="Checks" rows={item.checks} />
      <Records label="Inputs" rows={item.inputs} />
      {item.outputs.length > 0 && <h4>Outputs</h4>}
      {item.outputs.map(({ name, text }, index) => (
        <div key={index}>
          <bdi>{name}</bdi>
          <pre aria-label={name}>{text}</pre>
        </div>
      ))}
      <Records label="Artifacts" rows={item.artifacts} />
    </article>
  );
}

export function Details({ title, history, close, terminal }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="task-evidence"
      aria-label="Task evidence"
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <div className="evidence-bar dialog-header">
        <h2 className="dialog-title">Task evidence</h2>
        <button
          className="dialog-close"
          onClick={close}
          aria-label="Close details"
          aria-keyshortcuts="Escape"
        >
          Close <kbd>Esc</kbd>
        </button>
      </div>
      <div className="attempts" tabIndex={0}>
        <h2 dir="auto">{title}</h2>
        {history.length === 20 && <p>Showing the 20 most recent attempts.</p>}
        {!history.length && <p>No attempts recorded.</p>}
        {[...history]
          .sort((a, b) => b.id - a.id)
          .map((item) => (
            <Attempt key={item.id} item={item} />
          ))}
      </div>
      <div className="evidence-bar">
        <span>
          Managed execution · Terminal opens your separate interactive shell.
        </span>
        <button onClick={terminal}>Terminal</button>
      </div>
    </dialog>
  );
}
