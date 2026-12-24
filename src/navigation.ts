import type { Platform } from "./commands";

// Where the list of terminals shows: a tab strip above the panes, or the
// sidebar. Hiding or showing the sidebar records the choice.
export type Navigation = "tabs" | "sidebar";
export const navigationKey = "canopy.navigation.v1";

export function loadNavigation(platform: Platform): Navigation {
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(navigationKey);
  } catch {
    // Storage can be unavailable. Fall back to the platform default.
  }
  if (stored === "tabs" || stored === "sidebar") return stored;
  return platform === "mac" ? "tabs" : "sidebar";
}

export function saveNavigation(value: Navigation) {
  try {
    window.localStorage.setItem(navigationKey, value);
  } catch {
    // The choice still applies until the window closes.
  }
}
