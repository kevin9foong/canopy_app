/// <reference types="vite/client" />
import { expect, test } from "vitest";
import menuBar from "./main.rs?raw";
import {
  ariaShortcut,
  bindings,
  commands,
  detectPlatform,
  matchCommand,
  shortcutLabel,
  type CommandId,
  type Platform,
} from "./commands";
import { defaults } from "./keymap";

// "Cmd+Shift+D" as the browser reports it on a US keyboard.
function press(chord: string) {
  const parts = chord.split("+");
  const key = parts.pop()!;
  const shift = parts.includes("Shift");
  const letter = key.length === 1;
  return {
    key: letter ? (shift ? key : key.toLowerCase()) : key,
    code: letter ? "Key" + key : key,
    metaKey: parts.includes("Cmd"),
    ctrlKey: parts.includes("Ctrl"),
    altKey: parts.includes("Alt"),
    shiftKey: shift,
    isComposing: false,
  };
}
const match = (chord: string, platform: Platform, keys = defaults) =>
  matchCommand(press(chord), platform, keys);
const ids = Object.keys(commands) as CommandId[];

test("every binding that shipped before macOS support still works on both platforms", () => {
  const original: [string, CommandId][] = [
    ["Ctrl+Shift+B", "board.open"],
    ["Ctrl+Shift+N", "board.draft"],
    ["Ctrl+Shift+T", "terminal.new"],
    ["Ctrl+PageUp", "group.previous"],
    ["Ctrl+PageDown", "group.next"],
    ["Ctrl+Shift+PageUp", "group.move-up"],
    ["Ctrl+Shift+PageDown", "group.move-down"],
    ["Ctrl+Shift+Q", "app.quit"],
    ["Ctrl+Shift+Slash", "help.shortcuts"],
    ["Ctrl+Shift+P", "pane.menu"],
    ["Ctrl+Shift+D", "pane.split-right"],
    ["Ctrl+Shift+E", "pane.split-down"],
    ["Ctrl+Shift+Z", "pane.zoom"],
    ["Ctrl+Shift+F", "terminal.find"],
    ["Ctrl+Shift+ArrowUp", "terminal.prompt-previous"],
    ["Ctrl+Shift+ArrowDown", "terminal.prompt-next"],
    ["Ctrl+Shift+C", "terminal.copy"],
    ["Ctrl+Shift+V", "terminal.paste"],
    ["Ctrl+Equal", "terminal.font-bigger"],
    ["Ctrl+Minus", "terminal.font-smaller"],
    ["Ctrl+Digit0", "terminal.font-reset"],
  ];
  for (const platform of ["mac", "other"] as const)
    for (const [chord, id] of original)
      // macOS has no Quit button to focus: Command+Q quits from the menu bar.
      if (platform === "other" || id !== "app.quit")
        expect(match(chord, platform), `${chord} on ${platform}`).toBe(id);
  expect(match("Ctrl+Shift+Q", "mac")).toBeUndefined();
});

test("macOS adds the Cmd shortcuts people know from other terminals", () => {
  const mac: [string, CommandId][] = [
    ["Cmd+T", "terminal.new"],
    ["Cmd+N", "window.new"],
    ["Cmd+Shift+W", "window.close"],
    ["Cmd+W", "pane.close"],
    ["Cmd+D", "pane.split-right"],
    ["Cmd+Shift+D", "pane.split-down"],
    ["Cmd+Shift+Enter", "pane.zoom"],
    ["Cmd+BracketLeft", "pane.previous"],
    ["Cmd+BracketRight", "pane.next"],
    ["Cmd+Shift+BracketLeft", "group.previous"],
    ["Cmd+Shift+BracketRight", "group.next"],
    ["Cmd+Digit1", "group.select-1"],
    ["Cmd+Digit8", "group.select-8"],
    ["Cmd+Digit9", "group.select-last"],
    ["Cmd+Alt+ArrowLeft", "pane.focus-left"],
    ["Cmd+Alt+ArrowDown", "pane.focus-down"],
    ["Ctrl+Cmd+ArrowLeft", "pane.resize-left"],
    ["Ctrl+Cmd+ArrowDown", "pane.resize-down"],
    ["Ctrl+Cmd+Equal", "pane.equalize"],
    ["Cmd+F", "terminal.find"],
    ["Cmd+G", "terminal.find-next"],
    ["Cmd+Shift+G", "terminal.find-previous"],
    ["Cmd+K", "terminal.clear"],
    ["Cmd+C", "terminal.copy"],
    ["Cmd+V", "terminal.paste"],
    ["Cmd+A", "terminal.select-all"],
    ["Cmd+Equal", "terminal.font-bigger"],
    ["Cmd+Minus", "terminal.font-smaller"],
    ["Cmd+Digit0", "terminal.font-reset"],
    ["Cmd+ArrowUp", "terminal.prompt-previous"],
    ["Cmd+B", "sidebar.toggle"],
    ["Cmd+Shift+S", "tabs.focus"],
    ["Cmd+Shift+B", "board.open"],
    ["Cmd+Slash", "help.shortcuts"],
    ["Cmd+Shift+O", "project.new"],
  ];
  for (const [chord, id] of mac) {
    expect(match(chord, "mac"), chord).toBe(id);
    expect(match(chord, "other"), chord + " on Windows").toBeUndefined();
  }
});

test("Option+Arrow stays with the shell on macOS and moves pane focus on Windows", () => {
  expect(match("Alt+ArrowLeft", "other")).toBe("pane.focus-left");
  expect(match("Alt+ArrowUp", "other")).toBe("pane.focus-up");
  expect(match("Alt+ArrowLeft", "mac")).toBeUndefined();
});

test("keys that shells and full-screen programs need are never taken", () => {
  for (const platform of ["mac", "other"] as const)
    for (const chord of [
      "A",
      "Enter",
      "Tab",
      "Shift+Tab",
      "Escape",
      "ArrowUp",
      "PageUp",
      "Ctrl+C",
      "Ctrl+D",
      "Ctrl+T",
      "Ctrl+W",
      "Ctrl+K",
      "Ctrl+F",
      "Ctrl+B",
      "Ctrl+Z",
      "Alt+B",
      "Alt+F",
      "Alt+Enter",
      "Ctrl+ArrowLeft",
      "Shift+ArrowUp",
      "Ctrl+Alt+Shift+T",
    ])
      expect(match(chord, platform), `${chord} on ${platform}`).toBeUndefined();
});

test("each chord belongs to one command", () => {
  for (const platform of ["mac", "other"] as const) {
    const owners = new Map<string, CommandId>();
    for (const id of ids)
      for (const chord of bindings(id, platform, defaults)) {
        expect(owners.get(chord), `${chord} on ${platform}`).toBeUndefined();
        owners.set(chord, id);
      }
  }
});

test("a letter the user chose replaces the default and wins over a fixed chord", () => {
  const keys = { ...defaults, new: "K", menu: "H" };
  for (const platform of ["mac", "other"] as const) {
    expect(match("Ctrl+Shift+K", platform, keys)).toBe("terminal.new");
    expect(match("Ctrl+Shift+H", platform, keys)).toBe("pane.menu");
    expect(match("Ctrl+Shift+T", platform, keys)).toBeUndefined();
  }
  expect(match("Cmd+T", "mac", keys)).toBe("terminal.new");
});

test("a chosen letter works in either case and only with Ctrl+Shift", () => {
  const keys = { new: "H", menu: "K", right: "L", down: "Y", zoom: "G" };
  const chord = {
    key: "H",
    code: "KeyH",
    ctrlKey: true,
    shiftKey: true,
    altKey: false,
    metaKey: false,
    isComposing: false,
  };
  for (const platform of ["mac", "other"] as const) {
    expect(matchCommand(chord, platform, keys)).toBe("terminal.new");
    expect(matchCommand({ ...chord, key: "h" }, platform, keys)).toBe(
      "terminal.new",
    );
    for (const change of [
      { ctrlKey: false },
      { shiftKey: false },
      { altKey: true },
      { metaKey: true },
      { isComposing: true },
      ...["M", "Dead", "Process", "Ｈ", "HH"].map((key) => ({ key, code: "" })),
    ])
      expect(
        matchCommand({ ...chord, ...change }, platform, keys),
        JSON.stringify(change),
      ).toBeUndefined();
  }
});

test("zoom keys follow the printed character on other layouts and keypads", () => {
  const ctrl = {
    ctrlKey: true,
    metaKey: false,
    altKey: false,
    isComposing: false,
  };
  const event = (key: string, code: string, shiftKey = false) => ({
    ...ctrl,
    key,
    code,
    shiftKey,
  });
  // German layout: "+" is an unshifted key where "]" sits on a US keyboard.
  expect(matchCommand(event("+", "BracketRight"), "other", defaults)).toBe(
    "terminal.font-bigger",
  );
  expect(matchCommand(event("+", "Equal", true), "other", defaults)).toBe(
    "terminal.font-bigger",
  );
  expect(matchCommand(event("+", "NumpadAdd"), "other", defaults)).toBe(
    "terminal.font-bigger",
  );
  expect(matchCommand(event("-", "NumpadSubtract"), "other", defaults)).toBe(
    "terminal.font-smaller",
  );
  expect(matchCommand(event("0", "Numpad0"), "other", defaults)).toBe(
    "terminal.font-reset",
  );
  expect(
    matchCommand(event(")", "Digit0", true), "other", defaults),
  ).toBeUndefined();
});

test("a punctuation key is the character it prints, on any layout", () => {
  const event = (key: string, code: string, shiftKey = false) => ({
    key,
    code,
    shiftKey,
    metaKey: true,
    ctrlKey: false,
    altKey: false,
    isComposing: false,
  });
  const mac = (key: string, code: string, shift = false) =>
    matchCommand(event(key, code, shift), "mac", defaults);
  // German: "-" is where a US keyboard has "/", and "+" where it has "]".
  expect(mac("-", "Slash")).toBe("terminal.font-smaller");
  expect(mac("+", "BracketRight")).toBe("terminal.font-bigger");
  // Dvorak: "=" is where a US keyboard has "]", and "[" where it has "-".
  expect(mac("=", "BracketRight")).toBe("terminal.font-bigger");
  expect(mac("[", "Minus")).toBe("pane.previous");
  expect(mac("]", "Equal")).toBe("pane.next");
  expect(mac("/", "BracketLeft")).toBe("help.shortcuts");
  // A US keyboard, with and without Shift.
  expect(mac("/", "Slash")).toBe("help.shortcuts");
  expect(mac("?", "Slash", true)).toBe("help.shortcuts");
  expect(mac("{", "BracketLeft", true)).toBe("group.previous");
  expect(mac(",", "Comma")).toBe("settings.open");
  // A key that prints none of these characters counts by its place: "ü"
  // on a German keyboard and "х" on a Russian one are where "[" is.
  expect(mac("ü", "BracketLeft")).toBe("pane.previous");
  expect(mac("Ü", "BracketLeft", true)).toBe("group.previous");
  expect(mac("х", "BracketLeft")).toBe("pane.previous");
});

test("a key that prints a letter is that letter, wherever it is", () => {
  const event = (
    key: string,
    code: string,
    held: "metaKey" | "ctrlKey",
    shiftKey = false,
  ) => ({
    key,
    code,
    shiftKey,
    metaKey: held === "metaKey",
    ctrlKey: held === "ctrlKey",
    altKey: false,
    isComposing: false,
  });
  // Dvorak prints "w" where a US keyboard has ",", and "z" where it has "/".
  expect(matchCommand(event("w", "Comma", "metaKey"), "mac", defaults)).toBe(
    "pane.close",
  );
  expect(
    matchCommand(event("z", "Slash", "metaKey"), "mac", defaults),
  ).toBeUndefined();
  // The shell keeps Ctrl+W on both platforms.
  for (const platform of ["mac", "other"] as const)
    expect(
      matchCommand(event("w", "Comma", "ctrlKey"), platform, defaults),
    ).toBeUndefined();
});

test("a mark that needs Shift on a US keyboard does not count without it", () => {
  const event = (key: string, code: string, held: "metaKey" | "ctrlKey") => ({
    key,
    code,
    shiftKey: false,
    metaKey: held === "metaKey",
    ctrlKey: held === "ctrlKey",
    altKey: false,
    isComposing: false,
  });
  // A German keyboard has a key for "<" alone. On macOS, Command with it
  // moves between windows.
  for (const [platform, held] of [
    ["mac", "metaKey"],
    ["other", "ctrlKey"],
  ] as const)
    expect(
      matchCommand(event("<", "IntlBackslash", held), platform, defaults),
    ).toBeUndefined();
  // A French keyboard prints "_" alone on the 8 key.
  expect(
    matchCommand(event("_", "Digit8", "ctrlKey"), "other", defaults),
  ).toBeUndefined();
  // "+" alone still makes the text bigger.
  expect(
    matchCommand(event("+", "BracketRight", "ctrlKey"), "other", defaults),
  ).toBe("terminal.font-bigger");
});

test("nothing matches while an input method is composing", () => {
  expect(
    matchCommand({ ...press("Cmd+T"), isComposing: true }, "mac", defaults),
  ).toBeUndefined();
});

test("the key that goes on to the tasks says so in the list", () => {
  expect(commands["pane.attention"].label).toMatch(/agent or task/);
});

test("labels read the way each platform writes shortcuts", () => {
  const label = (id: CommandId, platform: Platform) =>
    shortcutLabel(id, platform, defaults);
  expect(label("terminal.new", "mac")).toBe("⌘T");
  expect(label("pane.split-down", "mac")).toBe("⇧⌘D");
  expect(label("pane.focus-left", "mac")).toBe("⌥⌘←");
  expect(label("pane.zoom", "mac")).toBe("⇧⌘↩");
  expect(label("group.next", "mac")).toBe("⇧⌘]");
  expect(label("terminal.font-reset", "mac")).toBe("⌘0");
  expect(label("pane.menu", "mac")).toBe("⌃⇧P");
  expect(label("group.move-up", "mac")).toBe("⌃⇧Page Up");
  expect(label("terminal.new", "other")).toBe("Ctrl+Shift+T");
  expect(label("group.next", "other")).toBe("Ctrl+Page Down");
  expect(label("help.shortcuts", "other")).toBe("Ctrl+Shift+/");
  expect(label("pane.focus-up", "other")).toBe("Alt+↑");
  expect(label("terminal.clear", "other")).toBe("");
  expect(ariaShortcut("terminal.new", "other", defaults)).toBe(
    "Control+Shift+T",
  );
  expect(ariaShortcut("help.shortcuts", "other", defaults)).toBe(
    "Control+Shift+/",
  );
  expect(ariaShortcut("pane.split-down", "mac", defaults)).toBe("Meta+Shift+D");
  expect(ariaShortcut("terminal.clear", "other", defaults)).toBeUndefined();
});

test("the platform comes from the browser's own report", () => {
  expect(detectPlatform({ platform: "MacIntel" })).toBe("mac");
  expect(detectPlatform({ platform: "Win32" })).toBe("other");
  expect(detectPlatform({ platform: "Linux x86_64" })).toBe("other");
});

test("Option+Command+W closes a whole tab on macOS", () => {
  expect(match("Cmd+Alt+W", "mac")).toBe("group.close");
  // Option turns W into a symbol on macOS, so the place of the key decides.
  expect(
    matchCommand(
      { ...press("Cmd+Alt+W"), key: "∑", code: "KeyW" },
      "mac",
      defaults,
    ),
  ).toBe("group.close");
  expect(match("Cmd+W", "mac")).toBe("pane.close");
  expect(shortcutLabel("group.close", "mac", defaults)).toBe("⌥⌘W");
  // The other platforms close a tab from its menu.
  for (const platform of ["mac", "other"] as const)
    expect(match("Ctrl+Alt+W", platform)).toBeUndefined();
  expect(shortcutLabel("group.close", "other", defaults)).toBe("");
});

test("Command+Shift+T reopens a closed tab on macOS, and Command+T still opens a new one", () => {
  expect(match("Cmd+Shift+T", "mac")).toBe("group.reopen");
  expect(match("Cmd+T", "mac")).toBe("terminal.new");
  expect(shortcutLabel("group.reopen", "mac", defaults)).toBe("⇧⌘T");
  // Control+Shift+T is New tab on every platform, so the other platforms
  // reopen a tab from the menu of a tab.
  expect(match("Ctrl+Shift+T", "other")).toBe("terminal.new");
  expect(shortcutLabel("group.reopen", "other", defaults)).toBe("");
});

test("each item of the macOS menu bar has the key of its command", () => {
  const items = [
    ...menuBar.matchAll(
      /item\(\s*"([\w.-]+)",\s*"[^"]+",\s*Some\("([^"]+)"\)/g,
    ),
  ].flatMap(([, id, key]) => (id in commands ? [[id, key]] : []));
  expect(items.map(([id]) => id).sort()).toEqual([
    "board.open",
    "group.close",
    "group.reopen",
    "help.shortcuts",
    "pane.split-down",
    "pane.split-right",
    "project.new",
    "settings.open",
    "tabs.focus",
    "terminal.new",
    "terminal.preview",
    "window.new",
  ]);
  for (const [id, key] of items)
    expect(commands[id as CommandId].mac?.[0], id).toBe(key);
});

test("each item of the macOS menu bar names a command that has a key", () => {
  const names = [...menuBar.matchAll(/item\(\s*"([a-z]+\.[\w-]+)"/g)].map(
    ([, id]) => id,
  );
  expect(names).toContain("terminal.prompt-next");
  for (const id of names)
    expect(commands[id as CommandId]?.mac?.[0], id).toBeDefined();
});
