/**
 * Text from outside as a paste types it: a control character other than a tab
 * or an end of line becomes a space, as in xterm and Ghostty. The mark that
 * ends a bracketed paste starts with one. With that mark in it, the rest of
 * the text would run as typed commands.
 */
export const pasteable = (text: string) =>
  text.replace(/[^\P{Cc}\t\n\r]/gu, " ");

/** The text of a paste, when a program that did not ask for bracketed paste
 * would take it as several lines that a person typed, with Enter after each. */
export function pastedLines(text: string, bracketed: boolean) {
  const whole = text.replace(/^[\r\n]+|\s+$/g, "");
  return !bracketed && /[\r\n]/.test(whole) ? whole : undefined;
}

type Read = {
  resolve(text: string): void;
  reject(error: unknown): void;
};

// A clipboard promise can stay pending indefinitely. Its handlers keep
// only this slot, which cancellation disconnects from the input queue.
function forward(source: Promise<string>, slot: { current?: Read }) {
  void source.then(
    (text) => slot.current?.resolve(text),
    (error) => slot.current?.reject(error),
  );
}

export function pasteReads() {
  const pending = new Set<() => void>();
  return {
    read(load: () => Promise<string>) {
      return new Promise<string>((resolve, reject) => {
        const slot: { current?: Read } = {};
        const cancel = () => {
          delete slot.current;
          resolve("");
        };
        pending.add(cancel);
        slot.current = {
          resolve(text) {
            pending.delete(cancel);
            resolve(text);
          },
          reject(error) {
            pending.delete(cancel);
            reject(error);
          },
        };
        try {
          forward(load(), slot);
        } catch (error) {
          slot.current?.reject(error);
        }
      });
    },
    cancel() {
      for (const cancel of pending) cancel();
      pending.clear();
    },
  };
}
