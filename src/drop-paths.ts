import type { Platform } from "./commands";

/**
 * The text a terminal types for dropped files: each path as one word for
 * the shell, with a space after it so that the next word can follow.
 */
export function dropText(paths: readonly string[], platform: Platform) {
  return paths
    .map((path) => (platform === "mac" ? escaped(path) : quoted(path)) + " ")
    .join("");
}

// As Terminal and iTerm2 do: a backslash before each character that a
// POSIX shell reads as more than itself. Letters of other scripts are safe.
const escaped = (path: string) =>
  path.replace(/[^A-Za-z0-9_./:@%+=,\-\u0080-\uffff]/g, "\\$&");

// As Windows Terminal does. A Windows file name cannot hold a double quote.
const quoted = (path: string) => (/\s/.test(path) ? `"${path}"` : path);
