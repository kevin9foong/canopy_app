import type { Terminal } from "@xterm/xterm";
import { pixelLimit } from "./sharp-images";

/** The character that a program writes in each cell of a picture. */
const placeholder = 0x10eeee;

// The marks after a placeholder say which row and column of the picture the
// cell shows: the first mark of this list is 0, the next is 1. The list is
// rowcolumn-diacritics.txt of kitty, as the steps between its code points in
// base 36.
const steps =
  "lh 8 1 2 2 17 1 1 7 4 1 1 4 1 1 5 4 8 1 1 1 1 1 1 1 1 1 1 1 1 7o 1 1 1 " +
  "1 7f 1 1 1 2 1 1 3 1 1 1 1 1 7 1 2 1 3 l 24 1 1 1 1 1 1 1 1s 1 1 1 1 2 " +
  "1 3c 1 1 1 1 1 1 3 1 1 1 2 3 1 3 1 1w 2 1 2 1 4 3 2 1 1 2 2 2 2 1 4h 1 " +
  "1 1 1 1 1 2 z 1 1 1 2 1 1 1 1 1 1 1 1 2 1 1 2 1 1 1 1 84 2 1 17y 1 3 1 " +
  "ra 1 1 vy 9p 65 2m 1 1 1 1 1 1 1 6n 2 1 1 1 1 1 1 9p 1 1 8 1 5 68 1 2 " +
  "1 1 1 1 1 1 2 1 5 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 o k2 1 3 1 " +
  "1 1 4 1 5 6 2 7 2db 1 1 6n 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 " +
  "1 1 1 1 1 1 1 1 1 nsg d 1 37 1 dr 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1 cf " +
  "2 1 4 1 6 1 2 ggv 1 1 1 1 1 1 2cp 15 13d9 1 1 1 1 x 1 1 1 45 1 1";
let point = 0;
const marks = new Map(
  steps.split(" ").map((step, n) => [(point += parseInt(step, 36)), n]),
);

/** The characters of the largest file that a program can send. */
const fileLimit = 28_000_000;
/** The most bytes of drawn pictures that a pane keeps. */
const storeLimit = 128 * 1024 * 1024;

const escape = 0x1b;

// No font has a glyph for a placeholder, and the terminal would draw boxes of
// many widths. It gets a no-break space in its place, with the same facts in
// characters that a browser draws as nothing: the variation selectors. The
// first one tells the cell from other text. Each mark is then two more.
const space = 0xa0;
const selector = 0xe0100;
const cellStart = 0xe01ef;
const base = 32;
const encoder = new TextEncoder();
const utf8 = (...codes: number[]) =>
  encoder.encode(String.fromCodePoint(...codes));
const cellBytes = utf8(space, cellStart);

export type Command = { keys: Map<string, string>; data: string };

/**
 * Finds the pictures of the kitty graphics protocol in the output.
 *
 * `push` gives each graphics command to `run`, and returns the output for the
 * terminal. The terminal skips the commands itself, so only the placeholders
 * differ: see `space`. Give it whole UTF-8 characters.
 */
export function graphicsReader(run: (command: Command) => void) {
  const latin = new TextDecoder("latin1");
  let state: "text" | "escape" | "string" | "graphics" | "end" = "text";
  let parts: string[] = [];
  let length = 0;
  // The last character is part of a cell, so a mark belongs to it.
  let inCell = false;

  const commands = (bytes: Uint8Array) => {
    for (let at = 0; at < bytes.length;) {
      if (state === "text") {
        at = bytes.indexOf(escape, at) + 1;
        if (!at) return;
        state = "escape";
      } else if (state === "escape") {
        // An escape character always starts anew.
        if (bytes[at] !== escape)
          state = bytes[at] === 0x5f /* _ */ ? "string" : "text";
        at++;
      } else if (state === "string") {
        parts = [];
        length = 0;
        state = bytes[at] === 0x47 /* G */ ? "graphics" : "text";
        if (state === "graphics") at++;
      } else if (state === "graphics") {
        const next = bytes.indexOf(escape, at);
        const end = next < 0 ? bytes.length : next;
        length += end - at;
        // Too much is counted, not kept.
        if (length <= fileLimit)
          parts.push(latin.decode(bytes.subarray(at, end)));
        else parts = [];
        at = end + 1;
        if (next >= 0) state = "end";
      } else {
        if (bytes[at] === 0x5c /* \\ */) {
          if (length <= fileLimit) run(command(parts.join("")));
          state = "text";
          at++;
        } else state = "escape";
        parts = [];
      }
    }
  };

  const cells = (bytes: Uint8Array) => {
    // The first byte of a placeholder is rare in text.
    if (!inCell && bytes.indexOf(0xf4) < 0) return bytes;
    const out: number[] = [];
    for (let at = 0; at < bytes.length;) {
      const [code, width] = character(bytes, at);
      const mark = inCell ? marks.get(code) : undefined;
      if (code === placeholder) out.push(...cellBytes);
      else if (mark !== undefined)
        out.push(
          ...utf8(selector + Math.floor(mark / base), selector + (mark % base)),
        );
      else for (let n = 0; n < width; n++) out.push(bytes[at + n]);
      inCell = code === placeholder || mark !== undefined;
      at += width;
    }
    return Uint8Array.from(out);
  };

  return {
    push(bytes: Uint8Array) {
      commands(bytes);
      return cells(bytes);
    },
    /** The output starts again at a new place. */
    reset() {
      state = "text";
      parts = [];
      inCell = false;
    },
  };
}

function command(text: string): Command {
  const split = text.indexOf(";");
  const head = split < 0 ? text : text.slice(0, split);
  return {
    keys: new Map(
      head.split(",").map((pair): [string, string] => {
        const at = pair.indexOf("=");
        return [pair.slice(0, at), pair.slice(at + 1)];
      }),
    ),
    data: split < 0 ? "" : text.slice(split + 1),
  };
}

function character(
  bytes: Uint8Array,
  at: number,
): [code: number, width: number] {
  const lead = bytes[at];
  const width = lead < 0xc0 ? 1 : lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4;
  if (width === 1 || at + width > bytes.length) return [lead, 1];
  let code = lead & (0x7f >> width);
  for (let n = 1; n < width; n++) code = (code << 6) | (bytes[at + n] & 0x3f);
  return [code, width];
}

export type Tile = { id: number; row: number; column: number };

/**
 * The part of a picture that a cell shows. A cell can leave out its marks,
 * and then follows the cell to its left.
 */
export function tileOf(
  chars: string,
  colour: number,
  left?: Tile,
): Tile | undefined {
  const codes = [...chars].map((c) => c.codePointAt(0)!);
  if (codes[0] !== space || codes[1] !== cellStart) return;
  const [row, column, high] = [2, 4, 6].map((at) =>
    at + 1 < codes.length
      ? (codes[at] - selector) * base + codes[at + 1] - selector
      : undefined,
  );
  const follows =
    left &&
    (left.id & 0xffffff) === colour &&
    (row === undefined || row === left.row) &&
    (column === undefined || column === left.column + 1);
  return {
    // The third mark is the high byte of the number of the picture.
    id:
      high === undefined && follows
        ? left.id
        : (((high ?? 0) << 24) | colour) >>> 0,
    row: row ?? (follows ? left.row : 0),
    column: column ?? (follows ? left.column + 1 : 0),
  };
}

/** Text of the terminal with a space for each cell of a picture. */
export const withoutPictures = (text: string) =>
  text.replace(/\u{A0}\u{E01EF}[\u{E0100}-\u{E01EF}]*/gu, " ");

type Picture = {
  /** The cells that it covers. None until the program places it. */
  columns: number;
  rows: number;
  bitmap?: ImageBitmap;
};

/**
 * Shows the pictures that a program puts in its text with the kitty graphics
 * protocol, as Claude Code does for an image that you paste.
 *
 * The program sends the picture with a number, and then writes placeholder
 * characters whose colour is that number. The cells are plain text, so they
 * scroll and wrap with it, and this draws the picture over them wherever
 * they are now. Only PNG pictures in the output itself are read: a picture
 * in a file or at the cursor (without U=1) is not.
 *
 * The image add-on of xterm 6.0 does not know this protocol. When a release
 * of it draws placeholders (xtermjs/xterm.js#5711), it replaces this file.
 */
export function placeholderPictures(term: Terminal) {
  const pictures = new Map<number, Picture>();
  let sending:
    { keys: Command["keys"]; data: string[]; size: number } | undefined;
  let layer: HTMLCanvasElement | undefined;
  let disposed = false;

  const remove = (id: number) => {
    pictures.get(id)?.bitmap?.close();
    pictures.delete(id);
  };
  const place = (picture: Picture, keys: Command["keys"]) => {
    if (keys.get("U") !== "1") return;
    picture.columns = Number(keys.get("c")) || 0;
    picture.rows = Number(keys.get("r")) || 0;
  };
  const repaint = () => paint(0, term.rows - 1);

  const receive = async (keys: Command["keys"], data: string) => {
    const id = Number(keys.get("i"));
    if (!id || keys.get("f") !== "100" || (keys.get("t") ?? "d") !== "d")
      return;
    const picture: Picture = { columns: 0, rows: 0 };
    place(picture, keys);
    remove(id);
    pictures.set(id, picture);
    try {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      // The size is at a fixed place in a PNG. A small file can hold a
      // picture that fills the memory, so look before it is decoded.
      const head = new DataView(bytes.buffer);
      if (head.getUint32(16) * head.getUint32(20) >= pixelLimit)
        throw Error("The picture is too large");
      const bitmap = await createImageBitmap(
        new Blob([bytes], { type: "image/png" }),
      );
      // The program can replace or delete it in the meantime.
      if (disposed || pictures.get(id) !== picture) return bitmap.close();
      picture.bitmap = bitmap;
    } catch {
      // The picture that it replaces is gone from the screen too.
      if (pictures.get(id) === picture) pictures.delete(id);
      return repaint();
    }
    const bytes = ({ bitmap }: Picture) =>
      bitmap ? bitmap.width * bitmap.height * 4 : 0;
    let kept = 0;
    for (const each of pictures.values()) kept += bytes(each);
    for (const [old, each] of pictures) {
      if (kept <= storeLimit || each === picture) break;
      kept -= bytes(each);
      remove(old);
    }
    repaint();
  };

  const reader = graphicsReader(({ keys, data }) => {
    // The later parts of a picture say only whether more parts come.
    if (sending && !keys.has("a")) {
      sending.size += data.length;
      if (sending.size <= fileLimit) sending.data.push(data);
      if (keys.get("m") === "1") return;
      const { keys: first, data: parts, size } = sending;
      sending = undefined;
      if (size <= fileLimit) void receive(first, parts.join(""));
      return;
    }
    sending = undefined;
    const action = keys.get("a");
    const id = Number(keys.get("i"));
    if (action === "t" || (action === "T" && keys.get("U") === "1")) {
      if (keys.get("m") === "1")
        sending = { keys, data: [data], size: data.length };
      else void receive(keys, data);
    } else if (action === "p") {
      const picture = pictures.get(id);
      if (picture) place(picture, keys);
      repaint();
    } else if (action === "d") {
      const what = keys.get("d") ?? "a";
      if (what === "I") remove(id);
      else if (what === "A") [...pictures.keys()].forEach(remove);
      else
        for (const [each, picture] of pictures)
          if (what === "a" || (what === "i" && each === id))
            picture.columns = picture.rows = 0;
      repaint();
    }
  });

  const paint = (start: number, end: number) => {
    const screen = term.element?.querySelector<HTMLElement>(".xterm-screen");
    if (disposed || !screen?.clientWidth || (!layer && !pictures.size)) return;
    if (!layer) {
      layer = document.createElement("canvas");
      layer.className = "placeholder-layer";
      screen.append(layer);
    }
    const width = Math.round(screen.clientWidth * devicePixelRatio);
    const height = Math.round(screen.clientHeight * devicePixelRatio);
    if (layer.width !== width || layer.height !== height) {
      layer.width = width;
      layer.height = height;
      start = 0;
      end = term.rows - 1;
    }
    const context = layer.getContext("2d")!;
    context.imageSmoothingQuality = "high";
    const x = (column: number) => Math.round((column * width) / term.cols);
    const y = (row: number) => Math.round((row * height) / term.rows);
    const buffer = term.buffer.active;
    const cell = buffer.getNullCell();
    for (let row = start; row <= end; row++) {
      context.clearRect(0, y(row), width, y(row + 1) - y(row));
      const line = pictures.size && buffer.getLine(buffer.viewportY + row);
      if (!line || !line.translateToString().includes("\u{E01EF}")) continue;
      // Cells side by side that show one row of one picture are drawn as one.
      let run: { from: number; tile: Tile } | undefined;
      let left: Tile | undefined;
      const draw = (to: number) => {
        const picture = run && pictures.get(run.tile.id);
        if (!run || !picture?.bitmap || !picture.columns || !picture.rows)
          return;
        // The picture keeps its shape, in the middle of its cells.
        const { bitmap, columns, rows } = picture;
        const boxX = x(run.from - run.tile.column);
        const boxY = y(row - run.tile.row);
        const boxWidth = x(run.from - run.tile.column + columns) - boxX;
        const boxHeight = y(row - run.tile.row + rows) - boxY;
        const scale = Math.min(
          boxWidth / bitmap.width,
          boxHeight / bitmap.height,
        );
        const wide = bitmap.width * scale;
        const high = bitmap.height * scale;
        context.save();
        context.beginPath();
        context.rect(
          x(run.from),
          y(row),
          x(to) - x(run.from),
          y(row + 1) - y(row),
        );
        context.clip();
        context.drawImage(
          bitmap,
          boxX + (boxWidth - wide) / 2,
          boxY + (boxHeight - high) / 2,
          wide,
          high,
        );
        context.restore();
      };
      for (let column = 0; column < line.length; column++) {
        line.getCell(column, cell);
        const tile = cell.isFgDefault()
          ? undefined
          : tileOf(cell.getChars(), cell.getFgColor(), left);
        const joins =
          tile &&
          left &&
          tile.id === left.id &&
          tile.row === left.row &&
          tile.column === left.column + 1;
        if (!joins) {
          draw(column);
          run = tile && { from: column, tile };
        }
        left = tile;
      }
      draw(line.length);
    }
  };
  const rendered = term.onRender(({ start, end }) => paint(start, end));

  return {
    push: reader.push,
    /** The screen comes again from the start. Its pictures are kept: the
     * program does not send them again. */
    reset() {
      sending = undefined;
      reader.reset();
    },
    dispose() {
      disposed = true;
      rendered.dispose();
      [...pictures.keys()].forEach(remove);
      layer?.remove();
    },
  };
}
