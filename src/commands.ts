import type { Action, Keymap } from "./keymap";

export type Platform = "mac" | "other";

export function detectPlatform(nav: Pick<Navigator, "platform">): Platform {
  return /^(Mac|iPhone|iPad)/.test(nav.platform) ? "mac" : "other";
}

export function currentPlatform(): Platform {
  return document.documentElement.dataset.platform === "mac" ? "mac" : "other";
}

/** The press that opens a link of the output. */
export const linkKey = (platform: Platform) =>
  (platform === "mac" ? "⌘" : "Ctrl") + "-click";

type Spec = {
  label: string;
  group: "Workspace" | "Panes" | "Terminal";
  /** Chords for macOS only, most familiar first. */
  mac?: readonly string[];
  /** Chords for Windows only. */
  other?: readonly string[];
  /** Chords that work on every platform. */
  shared?: readonly string[];
  /** A Ctrl+Shift letter the user can change in Keyboard shortcuts. */
  custom?: Action;
};

// A chord is modifiers then one key: "Cmd+Shift+D". A single letter matches
// the typed character. Any other name matches the physical key or its value.
const specs = {
  "board.open": {
    label: "Tasks",
    group: "Workspace",
    mac: ["Cmd+Shift+B"],
    shared: ["Ctrl+Shift+B"],
  },
  "board.draft": {
    label: "New task from selection",
    group: "Workspace",
    mac: ["Cmd+Shift+N"],
    shared: ["Ctrl+Shift+N"],
  },
  "terminal.new": {
    label: "New tab",
    group: "Workspace",
    mac: ["Cmd+T"],
    custom: "new",
  },
  "group.reopen": {
    label: "Reopen closed tab",
    group: "Workspace",
    mac: ["Cmd+Shift+T"],
  },
  "group.close": {
    label: "Close tab",
    group: "Workspace",
    mac: ["Cmd+Alt+W"],
  },
  "window.new": {
    label: "New window",
    group: "Workspace",
    mac: ["Cmd+N"],
  },
  // The menu bar of macOS closes the window. The key is here for the list
  // of shortcuts, and the page leaves it to the menu bar.
  "window.close": {
    label: "Close window",
    group: "Workspace",
    mac: ["Cmd+Shift+W"],
  },
  "group.previous": {
    label: "Previous tab",
    group: "Workspace",
    mac: ["Cmd+Shift+BracketLeft"],
    shared: ["Ctrl+PageUp", "Ctrl+Shift+Tab"],
  },
  "group.next": {
    label: "Next tab",
    group: "Workspace",
    mac: ["Cmd+Shift+BracketRight"],
    shared: ["Ctrl+PageDown", "Ctrl+Tab"],
  },
  "pane.attention": {
    label: "Next agent or task that waits or is done",
    group: "Workspace",
    mac: ["Cmd+Shift+U"],
    other: ["Ctrl+Shift+U"],
  },
  "group.move-up": {
    label: "Move tab back",
    group: "Workspace",
    shared: ["Ctrl+Shift+PageUp"],
  },
  "group.move-down": {
    label: "Move tab forward",
    group: "Workspace",
    shared: ["Ctrl+Shift+PageDown"],
  },
  "group.select-1": digit(1),
  "group.select-2": digit(2),
  "group.select-3": digit(3),
  "group.select-4": digit(4),
  "group.select-5": digit(5),
  "group.select-6": digit(6),
  "group.select-7": digit(7),
  "group.select-8": digit(8),
  "group.select-last": {
    label: "Last tab",
    group: "Workspace",
    mac: ["Cmd+Digit9"],
  },
  "project.new": {
    label: "New project",
    group: "Workspace",
    mac: ["Cmd+Shift+O"],
    other: ["Ctrl+Shift+O"],
  },
  "sidebar.toggle": {
    label: "Show or hide projects",
    group: "Workspace",
    mac: ["Cmd+B"],
  },
  "tabs.focus": {
    label: "Find a tab by name",
    group: "Workspace",
    mac: ["Cmd+Shift+S"],
    shared: ["Ctrl+Shift+S"],
  },
  // macOS quits from the menu bar or with Command+Q, and shows no Quit
  // button to focus.
  "app.quit": {
    label: "Go to Quit",
    group: "Workspace",
    other: ["Ctrl+Shift+Q"],
  },
  "settings.open": {
    label: "Settings",
    group: "Workspace",
    mac: ["Cmd+Comma"],
    shared: ["Ctrl+Comma"],
  },
  "help.shortcuts": {
    label: "Keyboard shortcuts",
    group: "Workspace",
    mac: ["Cmd+Slash", "Cmd+Shift+Slash"],
    shared: ["Ctrl+Shift+Slash"],
  },
  "pane.menu": { label: "Pane actions", group: "Panes", custom: "menu" },
  "pane.split-right": {
    label: "Split right",
    group: "Panes",
    mac: ["Cmd+D"],
    custom: "right",
  },
  "pane.split-down": {
    label: "Split down",
    group: "Panes",
    mac: ["Cmd+Shift+D"],
    custom: "down",
  },
  "pane.focus-left": focus("Left"),
  "pane.focus-right": focus("Right"),
  "pane.focus-up": focus("Up"),
  "pane.focus-down": focus("Down"),
  "pane.previous": {
    label: "Previous pane",
    group: "Panes",
    mac: ["Cmd+BracketLeft"],
  },
  "pane.next": {
    label: "Next pane",
    group: "Panes",
    mac: ["Cmd+BracketRight"],
  },
  "pane.zoom": {
    label: "Zoom or restore",
    group: "Panes",
    mac: ["Cmd+Shift+Enter"],
    custom: "zoom",
  },
  "pane.resize-left": nudgeTo("Left"),
  "pane.resize-right": nudgeTo("Right"),
  "pane.resize-up": nudgeTo("Up"),
  "pane.resize-down": nudgeTo("Down"),
  "pane.equalize": {
    label: "Make panes equal",
    group: "Panes",
    mac: ["Ctrl+Cmd+Equal"],
    other: ["Alt+Shift+Equal"],
  },
  "pane.close": {
    label: "Close pane",
    group: "Panes",
    mac: ["Cmd+W"],
    other: ["Ctrl+Shift+W"],
  },
  "terminal.find": {
    label: "Find",
    group: "Terminal",
    mac: ["Cmd+F"],
    shared: ["Ctrl+Shift+F"],
  },
  // In the find field. Shift+Enter and Enter do the same on every platform.
  "terminal.find-next": {
    label: "Find next",
    group: "Terminal",
    mac: ["Cmd+G"],
  },
  "terminal.find-previous": {
    label: "Find previous",
    group: "Terminal",
    mac: ["Cmd+Shift+G"],
  },
  "terminal.preview": {
    label: "Preview output or reply",
    group: "Terminal",
    mac: ["Cmd+Shift+R"],
    shared: ["Ctrl+Shift+R"],
  },
  "terminal.prompt-previous": {
    label: "Previous prompt",
    group: "Terminal",
    mac: ["Cmd+ArrowUp"],
    shared: ["Ctrl+Shift+ArrowUp"],
  },
  "terminal.prompt-next": {
    label: "Next prompt",
    group: "Terminal",
    mac: ["Cmd+ArrowDown"],
    shared: ["Ctrl+Shift+ArrowDown"],
  },
  "terminal.copy": {
    label: "Copy selection",
    group: "Terminal",
    mac: ["Cmd+C"],
    shared: ["Ctrl+Shift+C"],
  },
  "terminal.paste": {
    label: "Paste",
    group: "Terminal",
    mac: ["Cmd+V"],
    shared: ["Ctrl+Shift+V"],
  },
  "terminal.select-all": {
    label: "Select all",
    group: "Terminal",
    mac: ["Cmd+A"],
    other: ["Ctrl+Shift+A"],
  },
  "terminal.clear": {
    label: "Clear scrollback",
    group: "Terminal",
    mac: ["Cmd+K"],
  },
  "terminal.scroll-top": {
    label: "Scroll to top",
    group: "Terminal",
    mac: ["Cmd+Home"],
    other: ["Ctrl+Shift+Home"],
  },
  "terminal.scroll-bottom": {
    label: "Scroll to bottom",
    group: "Terminal",
    mac: ["Cmd+End"],
    other: ["Ctrl+Shift+End"],
  },
  "terminal.font-bigger": {
    label: "Increase font size",
    group: "Terminal",
    mac: ["Cmd+Equal", "Cmd+Shift+Equal", "Cmd+NumpadAdd"],
    shared: ["Ctrl+Equal", "Ctrl+Shift+Equal", "Ctrl+NumpadAdd"],
  },
  "terminal.font-smaller": {
    label: "Decrease font size",
    group: "Terminal",
    mac: ["Cmd+Minus", "Cmd+NumpadSubtract"],
    shared: ["Ctrl+Minus", "Ctrl+NumpadSubtract"],
  },
  "terminal.font-reset": {
    label: "Reset font size",
    group: "Terminal",
    mac: ["Cmd+Digit0"],
    shared: ["Ctrl+Digit0"],
  },
} as const satisfies Record<string, Spec>;

function digit(n: number): Spec {
  return {
    label: "Tab " + n,
    group: "Workspace",
    mac: ["Cmd+Digit" + n],
  };
}

// Option+Arrow moves by word in macOS shells, so pane focus adds Cmd there.
function focus(side: "Left" | "Right" | "Up" | "Down"): Spec {
  return {
    label: "Focus pane " + side.toLowerCase(),
    group: "Panes",
    mac: ["Cmd+Alt+Arrow" + side],
    other: ["Alt+Arrow" + side],
  };
}

// The keys of Ghostty and iTerm on macOS, and of Windows Terminal elsewhere.
function nudgeTo(side: "Left" | "Right" | "Up" | "Down"): Spec {
  return {
    label: "Move divider " + side.toLowerCase(),
    group: "Panes",
    mac: ["Ctrl+Cmd+Arrow" + side],
    other: ["Alt+Shift+Arrow" + side],
  };
}

export type CommandId = keyof typeof specs;
export const commands: Readonly<Record<CommandId, Spec>> = specs;

type KeyEvent = Pick<
  KeyboardEvent,
  "key" | "code" | "ctrlKey" | "altKey" | "metaKey" | "shiftKey" | "isComposing"
>;

/** Every chord for a command on this platform, primary first. */
export function bindings(
  id: CommandId,
  platform: Platform,
  keys: Keymap,
): string[] {
  const spec = commands[id];
  const custom = spec.custom ? ["Ctrl+Shift+" + keys[spec.custom]] : [];
  return [...(spec[platform] ?? []), ...custom, ...(spec.shared ?? [])];
}

// The punctuation keys that chords name, with what each prints on a US
// keyboard: first without Shift, then with it. People choose these keys by
// the character printed on them, and another layout prints it on another
// key. "+" counts without Shift too, because many layouts print it so and
// people press it to make text bigger.
const punctuation: Record<string, readonly [string, string]> = {
  Slash: ["/", "?"],
  Comma: [",", "<"],
  BracketLeft: ["[", "{"],
  BracketRight: ["]", "}"],
  Equal: ["=+", "+"],
  Minus: ["-", "_"],
};
const punctuationCharacters = new Set(
  Object.values(punctuation).flatMap(([plain, shifted]) => [
    ...plain,
    ...shifted,
  ]),
);
const keypad: Record<string, readonly string[]> = {
  NumpadAdd: ["+"],
  NumpadSubtract: ["-"],
};

export function pressed(chord: string, event: KeyEvent) {
  const parts = chord.split("+");
  const key = parts.pop()!;
  if (
    event.metaKey !== parts.includes("Cmd") ||
    event.ctrlKey !== parts.includes("Ctrl") ||
    event.altKey !== parts.includes("Alt") ||
    event.shiftKey !== parts.includes("Shift")
  )
    return false;
  if (key.length === 1)
    return (
      event.key.toUpperCase() === key ||
      // Option on macOS turns a letter into a symbol, so the place of the
      // key decides.
      (event.altKey && event.code === "Key" + key)
    );
  const prints = punctuation[key];
  if (prints) {
    // A chord without Shift is the character the key prints alone. A key
    // that prints "<" alone, as a German keyboard has, is not the comma.
    const [plain, shifted] = prints;
    if (event.key.length === 1 && plain.includes(event.key)) return true;
    if (event.shiftKey && shifted === event.key) return true;
    // The place of the key decides only where the layout prints no Latin
    // letter, digit or mark of these on it, such as a letter of another
    // script. A German keyboard prints "-" where a US keyboard has "/":
    // that key is minus. Dvorak prints "w" where a US keyboard has ",":
    // that key is W.
    return (
      event.code === key &&
      !punctuationCharacters.has(event.key) &&
      !/^[a-z0-9]$/i.test(event.key)
    );
  }
  if (event.code === key || event.key === key) return true;
  const characters = key.startsWith("Digit") ? [key.slice(5)] : keypad[key];
  return !!characters?.includes(event.key);
}

export function matchCommand(
  event: KeyEvent,
  platform: Platform,
  keys: Keymap,
): CommandId | undefined {
  if (event.isComposing) return;
  const ids = Object.keys(commands) as CommandId[];
  // A letter the user chose wins over a fixed chord that uses the same key.
  return (
    ids.find((id) => {
      const { custom } = commands[id];
      return custom && pressed("Ctrl+Shift+" + keys[custom], event);
    }) ??
    ids.find((id) =>
      bindings(id, platform, keys).some((chord) => pressed(chord, event)),
    )
  );
}

/** A press of the first key of a command on macOS. An item of the menu bar
 * makes it, so that the item does what the key does. */
export function pressOf(id: CommandId): KeyboardEvent | undefined {
  const parts = commands[id]?.mac?.[0].split("+");
  const key = parts?.pop();
  if (!parts || !key) return;
  const letter = key.length === 1;
  return new KeyboardEvent("keydown", {
    key: letter ? key : "",
    code: letter ? "Key" + key : key,
    metaKey: parts.includes("Cmd"),
    ctrlKey: parts.includes("Ctrl"),
    altKey: parts.includes("Alt"),
    shiftKey: parts.includes("Shift"),
    bubbles: true,
    cancelable: true,
  });
}

const glyphs: Record<string, string> = {
  Cmd: "⌘",
  Shift: "⇧",
  Alt: "⌥",
  Ctrl: "⌃",
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  Enter: "↩",
  PageUp: "Page Up",
  PageDown: "Page Down",
};
const characters: Record<string, string> = {
  Slash: "/",
  Comma: ",",
  Equal: "=",
  Minus: "-",
  BracketLeft: "[",
  BracketRight: "]",
};
const character = (key: string) =>
  characters[key] ?? (key.startsWith("Digit") ? key.slice(5) : key);

/** The primary chord as people read it: "⇧⌘D" on macOS, "Ctrl+Shift+E" elsewhere. */
export function shortcutLabel(
  id: CommandId,
  platform: Platform,
  keys: Keymap,
): string {
  const chord = bindings(id, platform, keys)[0];
  if (!chord) return "";
  const parts = chord.split("+");
  const key = parts.pop()!;
  const name = glyphs[key] ?? character(key);
  if (platform === "other") return [...parts, name].join("+");
  // Apple's order for modifier glyphs.
  return (
    ["Ctrl", "Alt", "Shift", "Cmd"]
      .filter((modifier) => parts.includes(modifier))
      .map((modifier) => glyphs[modifier])
      .join("") + name
  );
}

/** The primary chord in the form `aria-keyshortcuts` expects. */
export function ariaShortcut(
  id: CommandId,
  platform: Platform,
  keys: Keymap,
): string | undefined {
  const names: Record<string, string> = { Cmd: "Meta", Ctrl: "Control" };
  return bindings(id, platform, keys)[0]
    ?.split("+")
    .map((part) => names[part] ?? character(part))
    .join("+");
}
