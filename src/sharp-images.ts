import type { ImageAddon } from "@xterm/addon-image";

type Sizes = {
  css: {
    cell: { width: number; height: number };
    canvas: { width: number; height: number };
  };
};
type Picture = HTMLCanvasElement | ImageBitmap;
type Storage = {
  addImage(picture: Picture): void;
  advanceCursor(height: number): void;
};
type Inline = {
  _resize(width: number, height: number): [number, number];
  _dim(text: string, total: number, cell: number): number;
};
type Internals = {
  _renderer?: object;
  _handlers?: Map<string, Partial<Inline> & { _storage?: Partial<Storage> }>;
  _report?: (text: string) => void;
};

/** A larger picture than this many pixels is not made. */
export const pixelLimit = 16_777_216;

/**
 * Makes the picture layer use the pixels of the display.
 *
 * The image add-on sizes its layer and the cells in CSS pixels. On a
 * display with two device pixels for each CSS pixel the browser then
 * stretches the layer to twice its size, and every picture looks soft,
 * however many pixels its file has. The add-on reads its sizes from one
 * place, so that place answers in device pixels here, and the style sheet
 * shows the larger layer at the size of the screen.
 *
 * A picture keeps the size it had on the screen. The sizes that programs
 * give and get stay in CSS pixels, as on a display with one device pixel
 * for each:
 * - An inline picture with no size, or a size in pixels, is that many CSS
 *   pixels wide. It is made from its file at the width in device pixels.
 * - A sixel picture has no more pixels to give, so it is enlarged.
 * - A program that asks for the size of the sixel area gets CSS pixels.
 */
export function sharpImages(addon: ImageAddon, ratio = () => devicePixelRatio) {
  const inner = addon as unknown as Internals;
  const renderer = inner._renderer;
  const inline = inner._handlers?.get("iip");
  const sixel = inner._handlers?.get("sixel");
  const storage = sixel?._storage;
  const report = inner._report;
  const read =
    renderer &&
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(renderer),
      "dimensions",
    )?.get;
  const { _resize: resize, _dim: dim } = inline ?? {};
  const { addImage, advanceCursor } = storage ?? {};
  // A later add-on that keeps these elsewhere draws as it did before.
  if (!read || !resize || !dim || !addImage || !advanceCursor || !report)
    return false;
  const scale = () => Math.max(1, ratio() || 1);

  Object.defineProperty(renderer, "dimensions", {
    configurable: true,
    get(): Sizes | undefined {
      const sizes = read.call(this) as Sizes | undefined;
      if (!sizes) return sizes;
      const { cell, canvas } = sizes.css;
      return {
        ...sizes,
        css: {
          ...sizes.css,
          cell: { width: cell.width * scale(), height: cell.height * scale() },
          canvas: {
            width: Math.round(canvas.width * scale()),
            height: Math.round(canvas.height * scale()),
          },
        },
      };
    },
  });

  inline!._resize = (width, height) =>
    resize.call(inline, width * scale(), height * scale());
  inline!._dim = (text, total, cell) =>
    dim.call(inline, text, total, cell) * (text.endsWith("px") ? scale() : 1);

  sixel!._storage = {
    addImage: (picture) => addImage.call(storage, enlarged(picture, scale())),
    advanceCursor: (height) => advanceCursor.call(storage, height * scale()),
  };

  inner._report = (text) =>
    report.call(
      addon,
      text.replace(
        // The answer to a question about the size of the sixel area.
        /^(\x1b\[\?2;0;)(\d+);(\d+)S$/,
        (_, head: string, width: string, height: string) =>
          `${head}${Math.round(+width / scale())};${Math.round(+height / scale())}S`,
      ),
    );
  return true;
}

function enlarged(picture: Picture, scale: number) {
  const width = Math.round(picture.width * scale);
  const height = Math.round(picture.height * scale);
  // A picture too large to enlarge keeps its pixels and shows smaller.
  if (scale === 1 || width * height > pixelLimit) return picture;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d")?.drawImage(picture, 0, 0, width, height);
  return canvas;
}
