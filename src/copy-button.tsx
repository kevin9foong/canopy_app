import { useEffect, useRef, useState } from "react";

// A button that copies and says so for a moment.
export function CopyButton({
  label,
  text,
  copy = () => navigator.clipboard.writeText(text),
}: {
  label: string;
  text: string;
  /** How to copy. The default copies the text. */
  copy?: () => Promise<void>;
}) {
  const [state, setState] = useState<"" | "Copied" | "Copy failed">("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const show = (next: "Copied" | "Copy failed") => {
    setState(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState(""), 1600);
  };
  return (
    <button
      type="button"
      disabled={!text}
      aria-live="polite"
      onClick={() =>
        copy().then(
          () => show("Copied"),
          () => show("Copy failed"),
        )
      }
    >
      {state || label}
    </button>
  );
}
