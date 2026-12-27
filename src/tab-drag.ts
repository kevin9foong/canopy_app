import { useEffect, useRef, useState } from "react";

/** Where a tab goes: a project, with one of its folders or with the folder
 * that fits the tab, or no project. */
export type TabPlace = { project?: number; folder?: number };

// How near an edge of the sidebar the pointer scrolls it, and how far in one
// frame.
const EDGE = 28;
const STEP = 8;

type Start = {
  id: number;
  label: string;
  from: TabPlace;
  x: number;
  y: number;
  list: HTMLElement;
};
type Held = {
  id: number;
  label: string;
  x: number;
  y: number;
  over?: TabPlace;
};

// The rows of the sidebar say their place in data attributes.
function placeAt(x: number, y: number): TabPlace | undefined {
  const under = document.elementFromPoint(x, y);
  const section = under?.closest<HTMLElement>("[data-project]");
  if (!section) return;
  const project = section.dataset.project;
  const folder = under!.closest<HTMLElement>("[data-folder]")?.dataset.folder;
  return {
    project: project ? Number(project) : undefined,
    folder: folder === undefined ? undefined : Number(folder),
  };
}

/** Lets a person drag the row of a tab to a project. The app takes the files
 * that are dropped on the window, so this follows the pointer and does not use
 * the drag and drop of the browser. */
export function useTabDrag(
  rows: number[],
  move?: (id: number, to: TabPlace) => void,
) {
  const start = useRef<Start>(undefined);
  const dragged = useRef(false);
  const [held, setHeld] = useState<Held>();
  const drop = () => {
    start.current = undefined;
    setHeld(undefined);
  };
  const aim = (x: number, y: number) => {
    const { id, label, from } = start.current!;
    const to = placeAt(x, y);
    // The place that the tab has already is no place to go to.
    const same =
      to?.project === from.project &&
      (to?.folder === undefined || to.folder === from.folder);
    setHeld({ id, label, x, y, over: same ? undefined : to });
  };
  // A list that is longer than the window scrolls while the tab is held at
  // its edge. Each step aims again, which asks for the next one.
  useEffect(() => {
    const list = start.current?.list;
    if (!held || !list) return;
    const box = list.getBoundingClientRect();
    if (held.x < box.left || held.x > box.right) return;
    const up = held.y < box.top + EDGE;
    if (!up && held.y < box.bottom - EDGE) return;
    const frame = requestAnimationFrame(() => {
      const before = list.scrollTop;
      list.scrollTop += up ? -STEP : STEP;
      if (list.scrollTop !== before && start.current) aim(held.x, held.y);
    });
    return () => cancelAnimationFrame(frame);
  }, [held]);
  // The tab can go while it is held: its shell can exit.
  const gone = !!held && !rows.includes(held.id);
  useEffect(() => {
    if (gone) drop();
  }, [gone]);
  // Escape puts the tab back, and does not go to the terminal.
  const holding = !!held;
  useEffect(() => {
    if (!holding) return;
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      drop();
    };
    window.addEventListener("keydown", cancel, true);
    return () => window.removeEventListener("keydown", cancel, true);
  }, [holding]);

  const row = (id: number, label: string, from: TabPlace) => ({
    onPointerDown(event: React.PointerEvent<HTMLElement>) {
      dragged.current = false;
      if (event.button !== 0 || !move) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      start.current = {
        id,
        label,
        from,
        x: event.clientX,
        y: event.clientY,
        list: event.currentTarget.closest("nav")!,
      };
    },
    onPointerMove(event: React.PointerEvent<HTMLElement>) {
      const at = start.current;
      if (at?.id !== id) return;
      // No button is down: the release was lost.
      if (!(event.buttons & 1)) return drop();
      const { clientX: x, clientY: y } = event;
      if (!held && Math.hypot(x - at.x, y - at.y) < 6) return;
      dragged.current = true;
      aim(x, y);
    },
    onPointerUp() {
      if (held?.id === id && held.over) move!(id, held.over);
      drop();
    },
    onPointerCancel: drop,
    onLostPointerCapture: drop,
    /** A drag swallows the click of its own release. */
    onClickCapture(event: React.MouseEvent) {
      if (dragged.current && event.detail > 0) event.stopPropagation();
      dragged.current = false;
    },
  });
  return { held: gone ? undefined : held, row };
}
