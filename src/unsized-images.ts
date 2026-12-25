import type { ImageAddon } from "@xterm/addon-image";

// The handler of the image add-on for the inline image sequence.
type Handler = {
  start(): void;
  put(data: Uint32Array, start: number, end: number): void;
  end(success: boolean): boolean | Promise<boolean>;
  reset?(): void;
};
type Internals = {
  _handlers?: Map<string, Partial<Handler>>;
  _opts?: { iipSizeLimit?: number };
};

const colon = 58;
const equals = 61;
const space = 32;
// The add-on reads no more of a header than this.
const headerLimit = 1024;

/**
 * The add-on's handler for inline pictures, and the characters of the
 * largest file that it takes. A later add-on that keeps its handler
 * elsewhere has none, and works as it did before.
 */
export function inlineHandler(addon: ImageAddon) {
  const inner = addon as unknown as Internals;
  const handler = inner._handlers?.get("iip");
  if (!handler?.start || !handler.put || !handler.end) return;
  const most = Math.ceil(((inner._opts?.iipSizeLimit ?? 20_000_000) * 4) / 3);
  return { handler: handler as Handler, most };
}

/**
 * Shows an inline picture that a program sends without its size.
 *
 * The size of the file is optional in the inline image sequence of iTerm2,
 * but the image add-on drops a picture that comes without it, because it
 * makes room for the file before the data arrives.
 *
 * The add-on's handler is wrapped. A sequence passes straight through from
 * the end of a header that has a size. The data of a picture without one
 * is held as bytes until the sequence ends, when its length gives the
 * size, and the add-on then gets the sequence with the size in front.
 */
export function unsizedImages(addon: ImageAddon) {
  const found = inlineHandler(addon);
  if (!found) return false;
  const { handler, most } = found;
  const { start, put, end } = handler;
  const send = (codes: ArrayLike<number>) => {
    if (codes.length)
      put.call(handler, new Uint32Array(codes), 0, codes.length);
  };

  let state: "header" | "pass" | "hold" | "drop" = "header";
  let header: number[] = [];
  let held: Uint8Array[] = [];
  // The characters of the data that stand for bits of the file.
  let digits = 0;
  let length = 0;

  handler.start = () => {
    state = "header";
    header = [];
    held = [];
    digits = length = 0;
    start.call(handler);
  };

  handler.put = (data, from, to) => {
    if (state === "header") {
      while (from < to && data[from] !== colon && header.length < headerLimit)
        header.push(data[from++]);
      if (from === to) return;
      const text = String.fromCharCode(...header);
      if (
        data[from] !== colon ||
        !text.startsWith("File=") ||
        /[=;]size=/.test(text)
      ) {
        state = "pass";
        send(header);
      } else {
        state = "hold";
        from++;
      }
    }
    if (state === "pass") return put.call(handler, data, from, to);
    if (state !== "hold") return;
    length += to - from;
    if (length > most) {
      state = "drop";
      held = [];
      return;
    }
    const bytes = new Uint8Array(to - from);
    for (let at = 0; at < bytes.length; at++) {
      const code = (bytes[at] = data[from + at]);
      if (code > space && code !== equals) digits++;
    }
    held.push(bytes);
  };

  handler.end = (success) => {
    const size = Math.floor((digits * 3) / 4);
    if (state === "header") send(header);
    if (state === "hold" && success && size) {
      // The size goes first: the add-on reads a header that ends with a
      // semicolon wrongly when a field follows it.
      const text = String.fromCharCode(...header);
      send(
        [...`File=size=${size};${text.slice(5)}:`].map((c) => c.charCodeAt(0)),
      );
      for (const bytes of held) send(bytes);
    }
    held = [];
    return end.call(handler, state === "drop" ? false : success);
  };
  return true;
}
