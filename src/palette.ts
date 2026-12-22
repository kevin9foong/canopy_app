import type { ITheme } from "@xterm/xterm";

export function isLightPalette() {
  return document.documentElement.dataset.palette === "light";
}

export function setLightPalette(enabled: boolean) {
  const root = document.documentElement;
  if (enabled) root.dataset.palette = "light";
  else delete root.dataset.palette;
  window.dispatchEvent(new Event("canopy-palette"));
}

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
