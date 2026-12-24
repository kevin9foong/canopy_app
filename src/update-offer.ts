import type { UpdateV1 } from "./update";

export type UpdateBanner =
  | { kind: "none" }
  | { kind: "available"; version: string }
  | { kind: "installing"; version: string }
  | { kind: "failed"; version: string; message: string };

/** What the banner shows for the result of a check. A version that was
 * skipped, or put off with Later, stays hidden. A newer one does not. */
export function offer(
  found: UpdateV1 | null,
  skipped: string | null,
  later: string | null,
): UpdateBanner {
  return found && found.version !== skipped && found.version !== later
    ? { kind: "available", version: found.version }
    : { kind: "none" };
}

export const skippedKey = "canopy.update.skipped.v1";

export function loadSkipped(): string | null {
  try {
    return window.localStorage.getItem(skippedKey);
  } catch {
    // Storage can be unavailable. Offer the update again.
    return null;
  }
}

export function saveSkipped(version: string) {
  try {
    window.localStorage.setItem(skippedKey, version);
  } catch {
    // The choice still applies until the window closes.
  }
}
