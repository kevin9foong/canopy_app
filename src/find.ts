import type { Terminal } from "@xterm/xterm";

// A search with no capital letter ignores case, as in iTerm2 and WezTerm:
// "error" finds "Error". A capital letter asks for the exact case. A letter
// whose small form has another length stays as it is, so that every
// character keeps its place in the line.
const small = (text: string) =>
  text.replace(/\p{Lu}/gu, (letter) => {
    const lower = letter.toLowerCase();
    return lower.length === letter.length ? lower : letter;
  });

/** Where each match starts in a text. No match starts inside another. */
export function textMatches(text: string, query: string, from = 0): number[] {
  if (!/\p{Lu}/u.test(query)) text = small(text);
  const found: number[] = [];
  for (
    let at = query ? text.indexOf(query, from) : -1;
    at >= 0;
    at = text.indexOf(query, at + query.length)
  )
    found.push(at);
  return found;
}

/** What a search with no match says. A capital letter makes a search exact.
 * When only that hides a match, this says what finds it. */
export function noMatches(
  query: string,
  finds: (query: string) => boolean,
): string {
  const plain = small(query);
  return plain !== query && finds(plain)
    ? "No matches. Try small letters."
    : "No matches";
}

// An accent can be a part of its letter or a mark of its own after it, and
// both look the same. A search with such a letter takes the short form of
// each cell, so that every match keeps its cells.
const compose = (text: string) => text.normalize("NFC");

// Search a fresh buffer on each gesture. Keep offsets for just one logical
// line, since UTF-16 offsets and terminal columns differ for wide/combined cells.
function scanMatches(
  term: Terminal,
  query: string,
  top: number,
  bottom: number,
  visit: (starts: number[], ends: number[], index: number) => void,
  skipped?: number[],
) {
  if (!query || top >= bottom) return;
  const composed = /[^\0-\x7f]/.test(query);
  const buffer = term.buffer.active;
  const cell = buffer.getNullCell();
  // A wrapped row holds at least floor(cols / 2) characters, even
  // with wide glyphs and padding. Include only the extra rows that
  // can contain the start or end of a hit crossing the viewport.
  const extra = Math.ceil(
    (query.length - 1) / Math.max(1, Math.floor(term.cols / 2)),
  );
  let row = top;
  while (row > Math.max(0, top - extra) && buffer.getLine(row)?.isWrapped)
    row--;
  while (row < bottom) {
    const skip = skipped?.[row] ?? 0;
    let text = "";
    const starts: number[] = [],
      ends: number[] = [];
    do {
      const line = buffer.getLine(row)!;
      const wraps = buffer.getLine(row + 1)?.isWrapped;
      const limit = wraps ? Infinity : line.translateToString(true).length;
      // The limit counts the row as written. A letter can grow when it is
      // composed, so the text read so far is counted as written too.
      let read = 0;
      for (let col = 0; col < term.cols && read < limit; col++) {
        if (!line.getCell(col, cell) || !cell.getWidth()) continue;
        // A wide glyph moved to the next row leaves one padding cell.
        if (
          wraps &&
          col === term.cols - 1 &&
          !cell.getChars() &&
          buffer
            .getLine(row + 1)
            ?.getCell(0)
            ?.getWidth() === 2
        )
          continue;
        const raw = cell.getChars() || " ";
        const chars = composed ? compose(raw) : raw;
        read += raw.length;
        text += chars;
        const start = row * term.cols + col;
        for (let i = 0; i < chars.length; i++) {
          starts.push(start);
          ends.push(start + cell.getWidth());
        }
      }
      row++;
    } while (row < bottom + extra && buffer.getLine(row)?.isWrapped);

    for (const at of textMatches(text, query, skip)) visit(starts, ends, at);
  }
}

export function visibleMatches(
  term: Terminal,
  query: string,
  skipped?: number[],
) {
  query = compose(query);
  const { cols, rows } = term;
  const { viewportY: top, length } = term.buffer.active;
  const bottom = Math.min(length, top + rows);
  const ranges: Array<{ row: number; col: number; width: number }> = [];
  scanMatches(
    term,
    query,
    top,
    bottom,
    (starts, ends, index) => {
      // Use the first and last matched cell per row so wrap padding stays blank.
      for (let i = index; i < index + query.length;) {
        const start = starts[i];
        const row = Math.floor(start / cols);
        do {
          i++;
        } while (i < index + query.length && starts[i] < (row + 1) * cols);
        if (row >= top && row < bottom)
          ranges.push({
            row: row - top,
            col: start % cols,
            width: ends[i - 1] - start,
          });
      }
    },
    skipped,
  );
  return ranges;
}

function rememberWraps(
  cols: number,
  starts: number[],
  i: number,
  length: number,
  skipped: number[],
) {
  // Count units already consumed by matches beginning on a previous row.
  if (
    Math.floor(starts[i] / cols) === Math.floor(starts[i + length - 1] / cols)
  )
    return;
  for (let j = i + 1; j < i + length; j++) {
    const row = Math.floor(starts[j] / cols);
    if (starts[j - 1] < row * cols) skipped[row] = i + length - j;
  }
}

// Only overlapping occurrences can change alignment when a chain of
// matches extends outside the viewport. Refresh these on content changes,
// never on a plain scroll. Do not move the user's selection.
export function refreshWraps(term: Terminal, query: string, skipped: number[]) {
  skipped.length = 0;
  query = compose(query);
  if (query.length < 2) return;
  // A proper prefix can also be a suffix without the whole query
  // being periodic (e.g. "aba"). Compute the longest such prefix.
  const prefix = new Uint32Array(query.length);
  for (let i = 1; i < query.length; i++) {
    let size = prefix[i - 1];
    while (size && query[i] !== query[size]) size = prefix[size - 1];
    prefix[i] = size + Number(query[i] === query[size]);
  }
  if (!prefix[query.length - 1]) return;
  const buffer = term.buffer.active;
  for (let start = 0; start < buffer.length;) {
    let end = start + 1;
    while (buffer.getLine(end)?.isWrapped) end++;
    if (end > start + 1)
      scanMatches(term, query, start, end, (starts, _, i) =>
        rememberWraps(term.cols, starts, i, query.length, skipped),
      );
    start = end;
  }
}

// Selects a match and says which one it is. A new search (0) starts at the
// newest match, as in Ghostty and iTerm2: it is the one nearest to the live
// output. A step goes to the next older (-1) or newer (1) one. "stay" counts
// again after the text changed. It keeps the match and the scroll position,
// and takes the nearest match when its own has gone.
export function findTerminal(
  term: Terminal,
  query: string,
  step: -1 | 0 | 1 | "stay",
  skipped?: number[],
) {
  if (skipped) skipped.length = 0;
  query = compose(query);
  if (!query) {
    term.clearSelection();
    return "";
  }
  const current = term.getSelectionPosition()?.start;
  const anchor = current && current.y * term.cols + current.x;
  type Hit = { start: number; length: number; index: number };
  let first: Hit | undefined, last: Hit | undefined;
  let before: Hit | undefined, same: Hit | undefined, after: Hit | undefined;
  let count = 0;

  scanMatches(term, query, 0, term.buffer.active.length, (starts, ends, i) => {
    const start = starts[i];
    if (skipped) rememberWraps(term.cols, starts, i, query.length, skipped);
    last = {
      start,
      length: ends[i + query.length - 1] - start,
      index: ++count,
    };
    first ??= last;
    if (anchor === undefined) return;
    if (start < anchor) before = last;
    else if (start === anchor) same = last;
    else after ??= last;
  });
  const hit =
    step === 1
      ? (after ?? first)
      : step === -1
        ? (before ?? last)
        : step === "stay"
          ? (same ?? before ?? after ?? last)
          : last;
  if (!hit) {
    term.clearSelection();
    const none = noMatches(query, (query) => {
      let found = false;
      const { length } = term.buffer.active;
      scanMatches(term, query, 0, length, () => (found = true));
      return found;
    });
    // A program that fills the screen, such as an agent, keeps what went out
    // of view to itself.
    return none === "No matches" && term.buffer.active.type === "alternate"
      ? "No matches on this screen"
      : none;
  }
  const row = Math.floor(hit.start / term.cols);
  term.select(hit.start % term.cols, row, hit.length);
  if (step !== "stay") showRow(term, row);
  return `${hit.index} of ${count}`;
}

function showRow(term: Terminal, row: number) {
  const top = Math.max(0, row - Math.floor(term.rows / 2));
  // xterm scrolls from a place in pixels, and keeps the pixels of the old
  // font size. The first call can miss and puts that right for the second.
  term.scrollToLine(top);
  term.scrollToLine(top);
}

export function matchInView(term: Terminal) {
  const row = term.getSelectionPosition()?.start.y;
  const top = term.buffer.active.viewportY;
  return row !== undefined && row >= top && row < top + term.rows;
}

export function showMatch(term: Terminal) {
  const row = term.getSelectionPosition()?.start.y;
  if (row !== undefined && !matchInView(term)) showRow(term, row);
}

// A new size wraps the rows again and takes the selection away. Remember the
// current match by its line and its place in the text of that line, which
// stay the same. Call the result after the new size to select it again.
export function holdMatch(term: Terminal, query: string) {
  query = compose(query);
  const buffer = term.buffer.active;
  const selection = term.getSelectionPosition();
  if (!query || !selection) return () => {};
  const { start: current, end: last } = selection;
  const from = current.y * term.cols + current.x;
  const size = last.y * term.cols + last.x - from;
  const matches = (
    line: number,
    visit: (start: number, length: number, index: number) => void,
  ) => {
    let end = line + 1;
    while (buffer.getLine(end)?.isWrapped) end++;
    scanMatches(term, query, line, end, (starts, ends, i) =>
      visit(starts[i], ends[i + query.length - 1] - starts[i], i),
    );
  };
  let line = current.y;
  while (line > 0 && buffer.getLine(line)?.isWrapped) line--;
  let place: number | undefined;
  matches(line, (start, length, index) => {
    if (start === from && length === size) place = index;
  });
  if (place === undefined) return () => {};
  const mark = term.registerMarker(line - buffer.baseY - buffer.cursorY);
  return () => {
    if (mark.line >= 0)
      matches(mark.line, (start, length, index) => {
        if (index === place)
          term.select(start % term.cols, Math.floor(start / term.cols), length);
      });
    mark.dispose();
  };
}
