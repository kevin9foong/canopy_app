import type { IDisposable, Terminal } from "@xterm/xterm";
import {
  findTerminal,
  holdMatch,
  matchInView,
  refreshWraps,
  showMatch,
  visibleMatches,
} from "./find";

// Coordinates belong to xterm's cell grid. Never clone terminal text into
// the DOM or replace the selection that the user can copy after closing Find.
export function searchHighlights(
  term: Terminal,
  field: HTMLInputElement,
  report: (result: string) => void,
) {
  const skipped: number[] = [];
  let render: IDisposable | undefined;
  let write: IDisposable | undefined;
  let resize: IDisposable | undefined;
  let reveal: IDisposable | undefined;
  let dirty = false;
  let recount: number | undefined;
  // A count reads the whole buffer. Output that streams gets one count for
  // all that came in this time, not one for each write.
  const recountAfter = 250;
  const invalidate = () => {
    dirty = true;
    recount ??= window.setTimeout(() => navigate("stay"), recountAfter);
  };
  const layer = document.createElement("div");
  layer.className = "terminal-matches";
  layer.setAttribute("aria-hidden", "true");

  function paint() {
    const screen = term.element?.querySelector(".xterm-screen");
    if (!screen || !render) return;
    if (dirty) {
      refreshWraps(term, field.value, skipped);
      dirty = false;
    }
    if (layer.parentElement !== screen) screen.append(layer);
    const selection = term.getSelectionPosition();
    const viewport = term.buffer.active.viewportY;
    const cols = term.cols;
    let index = 0;
    for (const { row, col, width } of visibleMatches(
      term,
      field.value,
      skipped,
    )) {
      let span = layer.children[index++] as HTMLElement | undefined;
      if (!span) {
        span = document.createElement("span");
        span.className = "terminal-match";
        layer.append(span);
      }
      const start = (viewport + row) * cols + col;
      const selected =
        selection &&
        start >= selection.start.y * cols + selection.start.x &&
        start + width <= selection.end.y * cols + selection.end.x;
      span.classList.toggle("current", !!selected);
      span.style.left = (100 * col) / cols + "%";
      span.style.width = (100 * width) / cols + "%";
      span.style.top = (100 * row) / term.rows + "%";
      span.style.height = 100 / term.rows + "%";
    }
    while (layer.childElementCount > index) layer.lastElementChild!.remove();
  }

  function clear() {
    window.clearTimeout(recount);
    recount = undefined;
    render?.dispose();
    write?.dispose();
    resize?.dispose();
    render = write = resize = undefined;
    skipped.length = 0;
    dirty = false;
    layer.remove();
    layer.replaceChildren();
  }

  function navigate(step: -1 | 0 | 1 | "stay") {
    window.clearTimeout(recount);
    recount = undefined;
    dirty = false;
    report(findTerminal(term, field.value, step, skipped));
    if (!field.value || document.activeElement !== field) clear();
    else {
      render ??= term.onRender(paint);
      write ??= term.onWriteParsed(invalidate);
      resize ??= term.onResize(invalidate);
      paint();
    }
  }

  return {
    navigate,
    clear,
    /** Call before a new size, and the result after it. */
    hold() {
      const selectMatch = holdMatch(term, field.value);
      // A match that still waits to come back in view counts as in view.
      // With Find closed the pane follows its output, not an old match.
      const seen = !!render && (!!reveal || matchInView(term));
      return () => {
        selectMatch();
        if (!seen) return;
        // xterm measures a scroll in rows of the old size until it has drawn
        // the new one and left that callback.
        reveal?.dispose();
        reveal = term.onRender(() => {
          reveal?.dispose();
          queueMicrotask(() => {
            reveal = undefined;
            showMatch(term);
          });
        });
      };
    },
  };
}
