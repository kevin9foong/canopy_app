import type { Platform } from "./commands";

/** A path as one word of a command line. */
export const pathWord = (path: string, platform: Platform) =>
  platform === "mac" ? escaped(path) : quoted(path);

/**
 * The text a terminal types for dropped files: each path as one word for
 * the shell, with a space after it so that the next word can follow.
 */
export function dropText(paths: readonly string[], platform: Platform) {
  return paths.map((path) => pathWord(path, platform) + " ").join("");
}

// As Terminal and iTerm2 do: a backslash before each character that a
// POSIX shell reads as more than itself. Letters of other scripts are safe.
const escaped = (path: string) =>
  path.replace(/[^A-Za-z0-9_./:@%+=,\-\u0080-\uffff]/g, "\\$&");

// Windows Terminal quotes a path that has a space. A name can also hold
// characters that end a command or start another one, such as ";" and "&",
// so any character that is not plainly part of a path gets the quotes. A
// Windows file name cannot hold a double quote. The quotes do not stop
// PowerShell from reading "$" inside them, and no quoting suits both it
// and cmd. A space of another script, such as the wide space of Japanese
// text, is a space to the shell too.
const quoted = (path: string) =>
  /\s|[^A-Za-z0-9_.:\\/\-\u0080-\uffff]/.test(path) ? `"${path}"` : path;
