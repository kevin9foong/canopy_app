import { lexer, walkTokens } from "marked";
import { diagramStart } from "./preview-text";

/** Where a diagram that an agent wrote is among the rows of a screen. */
export type DiagramRows = {
  /** The diagram as the agent wrote it. */
  source: string;
  /** The first and the last row that show it, with the name of its language
   * above it and the scroll bar of the agent under it. */
  first: number;
  last: number;
  /** How many of its rows are above the first one and under the last one,
   * where the program does not show them. */
  above: number;
  below: number;
  /** The column that it starts at. */
  indent: number;
};

/** The Mermaid diagrams in the replies of agents, each one time. */
export function diagramsIn(replies: readonly string[]): string[] {
  const found = new Set<string>();
  for (const reply of replies)
    void walkTokens(lexer(reply), (token) => {
      if (token.type !== "code" || !/^mermaid\b/i.test(token.lang ?? ""))
        return;
      const source = (token.text as string).trim();
      if (source) found.add(source);
    });
  return [...found];
}

const label = /^(?:[⏺●•]\s+)?(?:`{3,}\s*)?mermaid$/i;
const closing = /^`{3,}$/;
/** Claude Code draws this under code that is wider than its column. */
const scrollBar = /^←\s*[━─═]+\s*→$/;
/** The edge of the input box, or of another part of the screen. */
const edge = /^[─━═╭╰┌└▔▁]{8,}/;

/**
 * How many rows from a row on show one line, or 0 when they do not. An agent
 * cuts a line that is too long and ends it with "…", or goes on with it in
 * the next row.
 */
function rowsOf(line: string, rows: readonly string[], at: number): number {
  let rest = line;
  for (let row = at; row < rows.length; row++) {
    const shown = rows[row];
    if (shown === rest) return row - at + 1;
    if (!shown) return 0;
    if (shown.endsWith("…") && rest.startsWith(shown.slice(0, -1).trimEnd()))
      return row - at + 1;
    // A few letters can start many lines.
    if (shown.length < 8 || !rest.startsWith(shown)) return 0;
    rest = rest.slice(shown.length).trimStart();
  }
  return 0;
}

/**
 * The diagrams on a screen, of those that agents wrote. A diagram counts only
 * when all of it is there, or when the rest of it is past an end of the rows
 * or behind the input box of the agent. Text that goes on another way is
 * another diagram, or this one while the agent still writes it.
 */
export function findDiagrams(
  text: readonly string[],
  sources: readonly string[],
): DiagramRows[] {
  const rows = text.map((row) => row.trim());
  const written = sources.map((source) => ({
    source,
    lines: source.split("\n").map((line) => line.trim()),
  }));
  const cutAbove = (row: number) =>
    row === 0 || (row < 4 && (!rows[row - 1] || edge.test(rows[row - 1])));
  const cutBelow = (row: number) => {
    let next = row;
    while (next < rows.length && !rows[next]) next++;
    return (
      row >= rows.length || (next - row < 2 && edge.test(rows[next] ?? ""))
    );
  };
  const found: DiagramRows[] = [];
  for (let at = 0; at < rows.length; at++) {
    if (!rows[at]) continue;
    let best: DiagramRows | undefined;
    for (const { source, lines } of written) {
      for (let from = 0; from < (cutAbove(at) ? lines.length : 1); from++) {
        let row = at;
        let line = from;
        let count = 0;
        for (; line < lines.length; line++) {
          const taken = rowsOf(lines[line], rows, row);
          if (!taken) break;
          if (lines[line]) count++;
          row += taken;
        }
        const whole = line === lines.length;
        if (!whole && !cutBelow(row)) continue;
        // A line or two can be in more than one diagram.
        if (count < (from || !whole ? 3 : 1)) continue;
        if (best && best.last - best.first >= row - 1 - at) continue;
        best = {
          source,
          first: at,
          last: row - 1,
          above: from,
          below: lines.length - line,
          indent: 0,
        };
      }
    }
    if (!best) continue;
    best.indent = Math.min(
      ...text
        .slice(best.first, best.last + 1)
        .filter((row) => row.trim())
        .map((row) => row.search(/\S/)),
    );
    // The row of the label can hold the mark of the reply too. That mark
    // stays in view, so the label does.
    if (!best.above && label.test(rows[best.first - 1] ?? "")) {
      if (/^(?:`|mermaid)/i.test(rows[best.first - 1])) best.first--;
    }
    if (!best.below) {
      const under = rows[best.last + 1] ?? "";
      if (scrollBar.test(under) || closing.test(under)) best.last++;
    }
    found.push(best);
    at = best.last;
  }
  return found;
}

/** The rows that start a diagram which is not among the found ones, as one
 * text, or nothing when there is no such diagram. */
export function unknownDiagram(
  text: readonly string[],
  found: readonly DiagramRows[],
): string {
  const starts = text.flatMap((row, at) => {
    const line = row.trim();
    const starts =
      line.length < 200 &&
      // A word such as "pie" needs the label above it.
      (label.test(line) || (/[\sA-Z]/.test(line) && diagramStart.test(line)));
    // The label above a diagram that was found belongs to it.
    return starts &&
      !found.some(({ first, last }) => at >= first - 1 && at <= last)
      ? [line + "\n" + (text[at + 1] ?? "").trim()]
      : [];
  });
  return starts.join("\n");
}

/** A text from the screen with its diagrams as the agent wrote them. */
export function restoreDiagrams(
  text: string,
  sources: readonly string[],
): string {
  const rows = text.split("\n");
  const found = findDiagrams(rows, sources);
  for (const { source, first, last } of found.reverse())
    rows.splice(
      first,
      last - first + 1,
      "",
      "```mermaid",
      ...source.split("\n"),
      "```",
      "",
    );
  return rows.join("\n");
}
