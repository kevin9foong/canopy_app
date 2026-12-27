import { expect, test, vi } from "vitest";
import { cellSpacing, contextPool } from "./gpu";

// The add-on reads the browser when it loads.
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: class {} }));

function pane(shown: boolean) {
  const holder = { shown, inView: () => holder.shown, release: vi.fn() };
  return holder;
}

test("a pane in view takes the context of the one out of view for longest", () => {
  const pool = contextPool(3);
  const [first, second, third] = [pane(true), pane(false), pane(false)];
  for (const holder of [first, second, third]) pool.claim(holder);
  // The second pane was in view again, so the third one is the older.
  pool.claim(second);
  expect(pool.claim(pane(true))).toBe(true);
  expect(third.release).toHaveBeenCalledOnce();
  expect(first.release).not.toHaveBeenCalled();
  expect(second.release).not.toHaveBeenCalled();
});

test("panes in view keep their contexts when there is none to spare", () => {
  const pool = contextPool(2);
  const panes = [pane(true), pane(true)];
  for (const holder of panes) expect(pool.claim(holder)).toBe(true);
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
