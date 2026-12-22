import { expect, it } from "vitest";
import { layout, leaves, resize, split, type Tree } from "./splits";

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
