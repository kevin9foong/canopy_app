import { WebglAddon } from "@xterm/addon-webgl";
import type { Terminal } from "@xterm/xterm";

// A page can have 16 drawing contexts. The next one takes the oldest away,
// so the panes share fewer than that among them.
export const contextLimit = 12;
// What the add-on keeps to itself. Without it a pane out of view only takes
// more memory.
type Internals = {
  _renderer?: {
    _glyphRenderer?: {
      value?: { _atlasTextures?: { texture: WebGLTexture; version: number }[] };
    };
  };
};

export type Holder = {
  inView(): boolean;
  /** The pane gives its context up and draws with the DOM. */
  release(): void;
};

/** Shares the drawing contexts of a page. A pane that is not in view gives
 * its context to one that is, the one that asked longest ago first. */
export function contextPool(limit: number) {
  const holders = new Set<Holder>();
  return {
    claim(holder: Holder) {
      if (!holders.delete(holder) && holders.size >= limit) {
        const spare = [...holders].find((other) => !other.inView());
        if (!spare) return false;
        holders.delete(spare);
        spare.release();
      }
      holders.add(holder);
      return true;
    },
    free: (holder: Holder) => void holders.delete(holder),
  };
}

const pool = contextPool(contextLimit);

/** The extra device pixels for each cell. The GPU draws a cell in whole
 * device pixels and drops the rest of a wider glyph. Text keeps the width
 * that is nearest to the one of the font. */
export function cellSpacing(glyphWidth: number, ratio: number) {
  const width = glyphWidth * ratio;
  return Math.round(width) - Math.floor(width);
}

/**
 * Draws a terminal with the GPU, which on macOS is Metal below WebGL. The
 * DOM draws it when the GPU cannot: with no WebGL, when the system takes the
 * context away, or when too many panes are in view.
 */
export function gpuRenderer(
  term: Terminal,
  options: {
    wanted(): boolean;
    inView(): boolean;
    glyphWidth(): number;
    /** The size of a cell changed, because the other renderer draws now. */
    changed(): void;
    /** Ends a resize that xterm put off for a pane out of view. */
    settle(): void;
  },
) {
  let addon: WebglAddon | undefined;
  let canvas: HTMLCanvasElement | null = null;
  // The size of the canvas while its pane is out of view.
  let full: { width: number; height: number } | undefined;
  // A system that gives no context, or keeps taking it away, gets no more
  // requests.
  let chances = 3;
  // The size of a cell follows the pixels of the display.
  let display: MediaQueryList | undefined;

  const holder: Holder = { inView: options.inView, release: detach };

  function lost() {
    chances--;
    detach();
    options.changed();
  }

  function detach() {
    pool.free(holder);
    if (!addon) return;
    canvas?.removeEventListener("webglcontextlost", lost);
    display?.removeEventListener("change", onDisplay);
    const context = canvas?.getContext("webgl2");
    addon.dispose();
    addon = undefined;
    // Without this the context counts until the canvas is collected.
    context?.getExtension("WEBGL_lose_context")?.loseContext();
    canvas = null;
    full = undefined;
    term.options.letterSpacing = 0;
  }

  function attach() {
    if (!chances || !pool.claim(holder) || addon) return;
    const next = new WebglAddon();
    try {
      term.loadAddon(next);
    } catch {
      chances--;
      next.dispose();
      pool.free(holder);
      return;
    }
    addon = next;
    // The other canvases in the terminal have a class.
    canvas =
      term.element?.querySelector<HTMLCanvasElement>(
        ".xterm-screen > canvas:not([class])",
      ) ?? null;
    // The add-on waits three seconds for a lost context, with an empty pane.
    canvas?.addEventListener("webglcontextlost", lost);
  }

  /** Call when the pane goes out of view. The context stays, so that a visit
   * back is quick, but not what fills it: the pictures, about 70 MB for a
   * full window on a dense display, and its copy of the glyphs drawn so far,
   * about 60 MB after a program with many colours. */
  function hide() {
    if (!canvas) return;
    // It would give the canvas its full size again.
    options.settle();
    if (canvas.width === 1) return;
    full = { width: canvas.width, height: canvas.height };
    canvas.width = canvas.height = 1;
    const gl = canvas.getContext("webgl2");
    const glyphs = (addon as Internals)._renderer?._glyphRenderer?.value;
    if (!gl) return;
    for (const copy of glyphs?._atlasTextures ?? []) {
      gl.deleteTexture(copy.texture);
      copy.texture = gl.createTexture();
      // The next time that the pane draws, it copies the glyphs again.
      copy.version = -1;
    }
  }

  function onDisplay() {
    options.changed();
    // xterm gives also a hidden canvas its new size.
    requestAnimationFrame(() => {
      if (!options.inView()) update();
    });
  }

  /** Call before a pane is measured: when it comes in view, and after a
   * change of its size, its font or the settings. True when the other
   * renderer draws from now on. */
  function update() {
    const before = addon;
    if (!options.wanted()) {
      detach();
      chances = 3;
    } else if (options.inView()) {
      attach();
      if (canvas?.width === 1) Object.assign(canvas, full);
    }
    if (addon) {
      const spacing = cellSpacing(options.glyphWidth(), devicePixelRatio);
      term.options.letterSpacing = spacing;
      display?.removeEventListener("change", onDisplay);
      display = window.matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
      display.addEventListener("change", onDisplay);
    }
    // A new font gives also a hidden canvas its full size.
    if (!options.inView()) hide();
    return addon !== before;
  }

  return {
    get active() {
      return !!addon;
    },
    hide,
    update,
    dispose: detach,
  };
}
