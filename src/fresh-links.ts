import type { Terminal } from "@xterm/xterm";

// What the terminal keeps about the link under the pointer.
type Linkifier = {
  _currentLink?: unknown;
  _activeLine?: number;
  _lastBufferCell?: unknown;
  _lastMouseEvent?: MouseEvent;
  _isMouseOut?: boolean;
  _handleMouseMove?(event: MouseEvent): void;
};

/**
 * Finds a link that comes under the pointer when the text changes.
 *
 * The terminal keeps the links of the row that the pointer is on, and looks
 * again only when the pointer goes to another row. When a program writes a
 * link on that row, as Claude Code does at a paste, the pointer can move to
 * the link and find nothing. A new size of the terminal also takes away the
 * link under the pointer until the pointer goes to another cell.
 *
 * Here the terminal looks at the row again each time it draws or gets
 * another size. The program gets no event of the pointer from this. A later
 * terminal that keeps its links elsewhere works as it did before. Call this
 * after the terminal opens.
 */
export function freshLinks(term: Terminal) {
  const inner = term as unknown as { _core?: { linkifier?: Linkifier } };
  const links = inner._core?.linkifier;
  if (typeof links?._activeLine !== "number" || !links._handleMouseMove)
    return false;
  const look = () => {
    // The terminal itself looks again at a link that shows now.
    if (links._currentLink) return;
    links._activeLine = -1;
    links._lastBufferCell = undefined;
    if (links._lastMouseEvent && !links._isMouseOut)
      links._handleMouseMove!(links._lastMouseEvent);
  };
  term.onRender(look);
  // The terminal tells of its new size before it takes the link away.
  term.onResize(() => queueMicrotask(look));
  return true;
}
