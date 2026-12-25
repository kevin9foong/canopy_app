import type { ITerminalOptions } from "@xterm/xterm";
import { terminalFont } from "./fonts";
import { defaultFontSize } from "./keys";
import { findColours, type Colours } from "./terminal-themes";

export const themes = ["dark", "light", "system"] as const;
export const cursors = ["block", "bar", "underline"] as const;
export const fontSizes = { min: 8, max: 32 } as const;

export interface Settings {
  theme: (typeof themes)[number];
  /** Named terminal colours for a dark window. Empty for those of Canopy. */
  darkColours: string;
  /** Named terminal colours for a light window. Empty for those of Canopy. */
  lightColours: string;
  /** A font family installed on this computer. Empty for the built-in font. */
  font: string;
  fontSize: number;
  cursor: (typeof cursors)[number];
  cursorBlink: boolean;
  /** macOS: Option sends Meta (Esc before the key) and types no symbols. */
  optionIsMeta: boolean;
  /** The active pane gives its rows and new output to assistive technology. */
  screenReader: boolean;
}

export const defaultSettings: Settings = {
  theme: "dark",
  darkColours: "",
  lightColours: "",
  font: "",
  fontSize: defaultFontSize,
  cursor: "block",
  cursorBlink: false,
  optionIsMeta: false,
  screenReader: false,
};

const storageKey = "canopy.settings.v1";
export const settingsEvent = "canopy-settings";

/** A family name that is safe inside a CSS font list. */
export function fontName(text: string): string {
  return text
    .replace(/["'\\,;{}<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

/** Stored settings with every missing or invalid field at its default. */
export function parseSettings(raw: string | null): Settings {
  let stored: Partial<Record<keyof Settings, unknown>> = {};
  try {
    const value: unknown = JSON.parse(raw ?? "{}");
    if (value && typeof value === "object") stored = value;
  } catch {
    // Keep the defaults.
  }
  const choice = <T extends string>(options: readonly T[], value: unknown) =>
    options.find((option) => option === value);
  const flag = (value: unknown, fallback: boolean) =>
    typeof value === "boolean" ? value : fallback;
  const size = Number(stored.fontSize);
  const colours = (value: unknown, light: boolean) =>
    typeof value === "string" ? (findColours(value, light)?.id ?? "") : "";
  return {
    theme: choice(themes, stored.theme) ?? defaultSettings.theme,
    darkColours: colours(stored.darkColours, false),
    lightColours: colours(stored.lightColours, true),
    font: typeof stored.font === "string" ? fontName(stored.font) : "",
    fontSize: Number.isFinite(size)
      ? Math.min(fontSizes.max, Math.max(fontSizes.min, Math.round(size)))
      : defaultSettings.fontSize,
    cursor: choice(cursors, stored.cursor) ?? defaultSettings.cursor,
    cursorBlink: flag(stored.cursorBlink, defaultSettings.cursorBlink),
    optionIsMeta: flag(stored.optionIsMeta, defaultSettings.optionIsMeta),
    screenReader: flag(stored.screenReader, defaultSettings.screenReader),
  };
}

let current: Settings | undefined;

export function loadSettings(): Settings {
  if (current) return current;
  try {
    current = parseSettings(window.localStorage.getItem(storageKey));
  } catch {
    current = defaultSettings;
  }
  return current;
}

/** Apply the settings to every open terminal, and keep them for the next
 * launch. They still apply to this window when they cannot be stored. */
export function saveSettings(next: Settings): boolean {
  const theme = loadSettings().theme;
  current = parseSettings(JSON.stringify(next));
  // Only a new theme sets the palette. The palette of a window can also
  // come from the Light palette choice, which another setting must keep.
  if (current.theme !== theme) applyTheme(current);
  applyColours();
  window.dispatchEvent(new Event(settingsEvent));
  try {
    const changed = (Object.keys(defaultSettings) as (keyof Settings)[]).some(
      (key) => current![key] !== defaultSettings[key],
    );
    if (changed)
      window.localStorage.setItem(storageKey, JSON.stringify(current));
    else window.localStorage.removeItem(storageKey);
    return true;
  } catch {
    return false;
  }
}

const system = () => window.matchMedia?.("(prefers-color-scheme: light)");

/** Set the palette of the window from the theme. */
export function applyTheme({ theme }: Settings) {
  const light =
    theme === "light" || (theme === "system" && !!system()?.matches);
  const root = document.documentElement;
  if (light === (root.dataset.palette === "light")) return;
  if (light) root.dataset.palette = "light";
  else delete root.dataset.palette;
  window.dispatchEvent(new Event("canopy-palette"));
}

/** The named colours that the window shows now, if it shows any. */
export function chosenColours(): Colours | undefined {
  const light = document.documentElement.dataset.palette === "light";
  const { darkColours, lightColours } = loadSettings();
  return findColours(light ? lightColours : darkColours, light);
}

/** Give the window the background of the named colours, so that the title
 * bar and the footer continue the terminal. */
export function applyColours() {
  const root = document.documentElement;
  const colours = chosenColours();
  if (colours) {
    root.dataset.colours = colours.id;
    root.style.setProperty("--graphite", colours.theme.background);
  } else {
    delete root.dataset.colours;
    root.style.removeProperty("--graphite");
  }
}

/** Call once at launch, before the first terminal opens. */
export function startSettings() {
  // First, so that a terminal reads the colours after the window has them.
  window.addEventListener("canopy-palette", applyColours);
  applyTheme(loadSettings());
  applyColours();
  system()?.addEventListener("change", () => applyTheme(loadSettings()));
  // Another window changed the settings. Read them again, so that this
  // window shows them, and so that its next change starts from them.
  window.addEventListener("storage", (event) => {
    if (event.key !== storageKey && event.key !== null) return;
    current = undefined;
    applyTheme(loadSettings());
    applyColours();
    window.dispatchEvent(new Event(settingsEvent));
  });
}

export function terminalOptions(settings: Settings): ITerminalOptions {
  return {
    // The built-in font stays in the list for symbols the chosen one lacks.
    fontFamily: settings.font
      ? `"${settings.font}", ${terminalFont}`
      : terminalFont,
    fontSize: settings.fontSize,
    cursorStyle: settings.cursor,
    cursorBlink: settings.cursorBlink,
    macOptionIsMeta: settings.optionIsMeta,
  };
}
