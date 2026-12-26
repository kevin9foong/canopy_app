import { useSyncExternalStore } from "react";
import type { ITheme } from "@xterm/xterm";

export function isLightPalette() {
  return document.documentElement.dataset.palette === "light";
}

function onPalette(changed: () => void) {
  window.addEventListener("canopy-palette", changed);
  return () => window.removeEventListener("canopy-palette", changed);
}

/** Whether the window is light now. The theme can change under an open
 * dialog, from another window or with the appearance of the computer. */
export const useLightPalette = () =>
  useSyncExternalStore(onPalette, isLightPalette);

// The dark colours are values, and not read from the page: a terminal in a
// tab that is out of view is not in the page, and has no colours to read.
// Keep the first two in step with --graphite and the text colour of main in
// view.css, and the cursor with --accent.
export const darkTheme: ITheme = {
  background: "#16181d",
  foreground: "#e5e9f0",
  cursor: "#a6d4ff",
  cursorAccent: "#16181d",
  selectionBackground: "#435671",
  red: "#ff8c88",
  green: "#91d6a1",
  yellow: "#efcb82",
  blue: "#89b4ff",
  magenta: "#d5a2f3",
  cyan: "#82d4da",
  white: "#dcdfe5",
  brightBlack: "#9098a6",
  brightRed: "#ffa9a3",
  brightGreen: "#aff0bb",
  brightYellow: "#ffe1a2",
  brightBlue: "#accbff",
  brightMagenta: "#e6c0ff",
  brightCyan: "#a7f3f6",
};

export const lightTheme: ITheme = {
  background: "#fafbfd",
  foreground: "#202938",
  cursor: "#15558f",
  cursorAccent: "#ffffff",
  selectionBackground: "#accffa",
  selectionForeground: "#101923",
  black: "#131922",
  red: "#9f2434",
  green: "#10603c",
  yellow: "#784700",
  blue: "#164d91",
  magenta: "#712583",
  cyan: "#005b65",
  white: "#515c6e",
  brightBlack: "#626c79",
  brightRed: "#bd2534",
  brightGreen: "#007343",
  brightYellow: "#915600",
  brightBlue: "#175fbd",
  brightMagenta: "#942ca1",
  brightCyan: "#006f7e",
  brightWhite: "#394659",
};
