import { WebglAddon } from "@xterm/addon-webgl";
import type { Terminal } from "@xterm/xterm";

// A page can have 16 drawing contexts. The next one takes the oldest away,
// so the panes share fewer than that among them.
export const contextLimit = 12;
// A context has its own copy of each glyph drawn so far, up to about 60 MB
// after a program with many colours. Only the panes that went out of view
// last keep theirs, so that a visit back to them is quick.
export const spareLimit = 2;
export type Holder = {
  inView(): boolean;
  /** The pane gives its context up and draws with the DOM. */
  release(): void;
};

/** Shares the drawing contexts of a page. Panes in view come first. Of the
 * others, `spares` keep their context, the ones that asked for it last. */
export function contextPool(limit: number, spares: number) {
  const holders = new Set<Holder>();
  return {
    claim(holder: Holder) {
      holders.delete(holder);
      const hidden = [...holders].filter((other) => !other.inView());
      const room = Math.max(0, limit - 1 - (holders.size - hidden.length));
      const kept = Math.min(spares, room);
      for (const other of hidden.slice(0, Math.max(0, hidden.length - kept))) {
        holders.delete(other);
        other.release();
      }
      if (holders.size >= limit) return false;
      holders.add(holder);
      return true;
    },
    free: (holder: Holder) => void holders.delete(holder),
  };
}

const pool = contextPool(contextLimit, spareLimit);
// WebGL is not there at all. No pane asks again.
let missing = false;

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
  },
) {
  let addon: WebglAddon | undefined;
  let canvas: HTMLCanvasElement | null = null;
  // The size of the canvas while its pane is out of view.
  let full: { width: number; height: number } | undefined;
  // A system that keeps taking the context away gets no more requests.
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
    display?.removeEventListener("change", options.changed);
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
    if (missing || !chances || !pool.claim(holder) || addon) return;
    const next = new WebglAddon();
    try {
      term.loadAddon(next);
    } catch {
      missing = true;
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

  return {
    get active() {
      return !!addon;
    },
    /** Call when the pane goes out of view. The context stays, so that a visit
     * back is quick, but not its pictures: they are the size of the pane and
     * take about 70 MB for a full window on a dense display. */
    hide() {
      if (!canvas || full) return;
      full = { width: canvas.width, height: canvas.height };
      canvas.width = canvas.height = 1;
    },
    /** Call before a pane is measured: when it comes in view, and after a
     * change of its size, its font or the settings. True when the other
     * renderer draws from now on. */
    update() {
      const before = addon;
      if (!options.wanted()) detach();
      else if (options.inView()) {
        attach();
        // A new font or display gave the canvas its new size already.
        if (canvas?.width === 1) Object.assign(canvas, full);
        full = undefined;
      }
      if (addon) {
        const spacing = cellSpacing(options.glyphWidth(), devicePixelRatio);
        term.options.letterSpacing = spacing;
        display?.removeEventListener("change", options.changed);
        display = window.matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
        display.addEventListener("change", options.changed);
      }
      return addon !== before;
    },
    dispose: detach,
  };
}
