import { useId, useState } from "react";

/** What it does cannot be undone, so it takes two presses. With nothing to
 * lose, one is enough. With a `note` it keeps its label, and so its size and
 * its place. The note under it then says what the second press does. */
export function SureButton({
  label,
  sureLabel,
  note,
  disabled,
  loses = () => true,
  act,
}: {
  label: string;
  sureLabel: string;
  note?: string;
  disabled?: boolean;
  loses?: () => boolean;
  act: () => void;
}) {
  const [sure, setSure] = useState(false);
  const id = useId();
  const told = sure && !!note;
  const button = (
    <button
      type="button"
      className={sure ? "danger" : undefined}
      disabled={disabled}
      aria-label={told ? sureLabel : undefined}
      aria-describedby={told ? id : undefined}
      onBlur={() => setSure(false)}
      // WebKit does not focus a pressed button, and takes the focus from one
      // that has it. So a press leaves the focus alone, and a click sets it.
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        // A double-click is one press.
        if (event.detail > 1) return;
        if (sure || !loses()) return act();
        event.currentTarget.focus();
        setSure(true);
      }}
    >
      {sure && !note ? sureLabel : label}
    </button>
  );
  return (
    <>
      {button}
      {told && (
        <p id={id} className="sure-note">
          {note}
        </p>
      )}
    </>
  );
}
