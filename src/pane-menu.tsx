import { useLayoutEffect, useRef, useState } from "react";
import type { Keymap } from "./keymap";

export type PaneAction =
  | "right"
  | "down"
  | "zoom"
  | "close"
  | { window: number; target: number | null };
export interface MenuPosition {
  id: number;
  x: number;
  y: number;
}

export function PaneMenu({
  keys,
  position,
  zoom,
  canZoom,
  destinations,
  choose,
  close,
}: {
  keys: Keymap;
  position: MenuPosition;
  zoom: boolean;
  canZoom: boolean;
  destinations?: { current: number; groups: number[]; windows: number[] };
  choose: (action: PaneAction) => void;
  close: (focus: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [confirming, setConfirming] = useState(false);
  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    menu.style.top =
      Math.max(4, Math.min(position.y, innerHeight - menu.offsetHeight - 4)) +
      "px";
  });
  useLayoutEffect(() => {
    if (confirming) {
      dialog.current!.showModal();
      return;
    }
    const menu = ref.current!;
    menu.querySelector("button")?.focus();
    const dismiss = (event: PointerEvent) => {
      if (!menu.contains(event.target as Node)) close(false);
    };
    document.addEventListener("pointerdown", dismiss, true);
    return () => document.removeEventListener("pointerdown", dismiss, true);
  }, [position, confirming]);
  if (confirming)
    return (
      <dialog
        className="pane-confirm"
        ref={dialog}
        aria-labelledby="close-title"
        aria-describedby="close-note"
        onClose={() => close(true)}
      >
        <strong id="close-title">Close pane {position.id}?</strong>
        <p id="close-note">
          This ends the session and stops its running processes.
        </p>
        <button onClick={() => dialog.current?.close()}>Cancel</button>
        <button onClick={() => choose("close")}>End session</button>
      </dialog>
    );
  return (
    <div
      role="menu"
      aria-label="Pane actions"
      className="pane-menu"
      ref={ref}
      style={{
        left: Math.max(4, Math.min(position.x, innerWidth - 216)),
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape" || event.key === "Tab") {
          event.preventDefault();
          close(true);
        }
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          const buttons = [
            ...ref.current!.querySelectorAll("button:enabled"),
          ] as HTMLButtonElement[];
          buttons[
            (buttons.indexOf(document.activeElement as HTMLButtonElement) +
              (event.key === "ArrowDown" ? 1 : -1) +
              buttons.length) %
              buttons.length
          ].focus();
        }
      }}
    >
      <button
        role="menuitem"
        aria-label="Split right"
        aria-keyshortcuts={`Control+Shift+${keys.right}`}
        onClick={() => choose("right")}
      >
        Split right <kbd>Ctrl ⇧ {keys.right}</kbd>
      </button>
      <button
        role="menuitem"
        aria-label="Split down"
        aria-keyshortcuts={`Control+Shift+${keys.down}`}
        onClick={() => choose("down")}
      >
        Split down <kbd>Ctrl ⇧ {keys.down}</kbd>
      </button>
      <button
        role="menuitem"
        aria-label={zoom ? "Restore panes" : "Zoom pane"}
        aria-keyshortcuts={`Control+Shift+${keys.zoom}`}
        disabled={!canZoom}
        onClick={() => choose("zoom")}
      >
        {zoom ? "Restore panes" : "Zoom pane"} <kbd>Ctrl ⇧ {keys.zoom}</kbd>
      </button>
      {destinations && (
        <>
          <hr />
          <button
            role="menuitem"
            disabled={!canZoom}
            onClick={() =>
              choose({ window: destinations.current, target: null })
            }
          >
            Move to new group
          </button>
          {destinations.groups.map((target) => (
            <button
              key={"g" + target}
              role="menuitem"
              onClick={() => choose({ window: destinations.current, target })}
            >
              Move to Terminal {target}
            </button>
          ))}
          <hr />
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
          <button role="menuitem" onClick={() => setConfirming(true)}>
            Close pane
          </button>
        </>
      )}
    </div>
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
