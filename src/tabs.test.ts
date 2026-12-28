import { afterEach, expect, test, vi } from "vitest";
import { dragSteps, slotsPassed, type Tab } from "./tabs";
import { loadNavigation, navigationKey, saveNavigation } from "./navigation";

const tab = (id: number, section?: string): Tab => ({
  id,
  label: "Terminal " + id,
  current: false,
  working: false,
  done: false,
  bell: false,
  ended: false,
  panes: 1,
  section,
});

test("a dragged tab stays among the tabs of its section", () => {
  const tabs = [tab(1), tab(2), tab(3), tab(4, "7/0"), tab(5, "7/0")];
  expect(dragSteps(tabs, 0, 1)).toBe(1);
  expect(dragSteps(tabs, 0, 9)).toBe(2);
  expect(dragSteps(tabs, 2, -9)).toBe(-2);
  expect(dragSteps(tabs, 2, 1)).toBe(0);
  expect(dragSteps(tabs, 3, -1)).toBe(0);
  expect(dragSteps(tabs, 3, 3)).toBe(1);
  expect(dragSteps(tabs, 1, 0)).toBe(0);
});

test("a dragged tab passes each tab at the middle of that tab", () => {
  // The tab in view is wider than the others in a full strip.
  const widths = [100, 100, 120, 100, 100];
  expect(slotsPassed(widths, 0, 49)).toBe(0);
  expect(slotsPassed(widths, 0, 50)).toBe(1);
  expect(slotsPassed(widths, 0, 159)).toBe(1);
  expect(slotsPassed(widths, 0, 160)).toBe(2);
  expect(slotsPassed(widths, 0, 9000)).toBe(4);
  // The wide tab itself, dragged 400px, is over the fourth tab after it
  // only when there is one: it stops at the last.
  expect(slotsPassed([120, 100, 100, 100, 100, 100], 0, 400)).toBe(4);
  expect(slotsPassed(widths, 4, -51)).toBe(-1);
  expect(slotsPassed(widths, 4, -160)).toBe(-2);
  expect(slotsPassed(widths, 2, 0)).toBe(0);
});

afterEach(() => vi.unstubAllGlobals());

test("the navigation choice outlives the platform default", () => {
  const store = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    },
  });
  expect(loadNavigation("mac")).toBe("tabs");
  expect(loadNavigation("other")).toBe("sidebar");
  saveNavigation("sidebar");
  expect(store.get(navigationKey)).toBe("sidebar");
  expect(loadNavigation("mac")).toBe("sidebar");
  saveNavigation("tabs");
  expect(loadNavigation("other")).toBe("tabs");
  store.set(navigationKey, "grid");
  expect(loadNavigation("other")).toBe("sidebar");
});

test("navigation falls back to the default without storage", () => {
  vi.stubGlobal("window", {
    get localStorage(): Storage {
      throw new Error("denied");
    },
  });
  expect(loadNavigation("mac")).toBe("tabs");
  expect(() => saveNavigation("sidebar")).not.toThrow();
});
