import type { IDisposable, Terminal } from "@xterm/xterm";
import { findTerminal, refreshWraps, visibleMatches } from "./find";

// Coordinates belong to xterm's cell grid. Never clone terminal text into
// the DOM or replace the selection that the user can copy after closing Find.
export function searchHighlights(term: Terminal, field: HTMLInputElement) {
  const skipped: number[] = [];
  let render: IDisposable | undefined;
  let write: IDisposable | undefined;
  let resize: IDisposable | undefined;
  let dirty = false;
  const invalidate = () => {
    dirty = true;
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
    render?.dispose();
    write?.dispose();
    resize?.dispose();
    render = write = resize = undefined;
    skipped.length = 0;
    dirty = false;
    layer.remove();
    layer.replaceChildren();
  }

  return {
    navigate(step: number) {
      dirty = false;
      const result = findTerminal(term, field.value, step, skipped);
      if (!field.value || document.activeElement !== field) clear();
      else {
        render ??= term.onRender(paint);
        write ??= term.onWriteParsed(invalidate);
        resize ??= term.onResize(invalidate);
        paint();
      }
      return result;
    },
    clear,
  };
}
