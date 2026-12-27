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

/** The keys of a list of tabs, in the strip and in the sidebar: an arrow, Home
 * and End move through the items, and Escape leaves. A tab opens only when the
 * person asks for it, with Enter, Space or a click. */
export function listKeys(
  event: React.KeyboardEvent<HTMLElement>,
  items: string,
  [back, forward]: [string, string],
  leave: () => void,
) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const all = [...event.currentTarget.querySelectorAll<HTMLElement>(items)];
  const at = all.indexOf(document.activeElement as HTMLElement);
  const next =
    event.key === "Home"
      ? all[0]
      : event.key === "End"
        ? all[all.length - 1]
        : event.key === back && at >= 0
          ? all[at - 1]
          : event.key === forward && at >= 0
            ? all[at + 1]
            : undefined;
  if (event.key === "Escape") leave();
  else if (next) next.focus();
  else if (event.key !== back && event.key !== forward) return;
  // The list itself does not scroll.
  event.preventDefault();
}
