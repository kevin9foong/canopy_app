import type { ImageAddon } from "@xterm/addon-image";

type Dimensions = {
  css: {
    cell: { width: number; height: number };
    canvas: { width: number; height: number };
  };
};

/**
 * Makes the picture layer use the pixels of the display.
 *
 * The image add-on sizes its layer, the cells and the size it reports to
 * programs in CSS pixels. On a display with two device pixels for each CSS
 * pixel the browser then stretches every picture to twice its size, and it
 * looks soft. The add-on reads all of these from one place, so that place
 * answers in device pixels here, and the style sheet shows the larger layer
 * at the size of the screen. A program that asks for the cell size gets
 * device pixels, as it does from terminals that draw pictures natively.
 */
export function sharpImages(addon: ImageAddon, ratio = () => devicePixelRatio) {
  const renderer = (addon as unknown as { _renderer?: object })._renderer;
  const read =
    renderer &&
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(renderer),
      "dimensions",
    )?.get;
  // A later add-on that keeps its sizes elsewhere draws as it did before.
  if (!renderer || !read) return false;
  Object.defineProperty(renderer, "dimensions", {
    configurable: true,
    get(): Dimensions | undefined {
      const sizes = read.call(this) as Dimensions | undefined;
      const scale = ratio();
      if (!sizes || !(scale > 1)) return sizes;
      const { cell, canvas } = sizes.css;
      return {
        ...sizes,
        css: {
          ...sizes.css,
          cell: { width: cell.width * scale, height: cell.height * scale },
          canvas: {
            width: Math.round(canvas.width * scale),
            height: Math.round(canvas.height * scale),
          },
        },
      };
    },
  });
  return true;
}
