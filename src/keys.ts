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

// macOS text editing keys. Send what the equivalent readline and zsh bindings
// expect: a shell does not know the form that xterm gives a key with a
// modifier, and types a part of it. The mode of the program changes nothing,
// as in Ghostty: tmux and many zsh setups use the modes of a full-screen
// program, and need these keys in their prompt too.
const macTextKeys: Readonly<Record<string, string>> = {
  "Cmd+ArrowLeft": "\x01",
  "Cmd+ArrowRight": "\x05",
  "Cmd+Backspace": "\x15",
  "Option+ArrowLeft": "\x1bb",
  "Option+ArrowRight": "\x1bf",
  "Option+Delete": "\x1bd",
  // The byte of Ctrl+J, a new line in the message of Claude Code and Codex.
  // Shells, vim and less take it as Enter.
  "Shift+Enter": "\n",
};

export function macTextKey(event: Key): string | undefined {
  const chord = [
    event.ctrlKey && "Ctrl",
    event.altKey && "Option",
    event.shiftKey && "Shift",
    event.metaKey && "Cmd",
    event.key,
  ];
  return macTextKeys[chord.filter(Boolean).join("+")];
}

/** A cursor key in the form that a program asked for with application cursor
 * keys (DECCKM). A key with a modifier has one form, and so has other input. */
export const cursorKey = (data: string, application: boolean) =>
  application ? data.replace(/^\x1b\[([A-DFH])$/, "\x1bO$1") : data;
