import { expect, it } from "vitest";
import type { ImageAddon } from "@xterm/addon-image";
import { sharpImages } from "./sharp-images";

// The parts of the add-on that hold a size, with the names it gives them.
class Renderer {
  get dimensions() {
    return {
      device: { cell: { width: 17, height: 36 } },
      css: {
        cell: { width: 8.4, height: 18 },
        canvas: { width: 706, height: 432 },
      },
    };
  }
  get cellSize() {
    return this.dimensions.css.cell;
  }
}
function parts() {
  const added: unknown[] = [];
  const advanced: number[] = [];
  const reports: string[] = [];
  const storage = {
    addImage: (picture: unknown) => void added.push(picture),
    advanceCursor: (height: number) => void advanced.push(height),
  };
  const inline = {
    _resize: (width: number, height: number) => [width, height],
    _dim(text: string, _total: number, cell: number) {
      return text.endsWith("px") ? parseInt(text) : parseInt(text) * cell;
    },
  };
  const sixel = { _storage: storage };
  const addon = {
    _renderer: new Renderer(),
    _handlers: new Map<string, object>([
      ["iip", inline],
      ["sixel", sixel],
    ]),
    _report(text: string) {
      reports.push(text);
    },
  };
  return { addon, inline, sixel, added, advanced, reports };
}
const sharp = (addon: object, ratio: () => number) =>
  sharpImages(addon as unknown as ImageAddon, ratio);

it("gives the picture layer the pixels of a dense display", () => {
  const { addon } = parts();
  let ratio = 2;
  expect(sharp(addon, () => ratio)).toBe(true);
  expect(addon._renderer.dimensions.css).toEqual({
    cell: { width: 16.8, height: 36 },
    canvas: { width: 1412, height: 864 },
  });
  // What the add-on derives from it follows, and the rest is untouched.
  expect(addon._renderer.cellSize).toEqual({ width: 16.8, height: 36 });
  expect(addon._renderer.dimensions.device.cell.width).toBe(17);
  // The layer has whole pixels at a ratio that is not a whole number.
  ratio = 1.5;
  expect(addon._renderer.dimensions.css.canvas).toEqual({
    width: 1059,
    height: 648,
  });
  // A window that moves to a display with one pixel for each point.
  ratio = 1;
  expect(addon._renderer.dimensions.css.canvas).toEqual({
    width: 706,
    height: 432,
  });
});

it("keeps the sizes that programs give and get in CSS pixels", () => {
  const { addon, inline, sixel, added, advanced, reports } = parts();
  let ratio = 2;
  sharp(addon, () => ratio);
  // An inline picture of 300 by 100 pixels with no size given.
  expect(inline._resize(300, 100)).toEqual([600, 200]);
  // A size in pixels doubles, and a size in cells follows the cell.
  expect(inline._dim("40px", 1412, 16.8)).toBe(80);
  expect(inline._dim("4", 1412, 16.8)).toBe(67.2);
  // A sixel picture of a height that only moves the cursor.
  sixel._storage.advanceCursor(18);
  expect(advanced).toEqual([36]);
  // The size of the sixel area, and an answer of another kind.
  addon._report("\x1b[?2;0;1412;864S");
  addon._report("\x1b[?1;0;256S");
  expect(reports).toEqual(["\x1b[?2;0;706;432S", "\x1b[?1;0;256S"]);

  ratio = 1;
  const picture = { width: 12, height: 12 };
  sixel._storage.addImage(picture as ImageBitmap);
  expect(added).toEqual([picture]);
  expect(inline._resize(300, 100)).toEqual([300, 100]);
  expect(inline._dim("40px", 706, 8.4)).toBe(40);
  addon._report("\x1b[?2;0;706;432S");
  expect(reports.at(-1)).toBe("\x1b[?2;0;706;432S");
});

it("leaves an add-on alone that keeps a size elsewhere", () => {
  for (const missing of ["_renderer", "_handlers", "_report"] as const) {
    const { addon } = parts();
    const before = addon._renderer.dimensions.css.canvas.width;
    delete (addon as Partial<typeof addon>)[missing];
    expect(sharp(addon, () => 2)).toBe(false);
    expect(addon._renderer?.dimensions.css.canvas.width ?? before).toBe(before);
  }
  const { addon, inline } = parts();
  addon._handlers.delete("sixel");
  expect(sharp(addon, () => 2)).toBe(false);
  expect(inline._resize(300, 100)).toEqual([300, 100]);
});
