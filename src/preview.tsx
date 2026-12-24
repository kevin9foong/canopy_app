import { useLayoutEffect, useMemo, useRef } from "react";
import { CopyButton } from "./copy-button";
import { Diagram } from "./diagram";
import { Markdown } from "./markdown";
import { fenceDiagrams, isDiagram, tidy } from "./preview-text";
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
  // A selection that is only a diagram needs no Markdown around it.
  const diagram = isDiagram(text);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    body.current?.focus();
    return () => element.close();
  }, []);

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
          <CopyButton
            label={diagram ? "Copy source" : "Copy Markdown"}
            text={text}
          />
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
        {diagram ? (
          <Diagram source={text} bare />
        ) : text ? (
          <Markdown source={fenceDiagrams(text)} onLink={onLink} />
        ) : (
          <p className="preview-empty">
            Nothing to preview. Select text in the terminal first.
          </p>
        )}
      </div>
    </dialog>
  );
}
