import type { Ref } from "react";

/** The field and the buttons of Find, over a terminal or a document. */
export function FindBar({
  label,
  hint,
  field,
  hidden,
  result,
  previous,
  next,
  step,
  close,
}: {
  label: string;
  /** What the keys do in the field. */
  hint: string;
  field: Ref<HTMLInputElement>;
  hidden: boolean;
  /** Which match is the current one, and how many there are. */
  result: string;
  /** The key of each button. */
  previous: string;
  next: string;
  step: (by: -1 | 1) => void;
  close: () => void;
}) {
  // Only a count has a match to go to. A disabled button would let a press
  // take the keys from the field, so these say it and do nothing.
  const none = !/^\d/.test(result) || undefined;
  return (
    <div
      className="terminal-find"
      hidden={hidden}
      // A click on a button must not take the keys from the field: the
      // bar closes when the field loses them.
      onMouseDown={(event) => {
        if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
      }}
    >
      <input
        ref={field}
        aria-label={label}
        placeholder="Find"
        title={hint}
        autoComplete="off"
        spellCheck={false}
      />
      <span aria-live="polite">{result}</span>
      <button
        type="button"
        tabIndex={-1}
        aria-label="Previous match"
        title={"Previous match (" + previous + ")"}
        aria-disabled={none}
        onClick={() => none || step(-1)}
      >
        <svg aria-hidden="true" viewBox="0 0 16 16">
          <path d="m4 10 4-4 4 4" />
        </svg>
      </button>
      <button
        type="button"
        tabIndex={-1}
        aria-label="Next match"
        title={"Next match (" + next + ")"}
        aria-disabled={none}
        onClick={() => none || step(1)}
      >
        <svg aria-hidden="true" viewBox="0 0 16 16">
          <path d="m4 6 4 4 4-4" />
        </svg>
      </button>
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close find"
        title="Close (Esc)"
        onClick={close}
      >
        <svg aria-hidden="true" viewBox="0 0 16 16">
          <path d="m4.5 4.5 7 7m0-7-7 7" />
        </svg>
      </button>
    </div>
  );
}
