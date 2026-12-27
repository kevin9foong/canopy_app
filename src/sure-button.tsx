import { useState } from "react";

/** What it does cannot be undone, so it takes two presses. With nothing to
 * lose, one is enough. */
export function SureButton({
  label,
  sureLabel,
  disabled,
  loses = () => true,
  act,
}: {
  label: string;
  sureLabel: string;
  disabled?: boolean;
  loses?: () => boolean;
  act: () => void;
}) {
  const [sure, setSure] = useState(false);
  return (
    <button
      type="button"
      className={sure ? "danger" : undefined}
      disabled={disabled}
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
      {sure ? sureLabel : label}
    </button>
  );
}
