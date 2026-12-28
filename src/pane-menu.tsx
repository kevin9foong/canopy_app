import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type { Keymap } from "./keymap";
import { itemFor } from "./navigation";
import {
  ariaShortcut,
  currentPlatform,
  linkKey,
  shortcutLabel,
  type CommandId,
} from "./commands";

/** What the output links at a point: a web address, the path of a file, or the
 * marker of a pasted image. */
export type LinkHere = {
  kind: "web" | "file" | "image";
  text: string;
  /** Missing for a file that Preview does not open. */
  open?: () => void;
  /** A program linked the text to an image. A plain click opens it where the
   * program has the mouse. */
  picture?: boolean;
};
export type PaneAction =
  | "right"
  | "down"
  | "zoom"
  | "rename"
  | "find"
  | "previous-prompt"
  | "next-prompt"
  | "preview"
  | "close"
  | "paste"
  // The text that was selected when the menu opened.
  | { copy: string }
  | { window: number; target: number | null };
export interface MenuPosition {
  id: number;
  x: number;
  y: number;
  /** The menu is for the tab with this id, not for a pane. */
  tab?: boolean;
  /** The panes of that tab when the menu opened. */
  ids?: number[];
  /** The link in the output that was pressed. */
  link?: LinkHere;
  /** The menu ends at `y`: it opens above the button that asked for it. */
  above?: boolean;
  /** The menu ends at `x`: its right side is that of its button. */
  end?: boolean;
  /** Enlarges the diagram that was pressed. */
  enlarge?: () => void;
}
export type TabAction =
  | "new"
  | "reopen"
  | "find"
  | "rename"
  | "close"
  | "others"
  | "after"
  // The project to move the tab to, or null to take it out of its project.
  | { project: number | null };

/** A menu at a point of the window. The arrow keys, Home, End and the letters
 * of a name move through its items, and Escape, Tab or a press outside it
 * closes it. */
export function Menu({
  label,
  position,
  owner,
  wide,
  close,
  children,
}: {
  label: string;
  position: MenuPosition;
  /** The button of the menu, when a second press on it closes the menu. */
  owner?: RefObject<HTMLElement | null>;
  /** The menu has room for long names. */
  wide?: boolean;
  close: (focus: boolean) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // The keys of Windows are longer. The same widths are in workspace.css.
  const width = wide ? 340 : currentPlatform() === "mac" ? 212 : 264;
  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    // A second press on its button must not land on an item.
    if (position.above) menu.style.maxHeight = position.y - 4 + "px";
    const top = position.above ? position.y - menu.offsetHeight : position.y;
    menu.style.top =
      Math.max(4, Math.min(top, innerHeight - menu.offsetHeight - 4)) + "px";
  });
  useLayoutEffect(() => {
    const menu = ref.current!;
    (
      menu.querySelector<HTMLElement>("[aria-current]") ??
      menu.querySelector("button")
    )?.focus();
    const dismiss = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.contains(target) && !owner?.current?.contains(target))
        close(false);
    };
    document.addEventListener("pointerdown", dismiss, true);
    return () => document.removeEventListener("pointerdown", dismiss, true);
  }, [position]);
  return (
    <div
      role="menu"
      aria-label={label}
      className="pane-menu"
      ref={ref}
      style={{
        width: `min(${width}px, calc(100vw - 8px))`,
        left: Math.max(
          4,
          Math.min(
            position.x - (position.end ? width : 0),
            innerWidth - width - 4,
          ),
        ),
      }}
      // One item is lit: the one under the pointer takes the keys.
      onPointerMove={(event) => {
        const item = (event.target as Element).closest<HTMLElement>(
          "button:enabled",
        );
        if (item && item !== document.activeElement) item.focus();
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape" || event.key === "Tab") {
          event.preventDefault();
          close(true);
        }
        const next = itemFor(
          event,
          [...ref.current!.querySelectorAll<HTMLElement>("button:enabled")],
          ["ArrowUp", "ArrowDown"],
          true,
        );
        if (!next) return;
        event.preventDefault();
        next.focus();
      }}
    >
      {children}
    </div>
  );
}

/** With more places than this, a menu has one item for them, which opens their
 * list. Its last items then stay in a small window. */
const FEW_PLACES = 3;

/** The places that a tab or a pane can move to, with their whole names. */
function MoveList({
  label,
  position,
  places,
  note,
  close,
}: {
  label: string;
  position: MenuPosition;
  places: { key: number | null; label: string; move: () => void }[];
  note?: string;
  close: (focus: boolean) => void;
}) {
  return (
    <Menu label={label} position={position} wide close={close}>
      {places.map(({ key, label, move }) => (
        <button key={key} role="menuitem" title={label} onClick={move}>
          <span className="move-name">{label}</span>
        </button>
      ))}
      {note && (
        <p role="none" className="menu-note">
          {note}
        </p>
      )}
    </Menu>
  );
}

/** The menu of a tab: what a browser offers on its tabs. */
export function TabMenu({
  keys,
  position,
  reopen,
  rename,
  destinations,
  others,
  after,
  below,
  choose,
  close,
}: {
  keys: Keymap;
  position: MenuPosition;
  // A closed tab can come back.
  reopen: boolean;
  // A tab can take a name.
  rename: boolean;
  // The other places in the sidebar that can take the tab.
  destinations: { project: number | null; label: string }[];
  // There are other tabs, and tabs after this one.
  others: boolean;
  after: boolean;
  // The tabs are a list from top to bottom, as in the sidebar.
  below: boolean;
  choose: (action: TabAction) => void;
  close: (focus: boolean) => void;
}) {
  const platform = currentPlatform();
  const listed = destinations.length > FEW_PLACES;
  const [moving, setMoving] = useState(false);
  if (moving)
    return (
      <MoveList
        key="projects"
        label="Move to project"
        position={position}
        places={destinations.map(({ project, label }) => ({
          key: project,
          label,
          move: () => choose({ project }),
        }))}
        close={close}
      />
    );
  return (
    <Menu label="Tab actions" position={position} close={close}>
      <button
        role="menuitem"
        aria-label="New tab"
        aria-keyshortcuts={ariaShortcut("terminal.new", platform, keys)}
        onClick={() => choose("new")}
      >
        New tab <kbd>{shortcutLabel("terminal.new", platform, keys)}</kbd>
      </button>
      <button
        role="menuitem"
        aria-label="Reopen closed tab"
        aria-keyshortcuts={ariaShortcut("group.reopen", platform, keys)}
        disabled={!reopen}
        onClick={() => choose("reopen")}
      >
        Reopen closed tab{" "}
        {shortcutLabel("group.reopen", platform, keys) && (
          <kbd>{shortcutLabel("group.reopen", platform, keys)}</kbd>
        )}
      </button>
      <button
        role="menuitem"
        aria-label="Find a tab by name"
        aria-keyshortcuts={ariaShortcut("tabs.focus", platform, keys)}
        disabled={!others}
        onClick={() => choose("find")}
      >
        Find a tab by name{" "}
        <kbd>{shortcutLabel("tabs.focus", platform, keys)}</kbd>
      </button>
      <hr />
      {rename && (
        <>
          <button role="menuitem" onClick={() => choose("rename")}>
            Rename tab…
          </button>
          <hr />
        </>
      )}
      {listed && (
        <button
          role="menuitem"
          aria-haspopup="menu"
          onClick={() => setMoving(true)}
        >
          Move to project…
        </button>
      )}
      {(listed ? [] : destinations).map(({ project, label }) => (
        <button
          key={project}
          role="menuitem"
          title={label}
          onClick={() => choose({ project })}
        >
          <span>{project === null ? label : `Move to ${label}`}</span>
        </button>
      ))}
      {destinations.length > 0 && <hr />}
      <button
        role="menuitem"
        aria-label="Close tab"
        aria-keyshortcuts={ariaShortcut("group.close", platform, keys)}
        onClick={() => choose("close")}
      >
        Close tab{" "}
        {shortcutLabel("group.close", platform, keys) && (
          <kbd>{shortcutLabel("group.close", platform, keys)}</kbd>
        )}
      </button>
      <button
        role="menuitem"
        disabled={!others}
        onClick={() => choose("others")}
      >
        Close other tabs
      </button>
      <button role="menuitem" disabled={!after} onClick={() => choose("after")}>
        {below ? "Close tabs below" : "Close tabs to the right"}
      </button>
    </Menu>
  );
}

export function PaneMenu({
  keys,
  position,
  zoom,
  several,
  selection,
  hasMouse,
  rename,
  destinations,
  choose,
  close,
}: {
  keys: Keymap;
  position: MenuPosition;
  zoom: boolean;
  /** The tab has other panes. Without them there is nothing to zoom, or to
   * move to a tab of its own, so the menu does not offer it. */
  several: boolean;
  /** The text that is selected in the pane. */
  selection: () => string;
  /** The program in the pane gets the mouse, so a drag selects no text. */
  hasMouse: () => boolean;
  // The tab of the pane can take a name.
  rename?: boolean;
  destinations?: {
    current: number;
    // The other tabs that can take the pane, with the label each shows.
    groups: { id: number; label: string }[];
    windows: number[];
    // Why some tabs are not in the list.
    note?: string;
  };
  choose: (action: PaneAction) => void;
  close: (focus: boolean) => void;
}) {
  const platform = currentPlatform();
  const aria = (id: CommandId) => ariaShortcut(id, platform, keys);
  // An agent can draw over the selected rows while the menu is open.
  const [selected] = useState(selection);
  // A press on a link can select it, and one item copies it.
  const { link } = position;
  const copy = selected.trim() === link?.text ? "" : selected;
  const [drags] = useState(hasMouse);
  // On macOS the page would have to ask before it reads the clipboard. The key
  // and the menu bar do not ask, so the menu names the key.
  const paste = platform !== "mac";
  const select =
    !selected && drags
      ? `Hold ${paste ? "Shift" : "⌥"} and drag to select text.`
      : "";
  const listed = destinations && destinations.groups.length > FEW_PLACES;
  const [moving, setMoving] = useState(false);
  const hint = (id: CommandId) => shortcutLabel(id, platform, keys);
  if (moving && destinations)
    return (
      <MoveList
        key="tabs"
        label="Move to tab"
        position={position}
        places={destinations.groups.map(({ id: target, label }) => ({
          key: target,
          label,
          move: () => choose({ window: destinations.current, target }),
        }))}
        note={destinations.note}
        close={close}
      />
    );
  return (
    <Menu label="Pane actions" position={position} close={close}>
      {position.enlarge && (
        <>
          <button
            role="menuitem"
            onClick={() => {
              close(false);
              position.enlarge!();
            }}
          >
            Enlarge diagram
          </button>
          <hr />
        </>
      )}
      {link && (
        <>
          {link.open && (
            <button
              role="menuitem"
              onClick={() => {
                close(true);
                link.open?.();
              }}
            >
              {link.kind === "web" ? "Open link" : "Open in Preview"}{" "}
              <kbd aria-hidden="true">{linkKey(platform)}</kbd>
            </button>
          )}
          {link.kind !== "image" && (
            <button role="menuitem" onClick={() => choose({ copy: link.text })}>
              {link.kind === "web" ? "Copy link" : "Copy path"}
            </button>
          )}
          <hr />
        </>
      )}
      {copy && (
        <button
          role="menuitem"
          aria-label="Copy"
          aria-keyshortcuts={aria("terminal.copy")}
          onClick={() => choose({ copy })}
        >
          Copy <kbd>{hint("terminal.copy")}</kbd>
        </button>
      )}
      {paste && (
        <button
          role="menuitem"
          aria-label="Paste"
          aria-keyshortcuts={aria("terminal.paste")}
          onClick={() => choose("paste")}
        >
          Paste <kbd>{hint("terminal.paste")}</kbd>
        </button>
      )}
      {(select || !paste) && (
        <p role="none" className="menu-note">
          {select}
          {!paste && ` ${hint("terminal.paste")} pastes here.`}
        </p>
      )}
      <hr />
      <button
        role="menuitem"
        aria-label="Split right"
        aria-keyshortcuts={aria("pane.split-right")}
        onClick={() => choose("right")}
      >
        Split right <kbd>{hint("pane.split-right")}</kbd>
      </button>
      <button
        role="menuitem"
        aria-label="Split down"
        aria-keyshortcuts={aria("pane.split-down")}
        onClick={() => choose("down")}
      >
        Split down <kbd>{hint("pane.split-down")}</kbd>
      </button>
      {several && (
        <button
          role="menuitem"
          aria-label={zoom ? "Restore panes" : "Zoom pane"}
          aria-keyshortcuts={aria("pane.zoom")}
          onClick={() => choose("zoom")}
        >
          {zoom ? "Restore panes" : "Zoom pane"} <kbd>{hint("pane.zoom")}</kbd>
        </button>
      )}
      {rename && (
        <button role="menuitem" onClick={() => choose("rename")}>
          Rename tab…
        </button>
      )}
      <hr />
      <button
        role="menuitem"
        aria-label="Find…"
        aria-keyshortcuts={aria("terminal.find")}
        onClick={() => choose("find")}
      >
        Find… <kbd>{hint("terminal.find")}</kbd>
      </button>
      <button
        role="menuitem"
        aria-label="Previous prompt"
        aria-keyshortcuts={aria("terminal.prompt-previous")}
        onClick={() => choose("previous-prompt")}
      >
        Previous prompt <kbd>{hint("terminal.prompt-previous")}</kbd>
      </button>
      <button
        role="menuitem"
        aria-label="Next prompt"
        aria-keyshortcuts={aria("terminal.prompt-next")}
        onClick={() => choose("next-prompt")}
      >
        Next prompt <kbd>{hint("terminal.prompt-next")}</kbd>
      </button>
      <button
        role="menuitem"
        aria-label="Preview output or reply"
        aria-keyshortcuts={aria("terminal.preview")}
        onClick={() => choose("preview")}
      >
        Preview output or reply <kbd>{hint("terminal.preview")}</kbd>
      </button>
      {destinations && (
        <>
          <hr />
          {several && (
            <button
              role="menuitem"
              onClick={() =>
                choose({ window: destinations.current, target: null })
              }
            >
              Move to new tab
            </button>
          )}
          {listed && (
            <button
              role="menuitem"
              aria-haspopup="menu"
              onClick={() => setMoving(true)}
            >
              Move to tab…
            </button>
          )}
          {(listed ? [] : destinations.groups).map(({ id: target, label }) => (
            <button
              key={"g" + target}
              role="menuitem"
              title={label}
              onClick={() => choose({ window: destinations.current, target })}
            >
              <span>Move to “{label}”</span>
            </button>
          ))}
          {!listed && destinations.note && (
            <p role="none" className="menu-note">
              {destinations.note}
            </p>
          )}
          <button
            role="menuitem"
            onClick={() => choose({ window: 0, target: null })}
          >
            Move to new window
          </button>
          {destinations.windows.map((id) => (
            <button
              key={"w" + id}
              role="menuitem"
              onClick={() => choose({ window: id, target: null })}
            >
              Move to Window {id}
            </button>
          ))}
          <hr />
          <button
            role="menuitem"
            aria-label="Close pane"
            aria-keyshortcuts={aria("pane.close")}
            onClick={() => choose("close")}
          >
            Close pane <kbd>{hint("pane.close")}</kbd>
          </button>
        </>
      )}
    </Menu>
  );
}

export function ClosePane({
  ids,
  tab,
  pane,
  running,
  tabs,
  close,
}: {
  ids: number[];
  // The label of the tab, when the whole tab closes.
  tab?: string;
  // What runs in the pane, when it reports that and its tab stays.
  pane?: string;
  // The labels of the tabs that run a program, when several tabs close.
  running: string[];
  // How many whole tabs close. None means a pane of a tab that stays.
  tabs: number;
  close: (confirmed: boolean) => void;
}) {
  const several = ids.length > 1;
  const more = running.length - 3;
  const named =
    more > 0
      ? `: ${running.slice(0, 3).join(", ")} and ${more} more`
      : running.length > 0
        ? `: ${running.join(", ")}`
        : "";
  const dialog = useRef<HTMLDialogElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    dialog.current!.showModal();
    // The person asked to close, so Enter confirms and Escape backs out.
    confirm.current!.focus();
  }, []);
  // A person who pressed the key by mistake types on for the program in the
  // pane. The Enter at the end of that must not close it.
  const cancel = useRef<HTMLButtonElement>(null);
  const typing = useRef(false);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Tab") typing.current = false;
    if (event.key.length > 1 || event.metaKey || event.ctrlKey) return;
    // A space alone presses the button that has the keyboard.
    if (event.key === " " && !typing.current) return;
    event.preventDefault();
    typing.current = true;
    cancel.current!.focus();
  };
  return (
    <dialog
      className="pane-confirm"
      ref={dialog}
      aria-labelledby="close-title"
      aria-describedby="close-note"
      // Escape answers at once. The close event comes a moment after the
      // dialog shuts, and a key pressed in between would be lost.
      onCancel={(event) => {
        event.preventDefault();
        close(false);
      }}
      onClose={() => close(false)}
      onKeyDown={onKeyDown}
    >
      <h2 id="close-title" className="dialog-title">
        {tab !== undefined
          ? `Close ${tab}?`
          : pane
            ? `Close the pane “${pane}”?`
            : "Close this pane?"}
      </h2>
      <p id="close-note">
        {several
          ? `This ends ${ids.length} terminals and what runs in them${named}. Their output is lost.`
          : "This ends the terminal and what runs in it. Its output is lost."}
      </p>
      <div>
        <button ref={cancel} onClick={() => dialog.current?.close()}>
          Cancel
        </button>
        <button ref={confirm} onClick={() => close(true)}>
          {tabs > 1 ? "Close tabs" : tabs ? "Close tab" : "Close pane"}
        </button>
      </div>
    </dialog>
  );
}

/** The question before a paste of several lines, which a program that does not
 * know bracketed paste runs one after the other. */
export function PasteQuestion({
  lines,
  answer,
}: {
  lines: string;
  answer: (paste: boolean) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    dialog.current!.showModal();
    // The person asked to paste, so Enter confirms and Escape backs out.
    confirm.current!.focus();
  }, []);
  return (
    <dialog
      className="pane-confirm"
      ref={dialog}
      aria-labelledby="paste-title"
      aria-describedby="paste-note"
      onCancel={(event) => {
        event.preventDefault();
        answer(false);
      }}
    >
      <h2 id="paste-title" className="dialog-title">
        Paste {lines.split(/\r\n|\r|\n/).length} lines?
      </h2>
      <p id="paste-note">The program in this pane can run each line at once.</p>
      <pre tabIndex={0} aria-label="Text to paste">
        {lines}
      </pre>
      <div>
        <button onClick={() => answer(false)}>Cancel</button>
        <button ref={confirm} onClick={() => answer(true)}>
          Paste
        </button>
      </div>
    </dialog>
  );
}

/** The longest name of a tab. Keep in step with NAME_LIMIT in storage.rs. */
export const tabNameLimit = 60;

/** Asks for the name of a tab. An empty name gives the tab back the title
 * of its program. */
export function RenameTab({
  name,
  title,
  error,
  rename,
  close,
}: {
  // The name the tab has now, and the title it shows without a name.
  name: string;
  title: string;
  error: string;
  rename: (name: string) => void;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    dialog.current!.showModal();
    // The name is ready to type over.
    field.current!.select();
  }, []);
  return (
    <dialog
      className="pane-confirm project-dialog"
      ref={dialog}
      aria-labelledby="rename-title"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          rename(field.current!.value);
        }}
      >
        <h2 id="rename-title" className="dialog-title">
          Rename tab
        </h2>
        <input
          aria-label="Tab name"
          ref={field}
          defaultValue={name}
          placeholder={title}
          maxLength={tabNameLimit}
          autoComplete="off"
          spellCheck={false}
          aria-describedby="rename-hint"
        />
        <small id="rename-hint">
          Leave the name empty to show the title of the program.
        </small>
        {error && <p role="alert">{error}</p>}
        <div>
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button type="submit">Rename</button>
        </div>
      </form>
    </dialog>
  );
}

/** The question before Quit ends every shell. */
export function QuitQuestion({
  answer,
  lost,
}: {
  answer: (quit: boolean) => void;
  // Nothing had the keyboard before the question.
  lost: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  // Quit can come at any time, over a terminal or over another dialog.
  // What had the keyboard gets it back, also for a quit, which can fail.
  const before = useRef<Element | null>(null);
  useLayoutEffect(() => {
    before.current = document.activeElement;
    dialog.current!.showModal();
    // The person asked to quit, so Enter confirms and Escape backs out.
    confirm.current!.focus();
  }, []);
  const close = (quit: boolean) => {
    // The rest of the page takes no focus while the dialog is open.
    dialog.current?.close();
    const held =
      before.current instanceof HTMLElement && before.current !== document.body
        ? before.current
        : undefined;
    held?.focus();
    answer(quit);
    // In a window that opens to ask, the question comes before the
    // terminal has the keyboard. The focus stays on the closed dialog for
    // a moment in WebKit, so the focused element does not tell.
    if (document.activeElement !== held) lost();
  };
  return (
    <dialog
      className="pane-confirm"
      ref={dialog}
      aria-labelledby="quit-title"
      aria-describedby="quit-note"
      onCancel={(event) => {
        event.preventDefault();
        close(false);
      }}
    >
      <h2 id="quit-title" className="dialog-title">
        Quit Canopy?
      </h2>
      <p id="quit-note">
        This ends every terminal and what runs in it. To keep them running,
        close the window.
      </p>
      <div>
        <button onClick={() => close(false)}>Cancel</button>
        <button ref={confirm} onClick={() => close(true)}>
          Quit
        </button>
      </div>
    </dialog>
  );
}

// Prefer panes sharing the requested edge, then the closest centre.
export function neighbor(id: number, key: string) {
  const panels = [...document.querySelectorAll<HTMLElement>("[data-pane]")];
  const source = panels.find((p) => Number(p.dataset.pane) === id);
  if (!source) return;
  const a = source.getBoundingClientRect();
  const horizontal = key === "ArrowLeft" || key === "ArrowRight";
  const reverse = key === "ArrowLeft" || key === "ArrowUp";
  let best = Infinity,
    selected: number | undefined;
  for (const panel of panels) {
    const b = panel.getBoundingClientRect();
    const gap = horizontal
      ? reverse
        ? a.left - b.right
        : b.left - a.right
      : reverse
        ? a.top - b.bottom
        : b.top - a.bottom;
    if (gap < 0) continue;
    const overlap = horizontal
      ? Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
      : Math.min(a.right, b.right) - Math.max(a.left, b.left);
    if (overlap <= 0) continue;
    const distance = horizontal
      ? Math.abs(a.top + a.bottom - b.top - b.bottom)
      : Math.abs(a.left + a.right - b.left - b.right);
    const score = gap * 10000 + distance;
    if (score < best) {
      best = score;
      selected = Number(panel.dataset.pane);
    }
  }
  return selected;
}
