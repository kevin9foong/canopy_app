import {
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from "react";

/** What it does cannot be undone, so it takes two presses. With nothing to
 * lose, one is enough. With a `note` it keeps its label, and so its size and
 * its place. The note under it then says what the second press does. Escape takes
 * the first press back, and so does anything else that a person does. */
export function SureButton({
  label,
  sureLabel,
  note,
  loses = () => true,
  act,
  ...rest
}: {
  label: ReactNode;
  sureLabel: string;
  note?: string;
  loses?: () => boolean;
  act: () => void;
} & Pick<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "disabled" | "title" | "aria-disabled" | "aria-keyshortcuts"
>) {
  const [sure, setSure] = useState(false);
  const id = useId();
  const told = sure && !!note;
  const node = useRef<HTMLButtonElement>(null);
  // A dialog that closes hides the button, and a hidden one gets no blur.
  useEffect(() => {
    const dialog = sure && node.current!.closest("dialog");
    if (!dialog) return;
    const reset = () => setSure(false);
    dialog.addEventListener("close", reset);
    return () => dialog.removeEventListener("close", reset);
  }, [sure]);
  const button = (
    <button
      {...rest}
      ref={node}
      type="button"
      className={sure ? "danger" : undefined}
      aria-label={told ? sureLabel : undefined}
      aria-describedby={told ? id : undefined}
      onBlur={() => setSure(false)}
      onKeyDown={(event) => {
        // A key that a person holds is one press too.
        if (event.repeat && event.key === "Enter") event.preventDefault();
        if (event.key !== "Escape" || !sure) return;
        // The panel and the page stay open.
        event.preventDefault();
        event.stopPropagation();
        setSure(false);
      }}
      // WebKit does not focus a pressed button, and takes the focus from one
      // that has it. So a press leaves the focus alone, and a click sets it.
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        // A double-click is one press.
        if (event.detail > 1 || rest["aria-disabled"]) return;
        if (sure || !loses()) {
          setSure(false);
          return act();
        }
        // The person sees the button. The form over its bar must not scroll.
        event.currentTarget.focus({ preventScroll: true });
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
