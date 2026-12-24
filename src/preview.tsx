import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Markdown } from "./markdown";
import { tidy } from "./preview-text";
import "./preview.css";

export type PreviewSource = {
  text: string;
  /** Where the text came from, shown beside the title. */
  origin: "Selection" | "Screen";
};

// Terminal text shown as a document: headings, lists, tables and code blocks
// with a Copy button each.
export function Preview({
  source,
  onLink,
  onClose,
}: {
  source: PreviewSource;
  onLink?: (url: string) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const text = useMemo(() => tidy(source.text), [source.text]);
  const [copied, setCopied] = useState<"" | "Copied" | "Copy failed">("");
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    body.current?.focus();
    return () => element.close();
  }, []);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(""), 1600);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <dialog
      ref={dialog}
      className="preview"
      aria-labelledby="preview-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <header>
        <h2 id="preview-title">
          Preview <small>{source.origin}</small>
        </h2>
        <div>
          <button
            type="button"
            disabled={!text}
            aria-live="polite"
            onClick={() =>
              navigator.clipboard.writeText(text).then(
                () => setCopied("Copied"),
                () => setCopied("Copy failed"),
              )
            }
          >
            {copied || "Copy Markdown"}
          </button>
          <button type="button" onClick={onClose} aria-keyshortcuts="Escape">
            Close <kbd>Esc</kbd>
          </button>
        </div>
      </header>
      <div
        ref={body}
        className="preview-body"
        role="region"
        aria-label="Preview content"
        tabIndex={0}
      >
        {text ? (
          <Markdown source={text} onLink={onLink} />
        ) : (
          <p className="preview-empty">
            Nothing to preview. Select text in the terminal first.
          </p>
        )}
      </div>
    </dialog>
  );
}
