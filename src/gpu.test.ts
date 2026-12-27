import { expect, test, vi } from "vitest";
import { cellSpacing, contextPool } from "./gpu";

// The add-on reads the browser when it loads.
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: class {} }));

function pane(shown: boolean) {
  const holder = { shown, inView: () => holder.shown, release: vi.fn() };
  return holder;
}

test("only the panes that were in view last keep a context", () => {
  const pool = contextPool(12, 2);
  const panes = [1, 2, 3, 4].map(() => pane(false));
  for (const holder of panes) {
    holder.shown = true;
    pool.claim(holder);
    holder.shown = false;
  }
  expect(panes[0].release).toHaveBeenCalledOnce();
  for (const holder of panes.slice(1))
    expect(holder.release).not.toHaveBeenCalled();
  // The second pane comes in view again, so the third one is the older.
  panes[1].shown = true;
  pool.claim(panes[1]);
  pool.claim(pane(true));
  for (const holder of panes.slice(1))
    expect(holder.release).not.toHaveBeenCalled();
});

test("panes in view keep their contexts when there is none to spare", () => {
  const pool = contextPool(3, 2);
  const hidden = pane(false);
  const panes = [pane(true), pane(true)];
  for (const holder of [hidden, ...panes])
    expect(pool.claim(holder)).toBe(true);
  const third = pane(true);
  expect(pool.claim(third)).toBe(true);
  expect(hidden.release).toHaveBeenCalledOnce();
  const late = pane(true);
  expect(pool.claim(late)).toBe(false);
  for (const holder of panes) expect(holder.release).not.toHaveBeenCalled();
  // One that asks again has its context already.
  expect(pool.claim(panes[0])).toBe(true);
  pool.free(panes[1]);
  expect(pool.claim(late)).toBe(true);
});

test("a cell gets the whole number of pixels nearest to the glyph", () => {
  // JetBrains Mono at 14 px is 8.4 px wide.
  const width = (glyph: number, ratio: number) =>
    Math.floor(glyph * ratio) + cellSpacing(glyph, ratio);
  expect(width(8.4, 2)).toBe(17);
  expect(width(8.4, 1)).toBe(8);
  expect(width(7.8, 2)).toBe(16);
  expect(width(9, 2)).toBe(18);
});
