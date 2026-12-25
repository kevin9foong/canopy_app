import { expect, it } from "vitest";
import {
  equalize,
  layout,
  leaves,
  nudge,
  resize,
  split,
  type Tree,
} from "./splits";

it("moves the divider of the nearest split on an axis, within limits", () => {
  // 1 | (2 above 3)
  const tree = split(split(1, 1, 2, "x"), 2, 3, "y");
  const ratios = (t: Tree): number[] =>
    typeof t === "number"
      ? []
      : [t.ratio, ...ratios(t.first), ...ratios(t.second)];
  // Pane 3 sits in the column split, and in the row split around it.
  expect(ratios(nudge(tree, 3, "y", 0.05))).toEqual([0.5, 0.55]);
  expect(ratios(nudge(tree, 3, "x", -0.05))).toEqual([0.45, 0.5]);
  // Pane 1 has no split above or below it.
  expect(nudge(tree, 1, "y", 0.05)).toBe(tree);
  let pushed = tree;
  for (let n = 0; n < 20; n++) pushed = nudge(pushed, 1, "x", 0.05);
  expect(ratios(pushed)[0]).toBe(0.9);
  expect(nudge(pushed, 1, "x", 0.05)).toBe(pushed);
});

it("stops a keyboard resize where the layout stops the divider", () => {
  // 1 | 2 in a narrow window: each pane keeps its smallest width.
  const size = { width: 400, height: 300 };
  const at = (t: Tree) =>
    layout(t, size.width, size.height).dividers[0].position;
  let pushed: Tree = split(1, 1, 2, "x");
  for (let n = 0; n < 20; n++) pushed = nudge(pushed, 1, "x", -0.05, size);
  const stop = at(pushed);
  expect(stop).toBe(160);
  expect(nudge(pushed, 1, "x", -0.05, size)).toBe(pushed);
  // One press the other way moves the divider at once.
  expect(at(nudge(pushed, 1, "x", 0.05, size))).toBeGreaterThan(stop);
});

it("gives panes in one row the same width", () => {
  // 1 | 2 | 3, made by two splits: the first holds two of the three.
  const row = split(split(1, 1, 2, "x"), 2, 3, "x");
  const uneven = nudge(row, 1, "x", 0.2);
  const spread = (t: Tree) => {
    const widths = layout(t, 916, 300).panes.map((p) => p.width);
    return Math.max(...widths) - Math.min(...widths);
  };
  expect(spread(uneven)).toBeGreaterThan(300);
  const even = equalize(uneven);
  // The dividers take a few pixels that the shares do not count.
  expect(spread(even)).toBeLessThan(8);
  expect(equalize(even)).toBe(even);
  expect(equalize(1)).toBe(1);
});

it("adds siblings in reading order without mutating the original tree", () => {
  const original = split(1, 1, 2, "x");
  const nested = split(split(original, 1, 3, "y"), 3, 4, "x");
  expect(leaves(original)).toEqual([1, 2]);
  expect(leaves(nested)).toEqual([1, 3, 4, 2]);
  expect(split(nested, 99, 5, "y")).toBe(nested);
  const { panes, dividers } = layout(nested, 824, 408);
  expect(dividers).toHaveLength(3);
  expect(panes).toEqual([
    { id: 1, left: 0, top: 0, width: 408, height: 200 },
    { id: 3, left: 0, top: 208, width: 200, height: 200 },
    { id: 4, left: 208, top: 208, width: 200, height: 200 },
    { id: 2, left: 416, top: 0, width: 408, height: 408 },
  ]);
});

it("reserves the entire nested minimum when the viewport overflows", () => {
  const nested = split(split(split(1, 1, 2, "y"), 2, 3, "x"), 3, 4, "y");
  const { panes, width, height } = layout(nested, 80, 40);
  expect([width, height]).toEqual([328, 316]);
  expect(panes.map((p) => [p.width, p.height])).toEqual([
    [328, 100],
    [160, 208],
    [160, 100],
    [160, 100],
  ]);
});

it("clamps repeated changes on both axes and preserves ratios across viewport changes", () => {
  let tree: Tree = split(split(split(1, 1, 2, "x"), 1, 3, "x"), 2, 4, "y");
  for (let i = 0; i < 100; i++) {
    const { dividers } = layout(tree, 909, 503);
    const target = dividers[i % 3];
    tree = resize(tree, target, i % 2 ? 9999 : -100);
    const { panes, dividers: next } = layout(tree, 909, 503);
    expect(next[i % 3].position).toBe(i % 2 ? target.max : target.min);
    expect(panes.every((p) => p.width >= 160 && p.height >= 100)).toBe(true);
    expect(panes[0].width + panes[1].width + panes[2].width + 16).toBe(909);
    expect(panes[2].height + panes[3].height + 8).toBe(503);
  }
  tree = resize(tree, layout(tree, 908, 503).dividers[0], 540);
  expect(layout(tree, 496, 503).panes[2].width).toBe(160);
  expect(layout(tree, 1208, 503).panes[2].width).toBe(480);
});
