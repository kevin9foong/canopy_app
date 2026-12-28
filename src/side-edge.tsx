import { useRef, useState, useSyncExternalStore } from "react";
import "./side-edge.css";

/** A list or a panel at one side of the window. Its width is the one that the
 * person chose, or the first one when there is no choice. */
type Side = {
  key: string;
  /** The way that the edge moves when the side gets wider. */
  grows: 1 | -1;
  min: number;
  /** What stays free for the rest of the window. */
  rest: number;
  first: (window: number) => number;
};

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, Math.round(value)));

export const terminalsSide: Side = {
  key: "canopy.sidebar.width.v1",
  grows: 1,
  min: 152,
  rest: 200,
  first: (window) => clamp(window / 5, 152, 216) + 17,
};
// Below 760 pixels the panel covers the tasks and has no edge: see board.css.
export const taskSide: Side = {
  key: "canopy.tasks.width.v1",
  grows: -1,
  min: 320,
  rest: 320,
  // A result has tables and code. A wide window has room for them.
  first: (window) => clamp(window / 3, 400, 640),
};

const widest = ({ min, rest }: Side, window: number) =>
  Math.max(min, window - rest);

/** A choice stays as it is while a small window makes the side narrower. */
export function sideWidth(
  side: Side,
  chosen: number | undefined,
  window: number,
) {
  return clamp(chosen ?? side.first(window), side.min, widest(side, window));
}

export function loadWidth({ key }: Side) {
  try {
    const stored = Number(window.localStorage.getItem(key));
    return Number.isFinite(stored) && stored > 0 ? stored : undefined;
  } catch {
    // Storage can be unavailable. The side starts at its first width.
  }
}

function saveWidth({ key }: Side, width: number | undefined) {
  try {
    if (width === undefined) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, String(width));
  } catch {
    // The choice still applies until the window closes.
  }
}

function onWindowResize(changed: () => void) {
  window.addEventListener("resize", changed);
  return () => window.removeEventListener("resize", changed);
}

export function useSide(side: Side) {
  const [chosen, choose] = useState(() => loadWidth(side));
  const width = useSyncExternalStore(onWindowResize, () =>
    sideWidth(side, chosen, window.innerWidth),
  );
  return { side, width, choose };
}

/** True in a window where the panel covers the tasks: see board.css. */
export const useCovered = () =>
  useSyncExternalStore(onWindowResize, () => window.innerWidth <= 760);

/** The line between a side and the rest of the window. Drag it or use the
 * arrow keys to resize the side. A double-click brings the first width back. */
export function SideEdge({
  side,
  width,
  choose,
  label,
  leave,
}: ReturnType<typeof useSide> & { label: string; leave?: () => void }) {
  const drag = useRef({
    x: 0,
    width: 0,
    chosen: undefined as number | undefined,
  });
  const max = useSyncExternalStore(onWindowResize, () =>
    widest(side, window.innerWidth),
  );
  return (
    <div
      className="side-edge"
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={side.min}
      aria-valuemax={max}
      aria-valuenow={width}
      aria-valuetext={`${width} pixels`}
      // The terminal or the field in use keeps the keyboard during a drag.
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        drag.current = { x: event.clientX, width, chosen: undefined };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const moved = (event.clientX - drag.current.x) * side.grows;
        if (!moved && drag.current.chosen === undefined) return;
        const next = clamp(drag.current.width + moved, side.min, max);
        drag.current.chosen = next;
        choose(next);
      }}
      onLostPointerCapture={() => {
        if (drag.current.chosen !== undefined)
          saveWidth(side, drag.current.chosen);
      }}
      onDoubleClick={() => {
        choose(undefined);
        saveWidth(side, undefined);
      }}
      onKeyDown={(event) => {
        if (leave && (event.key === "Enter" || event.key === "Escape")) {
          event.preventDefault();
          leave();
          return;
        }
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
          return;
        const way =
          event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
        if (!way) return;
        event.preventDefault();
        const next = clamp(width + 16 * way * side.grows, side.min, max);
        choose(next);
        saveWidth(side, next);
      }}
    />
  );
}
