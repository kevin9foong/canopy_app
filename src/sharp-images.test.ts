import { expect, it } from "vitest";
import type { ImageAddon } from "@xterm/addon-image";
import { sharpImages } from "./sharp-images";

// The add-on keeps a renderer whose "dimensions" every size comes from.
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
const addon = (renderer?: object) =>
  ({ _renderer: renderer }) as unknown as ImageAddon;

it("gives the picture layer the pixels of a dense display", () => {
  const renderer = new Renderer();
  let ratio = 2;
  expect(sharpImages(addon(renderer), () => ratio)).toBe(true);
  expect(renderer.dimensions.css).toEqual({
    cell: { width: 16.8, height: 36 },
    canvas: { width: 1412, height: 864 },
  });
  // What the add-on derives from it follows, and the rest is untouched.
  expect(renderer.cellSize).toEqual({ width: 16.8, height: 36 });
  expect(renderer.dimensions.device.cell.width).toBe(17);
  // The layer has whole pixels at a ratio that is not a whole number.
  ratio = 1.5;
  expect(renderer.dimensions.css.canvas).toEqual({ width: 1059, height: 648 });
  // A window that moves to a display with one pixel for each point.
  ratio = 1;
  expect(renderer.dimensions.css.canvas).toEqual({ width: 706, height: 432 });
});

it("leaves an add-on alone that keeps its sizes elsewhere", () => {
  expect(sharpImages(addon(), () => 2)).toBe(false);
  expect(sharpImages(addon({}), () => 2)).toBe(false);
});
