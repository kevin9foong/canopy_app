import { afterEach, expect, test, vi } from "vitest";
import {
  defaults,
  letters,
  loadKeymap,
  mappedAction,
  parseKeymap,
  saveKeymap,
  storageKey,
} from "./keymap";

const custom = { new: "H", menu: "K", right: "L", down: "Y", zoom: "G" };
const chord = {
  key: "H",
  ctrlKey: true,
  shiftKey: true,
  altKey: false,
  metaKey: false,
  isComposing: false,
};

test("keep the original five bindings and restrict choices to available letters", () => {
  expect(defaults).toEqual({
    new: "T",
    menu: "P",
    right: "D",
    down: "E",
    zoom: "Z",
  });
  expect([...letters].sort().join("")).toBe("DEGHKLMPTYZ");
  const swapped = { ...defaults, new: defaults.menu, menu: defaults.new };
  for (const keys of [swapped, custom, { ...custom, new: "M" }])
    expect(parseKeymap(JSON.stringify(keys))).toEqual(keys);
});

test("discard the entire mapping on malformed data, missing or extra actions, conflicts or invalid letters", () => {
  for (const raw of [
    null,
    "{",
    "null",
    "42",
    "[]",
    JSON.stringify("H"),
    JSON.stringify({ ...custom, menu: undefined }),
    JSON.stringify({ ...custom, menu: undefined, unknown: "K" }),
    JSON.stringify({ ...custom, command: "pwd" }),
    JSON.stringify({ ...custom, ["__proto__"]: {} }),
    ...["K", "C", "V", "W", "h", "H ", "HH", "Ｈ", 0, null, ["H"]].map(
      (value) => JSON.stringify({ ...custom, new: value }),
    ),
  ])
    expect(parseKeymap(raw), String(raw)).toEqual(defaults);
});

test("dispatch the active mapping in either case and release the old bindings", () => {
  for (const keys of [defaults, custom])
    for (const [action, key] of Object.entries(keys)) {
      expect(mappedAction(keys, { ...chord, key })).toBe(action);
      expect(mappedAction(keys, { ...chord, key: key.toLowerCase() })).toBe(
        action,
      );
    }
  for (const key of Object.values(defaults))
    expect(mappedAction(custom, { ...chord, key })).toBeUndefined();
});

test("leave other modifiers, composition, clipboard shortcuts and unrelated keys alone", () => {
  for (const change of [
    { ctrlKey: false },
    { shiftKey: false },
    { altKey: true },
    { metaKey: true },
    { isComposing: true },
    ...["C", "V", "M", "Tab", "Dead", "Process", "K", "Ｈ", "HH"].map(
      (key) => ({ key }),
    ),
  ])
    expect(mappedAction(custom, { ...chord, ...change })).toBeUndefined();
});

afterEach(() => vi.unstubAllGlobals());

function profile() {
  const data = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  };
  vi.stubGlobal("window", { localStorage });
  return data;
}

test("persist only validated mappings in the current profile and remove them on reset", () => {
  const data = profile();
  expect(storageKey).toBe("canopy.shortcuts.v1");
  data.set(storageKey, "{");
  expect(loadKeymap()).toEqual(defaults);
  expect(saveKeymap(custom)).toBe(true);
  expect(JSON.parse(data.get(storageKey)!)).toEqual(custom);
  const extra = { ...custom, command: "pwd" };
  for (const invalid of [
    extra,
    { ...custom, new: "K" },
    { ...custom, new: "V" },
  ])
    expect(saveKeymap(invalid)).toBe(false);
  expect(loadKeymap()).toEqual(custom);
  expect(saveKeymap({ ...defaults })).toBe(true);
  expect(data.has(storageKey)).toBe(false);
  expect(loadKeymap()).toEqual(defaults);
});

function denied(): never {
  throw new Error("Storage denied");
}

test("handle denied access to localStorage as well as failed reads, writes and resets", () => {
  for (const window of [
    {
      get localStorage() {
        return denied();
      },
    },
    { localStorage: { getItem: denied, setItem: denied, removeItem: denied } },
  ]) {
    vi.stubGlobal("window", window);
    expect(loadKeymap()).toEqual(defaults);
    expect(saveKeymap(custom)).toBe(false);
    expect(saveKeymap(defaults)).toBe(false);
  }
});
