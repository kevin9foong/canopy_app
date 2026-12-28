import { afterEach, expect, test, vi } from "vitest";
import { loadWidth, sideWidth, taskSide, terminalsSide } from "./side-edge";

afterEach(() => vi.unstubAllGlobals());

test("a side starts at its first width and keeps to its limits", () => {
  expect(sideWidth(terminalsSide, undefined, 700)).toBe(169);
  expect(sideWidth(terminalsSide, undefined, 1440)).toBe(233);
  expect(sideWidth(taskSide, undefined, 1120)).toBe(400);
  expect(sideWidth(taskSide, undefined, 1440)).toBe(480);
  expect(sideWidth(taskSide, undefined, 2560)).toBe(640);
  expect(sideWidth(terminalsSide, 10, 1440)).toBe(152);
  expect(sideWidth(taskSide, 5000, 1440)).toBe(1120);
});

test("a small window makes a side narrower, not below its least width", () => {
  expect(sideWidth(terminalsSide, 600, 700)).toBe(500);
  expect(sideWidth(terminalsSide, 600, 300)).toBe(152);
});

test("a stored width that is no width counts as no choice", () => {
  const stored = (value: string | null) => {
    vi.stubGlobal("window", { localStorage: { getItem: () => value } });
    return loadWidth(taskSide);
  };
  expect(stored("512")).toBe(512);
  for (const value of [null, "", "wide", "-4", "Infinity"])
    expect(stored(value)).toBeUndefined();
});
