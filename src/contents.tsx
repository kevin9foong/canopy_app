import { useEffect, useRef, useState, type RefObject } from "react";
import { Menu, type MenuPosition } from "./pane-menu";

/** Fewer headings than this are in view at once, or nearly so. */
const least = 4;

const headingsIn = (body: HTMLElement | null) => [
  ...(body?.querySelectorAll<HTMLElement>("[data-depth]") ?? []),
];

/** The heading of the part at the top of a document. One line of the part before it
 * can still be in view. */
const reading = (body: HTMLElement, headings: HTMLElement[]) => {
  const top = body.getBoundingClientRect().top + 48;
  return headings
    .filter((heading) => heading.getBoundingClientRect().top <= top)
    .at(-1);
};

/** The headings of a long document as a menu, which goes to each. The key C
 * opens it from anywhere in the document. */
export function Contents({
  body,
  of,
  goTo,
}: {
  body: RefObject<HTMLElement | null>;
  /** What the document shows. Another one has other headings. */
  of: unknown;
  goTo: (heading: HTMLElement) => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [long, setLong] = useState(false);
  const [menu, setMenu] = useState<
    MenuPosition & { headings: HTMLElement[]; now?: HTMLElement }
  >();
  // The document comes after this button in the page.
  useEffect(() => {
    setLong(headingsIn(body.current).length >= least);
    setMenu(undefined);
  }, [of]);
  // What had the keyboard, and has it again when no heading is chosen.
  const before = useRef<HTMLElement>(null);
  const open = (from: HTMLElement) => {
    before.current = from;
    const box = button.current!.getBoundingClientRect();
    const headings = headingsIn(body.current);
    setMenu({
      id: 0,
      x: box.right,
      y: box.bottom + 4,
      end: true,
      headings,
      now: reading(body.current!, headings),
    });
  };
  const close = (focus: boolean) => {
    setMenu(undefined);
    if (focus) before.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    const dialog = button.current?.closest("dialog");
    if (!dialog) return;
    const press = (event: KeyboardEvent) => {
      const { key, ctrlKey, metaKey, altKey, target } = event;
      if (key.toLowerCase() !== "c" || ctrlKey || metaKey || altKey) return;
      // A field has its letters, and an open menu is open already.
      if ((target as Element).closest("input, [role=menu]")) return;
      event.preventDefault();
      open(document.activeElement as HTMLElement);
    };
    dialog.addEventListener("keydown", press);
    return () => dialog.removeEventListener("keydown", press);
  }, [long]);
  if (!long) return null;
  const highest = Math.min(
    ...(menu?.headings ?? []).map((heading) => Number(heading.dataset.depth)),
  );
  return (
    <>
      <button
        ref={button}
        type="button"
        className="copy-button"
        aria-haspopup="menu"
        aria-expanded={!!menu}
        aria-keyshortcuts="C"
        title="Contents (C)"
        onClick={(event) => (menu ? close(true) : open(event.currentTarget))}
      >
        Contents
      </button>
      {menu && (
        <Menu
          label="Contents"
          position={menu}
          owner={button}
          wide
          close={close}
        >
          {menu.headings.map((heading, index) => (
            <button
              key={index}
              type="button"
              role="menuitem"
              aria-current={heading === menu.now ? "location" : undefined}
              style={{
                paddingLeft: `${10 + 12 * (Number(heading.dataset.depth) - highest)}px`,
              }}
              onClick={() => {
                setMenu(undefined);
                goTo(heading);
              }}
            >
              {heading.textContent}
            </button>
          ))}
        </Menu>
      )}
    </>
  );
}
