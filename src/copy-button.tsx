import { useEffect, useRef, useState, type RefCallback } from "react";
import { currentPlatform, matchCommand } from "./commands";
import { defaults } from "./keymap";
import { Menu, type MenuPosition } from "./pane-menu";

/** What a copy button says for a moment after a copy. */
type Said = { text: string; done: boolean };

function useCopy() {
  const [said, setSaid] = useState<Said>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const say = (next: Said) => {
    setSaid(next);
    clearTimeout(timer.current);
    // What failed stays as long as a message of the footer. A click on the
    // button tries again.
    timer.current = setTimeout(
      () => setSaid(undefined),
      next.done ? 1600 : 8000,
    );
  };
  const run = (copy: () => Promise<void>, copied = "Copied") =>
    void copy().then(
      () => say({ text: copied, done: true }),
      () => say({ text: "Not copied", done: false }),
    );
  return { said, run };
}

// Ctrl+C copies in every other app on Windows. In a terminal the program takes
// that key, and here there is no program.
const copies = (event: KeyboardEvent) =>
  matchCommand(event, currentPlatform(), defaults) === "terminal.copy" ||
  (currentPlatform() !== "mac" &&
    event.ctrlKey &&
    !(event.shiftKey || event.altKey || event.metaKey) &&
    event.key.toLowerCase() === "c");

/** Lets the copy key press the button that copies all of what a dialog shows.
 * Text that is selected has the key first, and so has a field. */
const onCopyKey: RefCallback<HTMLButtonElement> = (button) => {
  const dialog = button?.closest("dialog");
  if (!button || !dialog) return;
  const press = (event: KeyboardEvent) => {
    if (!copies(event) || event.target instanceof HTMLInputElement) return;
    if (getSelection()?.toString()) return;
    event.preventDefault();
    if (!event.repeat) button.click();
  };
  dialog.addEventListener("keydown", press);
  return () => dialog.removeEventListener("keydown", press);
};

/** What the button says about its key. */
const keyed = (label: string) =>
  currentPlatform() === "mac"
    ? { title: `${label} (⌘C)`, "aria-keyshortcuts": "Meta+C" }
    : { title: `${label} (Ctrl+C)`, "aria-keyshortcuts": "Control+C" };

/** The drawing of a button that shows no words. */
const drawings = {
  copy: "M5.5 5.5h7v7h-7zM10.5 5.5v-2h-7v7h2",
  tick: "m3.5 8.5 3 3 6-7",
};

// A small button in the corner of a block. A copy that failed says so in
// words, because the drawing alone would not.
function Drawing({ label, said }: { label: string; said?: Said }) {
  if (said && !said.done)
    return <span className="copy-failed">{said.text}</span>;
  return (
    <>
      <svg aria-hidden="true" viewBox="0 0 16 16">
        <path d={said ? drawings.tick : drawings.copy} />
      </svg>
      <span className="copy-words">{said?.text ?? label}</span>
    </>
  );
}

// The button keeps the width of its label, so that a shorter answer moves
// nothing beside it.
function Label({ label, said }: { label: string; said?: Said }) {
  return (
    <span
      className="copy-label"
      data-label={label}
      data-failed={said?.done === false || undefined}
    >
      {said?.done && (
        <svg aria-hidden="true" viewBox="0 0 16 16">
          <path d="m3.5 8.5 3 3 6-7" pathLength="1" />
        </svg>
      )}
      {said?.text ?? label}
    </span>
  );
}

// A button that copies and says so for a moment.
export function CopyButton({
  label,
  text,
  copy = () => navigator.clipboard.writeText(text),
  drawn,
  whole,
}: {
  label: string;
  text: string;
  /** Shows a drawing in place of the label. */
  drawn?: boolean;
  /** It copies all of what its dialog shows, as the copy key does. */
  whole?: boolean;
  /** How to copy. The default copies the text. */
  copy?: () => Promise<void>;
}) {
  const { said, run } = useCopy();
  return (
    <button
      ref={whole ? onCopyKey : undefined}
      type="button"
      className={drawn ? "block-tool" : "copy-button"}
      title={drawn ? label : undefined}
      {...(whole && keyed(label))}
      disabled={!text}
      aria-live="polite"
      onClick={() => run(copy)}
    >
      {drawn ? (
        <Drawing label={label} said={said} />
      ) : (
        <Label label={label} said={said} />
      )}
    </button>
  );
}

/** Another way to copy the same thing, and what the button says after it. */
export type CopyWay = {
  label: string;
  done: string;
  copy: () => Promise<void>;
};

/** A button that copies all of what its dialog shows, with a menu of the other
 * ways to copy it. */
export function CopyMenu({
  label,
  text,
  ways,
  more: title = "Copy for another app",
}: {
  label: string;
  text: string;
  ways: CopyWay[];
  /** The name of the menu. */
  more?: string;
}) {
  const { said, run } = useCopy();
  const more = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<MenuPosition>();
  const close = (focus: boolean) => {
    setMenu(undefined);
    if (focus) more.current?.focus();
  };
  return (
    <div className="copy-menu">
      <button
        ref={onCopyKey}
        type="button"
        className="copy-button"
        {...keyed(label)}
        disabled={!text}
        aria-live="polite"
        onClick={() => run(() => navigator.clipboard.writeText(text))}
      >
        <Label label={label} said={said} />
      </button>
      <button
        ref={more}
        type="button"
        className="copy-button"
        disabled={!text}
        aria-label={title}
        title={title}
        aria-haspopup="menu"
        aria-expanded={!!menu}
        onClick={(event) => {
          if (menu) return close(true);
          const box = event.currentTarget.getBoundingClientRect();
          setMenu({ id: 0, x: box.right, y: box.bottom + 4, end: true });
        }}
      >
        <svg aria-hidden="true" viewBox="0 0 16 16">
          <path d="m4.5 6.5 3.5 3.5 3.5-3.5" />
        </svg>
      </button>
      {menu && (
        <Menu label={title} position={menu} owner={more} close={close}>
          {ways.map(({ label, done, copy }) => (
            <button
              key={label}
              type="button"
              role="menuitem"
              onClick={() => {
                close(true);
                run(copy, done);
              }}
            >
              {label}
            </button>
          ))}
        </Menu>
      )}
    </div>
  );
}
