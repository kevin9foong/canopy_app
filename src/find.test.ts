import type { Terminal } from "@xterm/xterm";
import { expect, it, vi } from "vitest";
import {
  findTerminal,
  refreshWraps,
  textMatches,
  visibleMatches,
} from "./find";

// Model the specific clusters and widths used below, including the empty
// continuation cell of a wide glyph and xterm's reusable cell argument.
function line(text: string, isWrapped = false) {
  const cells: { chars: string; width: number }[] = [];
  for (const chars of text.match(/.\p{M}*/gu) ?? []) {
    const width = /[界🙂]/u.test(chars) ? 2 : 1;
    cells.push({ chars, width });
    if (width === 2) cells.push({ chars: "", width: 0 });
  }
  return {
    isWrapped,
    translateToString: () => text,
    getCell(col: number, target = {}) {
      const { chars, width } = cells[col] ?? { chars: "", width: 1 };
      return Object.assign(target, {
        getWidth: () => width,
        getChars: () => chars,
      });
    },
  };
}

function terminal(
  cols: number,
  lines: ReturnType<typeof line>[],
  rows = lines.length,
) {
  const active = {
    viewportY: 0,
    length: lines.length,
    getNullCell: () => ({}),
    getLine: vi.fn((row: number) => lines[row]),
  };
  let selection: { start: { x: number; y: number } } | undefined;
  const select = vi.fn((x: number, y: number, _length: number) => {
    selection = { start: { x, y } };
  });
  const scrollToLine = vi.fn();
  const term = {
    cols,
    rows,
    buffer: { active },
    select,
    scrollToLine,
    getSelectionPosition: () => selection,
    clearSelection: () => {
      selection = undefined;
    },
  } as unknown as Terminal;
  return { term, active, select, scrollToLine };
}

it("paints all literal hits including the selected one without moving it", () => {
  const { term, select, scrollToLine } = terminal(10, [line("x. ax a.a.")]);
  expect(findTerminal(term, "a.", 0)).toBe("2 of 2");
  expect(select).toHaveBeenLastCalledWith(8, 0, 2);
  scrollToLine.mockClear();
  expect(visibleMatches(term, "a.")).toEqual([
    { row: 0, col: 6, width: 2 },
    { row: 0, col: 8, width: 2 },
  ]);
  expect(select).toHaveBeenCalledTimes(1);
  expect(scrollToLine).not.toHaveBeenCalled();
  expect(findTerminal(term, "a.", -1)).toBe("1 of 2");
  expect(select).toHaveBeenLastCalledWith(6, 0, 2);
  expect(findTerminal(term, "a.", -1)).toBe("2 of 2");
  expect(findTerminal(term, "a.", 1)).toBe("1 of 2");
  expect(findTerminal(term, "missing", 0)).toBe("No matches");
  expect(term.getSelectionPosition()).toBeUndefined();
});

it("says when only a capital letter hides the match", () => {
  const { term } = terminal(9, [line("an error")]);
  expect(findTerminal(term, "Error", 0)).toBe("No matches. Try small letters.");
  expect(findTerminal(term, "Errors", 0)).toBe("No matches");
  expect(findTerminal(term, "error", 0)).toBe("1 of 1");
});

it("counts again without a move while its match is there", () => {
  const lines = [line("foo a"), line("foo b"), line("foo c")];
  const { term, active, select, scrollToLine } = terminal(5, lines);
  findTerminal(term, "foo", 0);
  expect(findTerminal(term, "foo", -1)).toBe("2 of 3");
  scrollToLine.mockClear();
  lines.push(line("foo d"));
  active.length++;
  expect(findTerminal(term, "foo", "stay")).toBe("2 of 4");
  expect(select).toHaveBeenLastCalledWith(0, 1, 3);
  // The program wrote over the match. The older one is the nearest.
  lines[1] = line("bar");
  expect(findTerminal(term, "foo", "stay")).toBe("1 of 3");
  lines[0] = line("bar");
  expect(findTerminal(term, "foo", "stay")).toBe("1 of 2");
  expect(select).toHaveBeenLastCalledWith(0, 2, 3);
  expect(scrollToLine).not.toHaveBeenCalled();
});

it("clips soft wraps at both viewport edges and keeps hard breaks separate", () => {
  const { term, active, select } = terminal(
    4,
    [line("xxxA"), line("BxxA", true), line("BxxA"), line("Bxxx", true)],
    2,
  );
  active.viewportY = 1;
  expect(visibleMatches(term, "AB")).toEqual([
    { row: 0, col: 0, width: 1 },
    { row: 1, col: 3, width: 1 },
  ]);
  expect(findTerminal(term, "AB", -1)).toBe("2 of 2");
  expect(select).toHaveBeenLastCalledWith(3, 2, 2);
});

it("maps UTF-16 to display columns and skips wide wrap padding in highlights", () => {
  const { term, select } = terminal(6, [
    line("🙂e\u0301xy"),
    line("界🙂e\u0301!", true),
  ]);
  const query = "y界🙂e\u0301";
  expect(visibleMatches(term, query)).toEqual([
    { row: 0, col: 4, width: 1 },
    { row: 1, col: 0, width: 5 },
  ]);
  expect(findTerminal(term, query, 0)).toBe("1 of 1");
  expect(select).toHaveBeenLastCalledWith(4, 0, 7);
});

it("reads fresh cells after scrolling and replacement, clearing empty and missing queries", () => {
  const lines = [line("foo"), line("xfoo")];
  const { term, active } = terminal(4, lines, 1);
  expect(visibleMatches(term, "foo")).toEqual([{ row: 0, col: 0, width: 3 }]);
  active.viewportY++;
  expect(visibleMatches(term, "foo")).toEqual([{ row: 0, col: 1, width: 3 }]);
  expect(visibleMatches(term, "")).toEqual([]);
  lines[1] = line("bar");
  expect(visibleMatches(term, "foo")).toEqual([]);
  expect(visibleMatches(term, "bar")).toEqual([{ row: 0, col: 0, width: 3 }]);
});

it("recomputes segments after the same text reflows to narrower rows", () => {
  const lines = [line("xxxfoo"), line("")];
  const { term } = terminal(6, lines);
  expect(visibleMatches(term, "foo")).toEqual([{ row: 0, col: 3, width: 3 }]);
  lines[0] = line("xxxf");
  lines[1] = line("oo", true);
  Object.assign(term, { cols: 4 });
  expect(visibleMatches(term, "foo")).toEqual([
    { row: 0, col: 3, width: 1 },
    { row: 1, col: 0, width: 2 },
  ]);
});

it("aligns non-overlapping repeats with counted navigation across a wrap", () => {
  const { term, active, select } = terminal(
    3,
    [line("aaa"), line("aaa", true)],
    1,
  );
  active.viewportY = 1;
  expect(visibleMatches(term, "aa")).toEqual([
    { row: 0, col: 0, width: 1 },
    { row: 0, col: 1, width: 2 },
  ]);
  expect(findTerminal(term, "aa", 0)).toBe("3 of 3");
  expect(findTerminal(term, "aa", -1)).toBe("2 of 3");
  expect(select).toHaveBeenLastCalledWith(2, 0, 2);
});

it.each(["ab", "aa"])(
  "limits reads for %s inside a long wrapped line",
  (query) => {
    const text = query[1] + "xxa";
    const lines = Array(10000).fill(line(text, true));
    lines[0] = line(text);
    const { term, active } = terminal(4, lines, 2);
    active.viewportY = 5000;
    expect(visibleMatches(term, query)).toEqual([
      { row: 0, col: 0, width: 1 },
      { row: 0, col: 3, width: 1 },
      { row: 1, col: 0, width: 1 },
      { row: 1, col: 3, width: 1 },
    ]);
    for (const [row] of active.getLine.mock.calls) {
      expect(row).toBeGreaterThanOrEqual(4997);
      expect(row).toBeLessThanOrEqual(5004);
    }
  },
);

it("bounds scroll work even when a repeated match spans every row", () => {
  const lines = Array(1000).fill(line("aaa", true));
  lines[0] = line("aaa");
  const { term, active } = terminal(3, lines, 1);
  const skipped: number[] = [];
  expect(findTerminal(term, "aa", 0, skipped)).toBe("1500 of 1500");
  active.viewportY = 998;
  for (const mutate of [false, true]) {
    if (mutate) {
      skipped.length = 0;
      refreshWraps(term, "aa", skipped);
    }
    active.getLine.mockClear();
    expect(visibleMatches(term, "aa", skipped)).toEqual([
      { row: 0, col: 0, width: 2 },
      { row: 0, col: 2, width: 1 },
    ]);
    expect(active.getLine.mock.calls.every(([row]) => row >= 997)).toBe(true);
  }
  active.viewportY = 999;
  active.getLine.mockClear();
  expect(visibleMatches(term, "aa", skipped)).toEqual([
    { row: 0, col: 0, width: 1 },
    { row: 0, col: 1, width: 2 },
  ]);
  expect(active.getLine.mock.calls.every(([row]) => row >= 998)).toBe(true);
});

it("refreshes partial overlaps after replacing a wrapped line", () => {
  const lines = Array.from({ length: 6 }, (_, i) => line("xxx", i > 0));
  const { term, active } = terminal(3, lines, 1);
  const skipped: number[] = [];
  expect(findTerminal(term, "aba", 0, skipped)).toBe("No matches");
  lines.forEach((_, i) => (lines[i] = line(i % 2 ? "bab" : "aba", i > 0)));
  active.viewportY = 4;
  refreshWraps(term, "aba", skipped);
  expect(visibleMatches(term, "aba", skipped)).toEqual([
    { row: 0, col: 0, width: 3 },
  ]);
  expect(findTerminal(term, "aba", 0)).toBe("4 of 4");
});

it("finds an accented letter in both of its forms", () => {
  const lines = [line("cafe\u0301 界e\u0301x caf\u00e9 cafe")];
  const { term, select } = terminal(24, lines);
  for (const query of ["caf\u00e9", "cafe\u0301"]) {
    expect(findTerminal(term, query, 0)).toBe("2 of 2");
    expect(select).toHaveBeenLastCalledWith(10, 0, 4);
    expect(findTerminal(term, query, -1)).toBe("1 of 2");
    expect(select).toHaveBeenLastCalledWith(0, 0, 4);
    expect(visibleMatches(term, query)).toEqual([
      { row: 0, col: 0, width: 4 },
      { row: 0, col: 10, width: 4 },
    ]);
  }
  // The cells after a composed letter keep their columns.
  expect(visibleMatches(term, "\u00e9x")).toEqual([
    { row: 0, col: 7, width: 2 },
  ]);
  expect(findTerminal(term, "cafe", 0)).toBe("2 of 2");
});

it("ignores case until the search has a capital letter", () => {
  const { term } = terminal(24, [line("Error: error ERROR İstanbul")]);
  expect(findTerminal(term, "error", 0)).toBe("3 of 3");
  expect(findTerminal(term, "Error", 0)).toBe("1 of 1");
  expect(findTerminal(term, "ERROR", 0)).toBe("1 of 1");
  // A letter whose small form is longer keeps its place: the columns of
  // the letters after it stay right.
  const { term: wide, select } = terminal(24, [line("İİ Stanbul")]);
  expect(findTerminal(wide, "stanbul", 0)).toBe("1 of 1");
  expect(select).toHaveBeenLastCalledWith(3, 0, 7);
});

it("finds text after a letter that grows when it is composed", () => {
  // U+0958 is one unit as written and two when composed.
  const { term } = terminal(20, [
    line("\u0958\u0958\u0958 \u0939\u093f\u0902\u0926\u0940"),
  ]);
  expect(findTerminal(term, "\u0926\u0940", 0)).toBe("1 of 1");
});

it("finds a word in a text, with its case only when a capital asks for it", () => {
  const text = "An error, an Error and ERRORS.";
  expect(textMatches(text, "error")).toEqual([3, 13, 23]);
  expect(textMatches(text, "Error")).toEqual([13]);
  expect(textMatches("aaaa", "aa")).toEqual([0, 2]);
  expect(textMatches(text, "")).toEqual([]);
});
