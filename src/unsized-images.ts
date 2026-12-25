import type { IDisposable, Terminal } from "@xterm/xterm";
import type { ImageAddon } from "@xterm/addon-image";

// The handler of the image add-on for the inline image sequence.
type Handler = {
  start(): void;
  put(data: Uint32Array, start: number, end: number): void;
  end(success: boolean): boolean | Promise<boolean>;
};

/**
 * The sequence with the size of the file added, or nothing when the
 * sequence has a size or is not an inline file.
 *
 * The size is optional in the inline image sequence of iTerm2, but the
 * image add-on drops a picture that comes without it.
 */
export function sized(payload: string) {
  const colon = payload.indexOf(":");
  if (!payload.startsWith("File=") || colon < 0) return;
  const header = payload.slice(0, colon);
  if (/[=;]size=/.test(header)) return;
  const data = payload.slice(colon + 1).replace(/[\s=]/g, "");
  const size = Math.floor((data.length * 3) / 4);
  return size ? `${header};size=${size}:${data}` : undefined;
}

/** Shows an inline picture that a program sends without its size. */
export function unsizedImages(
  term: Terminal,
  addon: ImageAddon,
): IDisposable | undefined {
  const handler = (
    addon as unknown as { _handlers?: Map<string, Partial<Handler>> }
  )._handlers?.get("iip");
  // A later add-on that keeps its handler elsewhere works as it did before.
  if (!handler?.start || !handler.put || !handler.end) return;
  const { start, put, end } = handler as Handler;
  // The terminal asks this handler first, and the add-on only when the
  // answer is false.
  return term.parser.registerOscHandler(1337, (payload) => {
    const whole = sized(payload);
    if (!whole) return false;
    const codes = Uint32Array.from(whole, (char) => char.charCodeAt(0));
    start.call(handler);
    put.call(handler, codes, 0, codes.length);
    return end.call(handler, true);
  });
}
