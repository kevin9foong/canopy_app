export const defaultFontSize = 14;

type FontCommand =
  "terminal.font-bigger" | "terminal.font-smaller" | "terminal.font-reset";

export function resizeFont(command: FontCommand, size: number) {
  if (command === "terminal.font-bigger") return Math.min(size + 1, 32);
  if (command === "terminal.font-smaller") return Math.max(size - 1, 8);
  return defaultFontSize;
}

type Key = Pick<
  KeyboardEvent,
  "key" | "ctrlKey" | "shiftKey" | "altKey" | "metaKey"
>;

// macOS line editing keys. Shells have no Cmd key, so send what the
// equivalent readline and zsh bindings expect.
export function macTextKey(event: Key) {
  if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  if (event.key === "ArrowLeft") return "\x01";
  if (event.key === "ArrowRight") return "\x05";
  if (event.key === "Backspace") return "\x15";
}
