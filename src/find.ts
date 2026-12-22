import type { Terminal } from "@xterm/xterm";

// Search a fresh snapshot on each gesture. Keep offsets for just one logical
// line, since UTF-16 offsets and terminal columns differ for wide/combined cells.
export function findTerminal(term: Terminal, query: string, step: number) {
  if (!query) {
    term.clearSelection();
    return "";
  }
  const buffer = term.buffer.active;
  const cell = buffer.getNullCell();
  const current = term.getSelectionPosition()?.start;
  const anchor = current && step ? current.y * term.cols + current.x : -1;
  type Hit = { start: number; length: number; index: number };
  let first: Hit | undefined, last: Hit | undefined, next: Hit | undefined;
  let count = 0;
  for (let row = 0; row < buffer.length;) {
    let text = "";
    const starts: number[] = [],
      ends: number[] = [];
    do {
      const line = buffer.getLine(row)!;
      const wraps = buffer.getLine(row + 1)?.isWrapped;
      const limit = wraps ? Infinity : line.translateToString(true).length;
      const base = text.length;
      for (let col = 0; col < term.cols && text.length - base < limit; col++) {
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
        const chars = cell.getChars() || " ";
        text += chars;
        const start = row * term.cols + col;
        for (let i = 0; i < chars.length; i++) {
          starts.push(start);
          ends.push(start + cell.getWidth());
        }
      }
      row++;
    } while (buffer.getLine(row)?.isWrapped);

    for (
      let i = text.indexOf(query);
      i >= 0;
      i = text.indexOf(query, i + query.length)
    ) {
      const start = starts[i];
      last = {
        start,
        length: ends[i + query.length - 1] - start,
        index: ++count,
      };
      first ??= last;
      if (step < 0 ? start < anchor : !next && start > anchor) next = last;
    }
  }
  const hit = next ?? (step < 0 ? last : first);
  if (!hit) {
    term.clearSelection();
    return "No matches";
  }
  const row = Math.floor(hit.start / term.cols);
  term.select(hit.start % term.cols, row, hit.length);
  term.scrollToLine(Math.max(0, row - Math.floor(term.rows / 2)));
  return `${hit.index} of ${count}`;
}
