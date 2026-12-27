import { useEffect, useRef, useState } from "react";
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
      () => say({ text: "Could not copy. Try again.", done: false }),
    );
  return { said, run };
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
}: {
  label: string;
  text: string;
  /** How to copy. The default copies the text. */
  copy?: () => Promise<void>;
}) {
  const { said, run } = useCopy();
  return (
    <button
      type="button"
      className="copy-button"
      disabled={!text}
      aria-live="polite"
      onClick={() => run(copy)}
    >
      <Label label={label} said={said} />
    </button>
  );
}

/** A copy button with a menu of the other ways to copy the same text. */
export function CopyMenu({
  label,
  text,
  apps,
}: {
  label: string;
  text: string;
  /** Each app that takes the text in a form of its own. */
  apps: { name: string; copy: () => Promise<void> }[];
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
        type="button"
        className="copy-button"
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
        aria-label="Copy for another app"
        title="Copy for another app"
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
        <Menu
          label="Copy for another app"
          position={menu}
          owner={more}
          close={close}
        >
          {apps.map(({ name, copy }) => (
            <button
              key={name}
              type="button"
              role="menuitem"
              onClick={() => {
                close(true);
                run(copy, "Copied for " + name);
              }}
            >
              Copy for {name}
            </button>
          ))}
        </Menu>
      )}
    </div>
  );
}
