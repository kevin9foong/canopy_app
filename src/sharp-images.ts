import type { ImageAddon } from "@xterm/addon-image";

type Sizes = {
  css: {
    cell: { width: number; height: number };
    canvas: { width: number; height: number };
  };
};
type Picture = HTMLCanvasElement | ImageBitmap;
type Renderer = {
  cellSize: { width: number; height: number };
  canvas?: HTMLCanvasElement;
  document?: Document;
  drawPlaceholder(col: number, row: number, count?: number): void;
};
type Storage = {
  addImage(picture: Picture): void;
  advanceCursor(height: number): void;
};
type Inline = {
  _resize(width: number, height: number): [number, number];
  _dim(text: string, total: number, cell: number): number;
};
type Internals = {
  _renderer?: Partial<Renderer>;
  _handlers?: Map<string, Partial<Inline> & { _storage?: Partial<Storage> }>;
  _report?: (text: string) => void;
};

/** A picture has fewer pixels than this. */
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
  const placeholder = renderer?.drawPlaceholder;
  const { _resize: resize, _dim: dim } = inline ?? {};
  const { addImage, advanceCursor } = storage ?? {};
  // A later add-on that keeps one of these elsewhere draws as it did before.
  if (
    !read ||
    !placeholder ||
    !resize ||
    !dim ||
    !addImage ||
    !advanceCursor ||
    !report
  )
    return false;
  const sizes = () => read.call(renderer) as Sizes | undefined;
  // Before the terminal has measured a cell, the add-on assumes a size in
  // CSS pixels, and nothing here changes it.
  const scale = () => {
    const pixels = sizes()?.css.cell.width ? ratio() : 1;
    return pixels > 1 ? pixels : 1;
  };

  Object.defineProperty(renderer, "dimensions", {
    configurable: true,
    get(): Sizes | undefined {
      const read = sizes();
      if (!read) return read;
      const { cell, canvas } = read.css;
      return {
        ...read,
        css: {
          ...read.css,
          cell: { width: cell.width * scale(), height: cell.height * scale() },
          canvas: {
            width: Math.round(canvas.width * scale()),
            height: Math.round(canvas.height * scale()),
          },
        },
      };
    },
  });

  inline!._resize = (width, height) => {
    const pixels = scale();
    const [wide, high] = resize
      .call(inline, width * pixels, height * pixels)
      // Whole CSS pixels, so the picture takes the cells it takes on a
      // display with one device pixel for each.
      .map((side) => Math.floor(side / pixels) * pixels);
    // A picture with too many pixels shows smaller, not at all otherwise.
    const over = Math.sqrt((wide * high) / pixelLimit);
    return over < 1 ? [wide, high] : [wide / over - 1, high / over - 1];
  };
  inline!._dim = (text, total, cell) =>
    dim.call(inline, text, total, cell) * (text.endsWith("px") ? scale() : 1);

  sixel!._storage = {
    addImage: (picture) =>
      addImage.call(storage, enlarged(picture, scale(), renderer.document)),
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

  // The add-on marks the place of a picture it let go with a pattern that
  // it keeps as a strip one screen wide in CSS pixels. The layer is wider
  // than the strip here, so the pattern is drawn as a fill.
  renderer.drawPlaceholder = (col, row, count = 1) => {
    const pixels = Math.round(scale());
    if (pixels === 1) return placeholder.call(renderer, col, row, count);
    const { width, height } = renderer.cellSize ?? { width: -1, height: -1 };
    const context = renderer.canvas?.getContext("2d");
    const tile = renderer.canvas?.ownerDocument.createElement("canvas");
    const paint = tile?.getContext("2d");
    if (!context || !tile || !paint || width === -1 || height === -1) return;
    tile.width = tile.height = 2 * pixels;
    paint.fillStyle = "#000";
    paint.fillRect(0, 0, 2 * pixels, 2 * pixels);
    paint.fillStyle = "#fff";
    paint.fillRect(0, 0, pixels, pixels);
    paint.fillRect(pixels, pixels, pixels, pixels);
    const pattern = context.createPattern(tile, "repeat");
    if (!pattern) return;
    context.save();
    context.fillStyle = pattern;
    context.fillRect(col * width, row * height, width * count, height);
    context.restore();
  };
  return true;
}

function enlarged(picture: Picture, scale: number, page = document) {
  const width = Math.round(picture.width * scale);
  const height = Math.round(picture.height * scale);
  // A picture too large to enlarge keeps its pixels and shows smaller.
  if (scale === 1 || width * height >= pixelLimit) return picture;
  const canvas = page.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d")?.drawImage(picture, 0, 0, width, height);
  return canvas;
}
