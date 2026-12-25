import { expect, it } from "vitest";
import type { ImageAddon } from "@xterm/addon-image";
import { pixelLimit, sharpImages } from "./sharp-images";

type Header = { width: string; height: string; keep: boolean };

// The parts of the add-on that hold a size, with the names and the
// arithmetic it gives them. The screen is 84 by 24 cells of 8.4 by 18.
function parts(measured = true) {
  const added: { width: number; height: number }[] = [];
  const advanced: number[] = [];
  const reports: string[] = [];
  const fills: (number | string)[][] = [];
  const context = {
    fillStyle: "" as unknown,
    save() {},
    restore() {},
    createPattern: (tile: { width: number }) => "pattern " + tile.width,
    fillRect(...box: number[]) {
      fills.push([String(this.fillStyle), ...box]);
    },
    drawImage() {},
  };
  const canvas = () => ({
    width: 0,
    height: 0,
    getContext: () => context,
    ownerDocument: page,
  });
  const page = { createElement: canvas };
  class Renderer {
    canvas = canvas();
    document = page;
    get dimensions() {
      if (!measured) return undefined;
      return {
        device: { cell: { width: 17, height: 36 } },
        css: {
          cell: { width: 8.4, height: 18 },
          canvas: { width: 706, height: 432 },
        },
      };
    }
    get cellSize() {
      return {
        width: this.dimensions?.css.cell.width || -1,
        height: this.dimensions?.css.cell.height || -1,
      };
    }
    drawPlaceholder(col: number, row: number, count = 1) {
      fills.push(["strip", col, row, count]);
    }
  }
  const renderer = new Renderer();
  const storage = {
    addImage: (picture: { width: number; height: number }) =>
      void added.push(picture),
    advanceCursor: (height: number) => void advanced.push(height),
  };
  const inline = {
    header: { width: "auto", height: "auto", keep: true } as Header,
    _resize(w: number, h: number) {
      const cw = renderer.dimensions?.css.cell.width || 7;
      const ch = renderer.dimensions?.css.cell.height || 14;
      const width = renderer.dimensions?.css.canvas.width || cw * 84;
      const height = renderer.dimensions?.css.canvas.height || ch * 24;
      const rw = this._dim(this.header.width, width, cw);
      const rh = this._dim(this.header.height, height, ch);
      if (!rw && !rh) {
        const f = Math.min(width / w, (height - ch) / h);
        return f < 1 ? [w * f, h * f] : [w, h];
      }
      if (!rw) return [(w * rh) / h, rh];
      return this.header.keep || !rh ? [rw, (h * rw) / w] : [rw, rh];
    },
    _dim(text: string, total: number, cell: number) {
      if (text === "auto") return 0;
      if (text.endsWith("%")) return (parseInt(text) * total) / 100;
      if (text.endsWith("px")) return parseInt(text);
      return parseInt(text) * cell;
    },
  };
  const sixel = { _storage: storage };
  const addon = {
    _renderer: renderer,
    _handlers: new Map<string, object>([
      ["iip", inline],
      ["sixel", sixel],
    ]),
    _report(text: string) {
      reports.push(text);
    },
  };
  // The cells that a picture takes, as the add-on counts them.
  const cells = (w: number, h: number, header: Partial<Header> = {}) => {
    inline.header = { width: "auto", height: "auto", keep: true, ...header };
    const [wide, high] = inline._resize(w, h).map(Math.floor);
    const cell = renderer.cellSize;
    return {
      pixels: [wide, high],
      cells: [Math.ceil(wide / cell.width), Math.ceil(high / cell.height)],
    };
  };
  return { addon, inline, sixel, added, advanced, reports, fills, cells };
}
const sharp = (addon: object, ratio: () => number) =>
  sharpImages(addon as unknown as ImageAddon, ratio);

it("gives the picture layer the pixels of a dense display", () => {
  const { addon } = parts();
  let ratio = 2;
  expect(sharp(addon, () => ratio)).toBe(true);
  expect(addon._renderer.dimensions?.css).toEqual({
    cell: { width: 16.8, height: 36 },
    canvas: { width: 1412, height: 864 },
  });
  // What the add-on derives from it follows, and the rest is untouched.
  expect(addon._renderer.cellSize).toEqual({ width: 16.8, height: 36 });
  expect(addon._renderer.dimensions?.device.cell.width).toBe(17);
  // The layer has whole pixels at a ratio that is not a whole number.
  ratio = 1.5;
  expect(addon._renderer.dimensions?.css.canvas).toEqual({
    width: 1059,
    height: 648,
  });
  // A window that moves to a display with one pixel for each point.
  ratio = 1;
  expect(addon._renderer.dimensions?.css.canvas).toEqual({
    width: 706,
    height: 432,
  });
});

it("gives an inline picture the cells it takes at one pixel for each point", () => {
  const sizes: [number, number, Partial<Header>][] = [
    [300, 100, {}],
    [3000, 1000, {}],
    [100, 3000, {}],
    [300, 100, { width: "10" }],
    [300, 100, { width: "50%" }],
    [300, 100, { width: "40px" }],
    // The height lands on the edge of a row: 36 pixels in rows of 18.
    [300, 100, { width: "110px" }],
    [300, 100, { height: "3" }],
    [300, 100, { height: "40px" }],
    [300, 100, { height: "50%" }],
    [1, 1, { width: "4", height: "2", keep: false }],
    [1, 1, { width: "4", height: "2" }],
    [1, 1, { width: "40px", height: "20px", keep: false }],
  ];
  for (const [w, h, header] of sizes) {
    const plain = parts().cells(w, h, header);
    for (const ratio of [2, 3]) {
      const dense = parts();
      sharp(dense.addon, () => ratio);
      const made = dense.cells(w, h, header);
      const label = `${w}x${h} ${JSON.stringify(header)} at ${ratio}`;
      expect(made.cells, label).toEqual(plain.cells);
      // The picture is made with the device pixels of that size.
      expect(made.pixels, label).toEqual(plain.pixels.map((p) => p * ratio));
    }
  }
});

it("shows a picture with too many device pixels smaller", () => {
  // A tall picture as wide as a screen of 1412 CSS pixels at ratio 2:
  // 2824 by 8472 device pixels.
  const { addon, cells } = parts();
  sharp(addon, () => 4);
  const { pixels } = cells(1000, 3000, { width: "100%" });
  expect(pixels[0] * pixels[1]).toBeLessThan(pixelLimit);
  expect(pixels[0] * pixels[1]).toBeGreaterThan(pixelLimit * 0.99);
  expect(pixels[1] / pixels[0]).toBeCloseTo(3, 2);
});

it("keeps the sizes that sixel programs give and get in CSS pixels", () => {
  const { addon, sixel, added, advanced, reports } = parts();
  let ratio = 2;
  sharp(addon, () => ratio);
  sixel._storage.addImage({ width: 12, height: 10 });
  expect(added.at(-1)).toMatchObject({ width: 24, height: 20 });
  // A picture too large to enlarge keeps its pixels.
  const large = { width: 2100, height: 2000 };
  sixel._storage.addImage(large);
  expect(added.at(-1)).toBe(large);
  // A sixel picture of a height that only moves the cursor.
  sixel._storage.advanceCursor(18);
  expect(advanced).toEqual([36]);
  // The size of the sixel area, and an answer of another kind.
  addon._report("\x1b[?2;0;1412;864S");
  addon._report("\x1b[?1;0;256S");
  expect(reports).toEqual(["\x1b[?2;0;706;432S", "\x1b[?1;0;256S"]);

  ratio = 1;
  const picture = { width: 12, height: 10 };
  sixel._storage.addImage(picture);
  expect(added.at(-1)).toBe(picture);
  addon._report("\x1b[?2;0;706;432S");
  expect(reports.at(-1)).toBe("\x1b[?2;0;706;432S");
});

it("marks the place of a picture that is gone across a wide pane", () => {
  const { addon, fills } = parts();
  let ratio = 2;
  sharp(addon, () => ratio);
  // Column 92 is past the end of the add-on's strip of 1536 pixels.
  addon._renderer.drawPlaceholder(92, 3, 2);
  expect(fills.at(-1)).toEqual(["pattern 4", 92 * 16.8, 108, 33.6, 36]);
  ratio = 1;
  addon._renderer.drawPlaceholder(92, 3, 2);
  expect(fills.at(-1)).toEqual(["strip", 92, 3, 2]);
});

it("changes no size before the terminal has measured a cell", () => {
  const { addon, sixel, added, reports, cells } = parts(false);
  expect(sharp(addon, () => 2)).toBe(true);
  expect(cells(70, 28).cells).toEqual(parts(false).cells(70, 28).cells);
  const picture = { width: 14, height: 14 };
  sixel._storage.addImage(picture);
  expect(added).toEqual([picture]);
  addon._report("\x1b[?2;0;588;336S");
  expect(reports).toEqual(["\x1b[?2;0;588;336S"]);
});

it("leaves an add-on alone that keeps a size elsewhere", () => {
  for (const missing of ["_renderer", "_handlers", "_report"] as const) {
    const { addon } = parts();
    const renderer = addon._renderer;
    delete (addon as Partial<typeof addon>)[missing];
    expect(
      sharp(addon, () => 2),
      missing,
    ).toBe(false);
    expect(renderer.dimensions?.css.canvas.width, missing).toBe(706);
  }
  const { addon, cells } = parts();
  addon._handlers.delete("sixel");
  expect(sharp(addon, () => 2)).toBe(false);
  expect(cells(300, 100).pixels).toEqual([300, 100]);
  expect(addon._renderer.dimensions?.css.canvas.width).toBe(706);
});
