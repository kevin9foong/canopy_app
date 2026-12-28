import type { Terminal } from "@xterm/xterm";
import { drawingUrl, drawMermaid } from "./diagram";
import {
  diagramsIn,
  findDiagrams,
  unknownDiagram,
  type DiagramRows,
} from "./diagram-rows";
import { diagramName, type ScreenText } from "./preview-text";

/** Rows above and below the screen to read, so that a diagram that scrolls
 * out is still a whole one. */
const beyond = 80;

/** The longest wait for a look at the rows while output streams. */
const pause = 150;

/**
 * The waits before each look for the reply of a diagram that is not known. An
 * agent writes its reply to the session file only after it drew it. A diagram
 * that no agent wrote, such as one in an editor, is never found.
 */
const waits = [300, 1000, 3000, 10_000, 10_000, 10_000];

type Drawing = {
  source: string;
  url: string;
  width: number;
  height: number;
};

/** The padding and the line of the box around a picture, in pixels. */
const frame = 14;
/** The room that the buttons take beside a picture, in pixels. */
const besides = 140;
/**
 * The least scale of a drawing here. Under it nobody can make out the words,
 * and the text says more. Preview asks for larger words, because it has the
 * room for them: here most diagrams would then stay text.
 */
const smallest = 0.35;

/**
 * A flowchart that runs down, made to run to the right. A pane is wide, and
 * the text of a diagram takes few rows, so a chart that runs down is often
 * too small there to read.
 */
export const sideways = (source: string): string | undefined => {
  const across = source.replace(
    /^(\s*(?:graph|flowchart)\s+)(?:TD|TB)\b/m,
    "$1LR",
  );
  return across === source ? undefined : across;
};

/**
 * Draws the diagrams of agents over the rows that show their text. The text
 * stays in the terminal below, so that a selection, a copy and Find get it.
 * Only a diagram that an agent wrote is drawn: the same words in an editor
 * or in the output of a command stay as they are.
 */
export function inlineDiagrams(
  term: Terminal,
  {
    mac,
    replies,
    open,
  }: {
    mac: boolean;
    replies: () => Promise<string[]>;
    /** Shows a diagram larger, from the drawing that is in view, or first a
     * menu for it at a place of the window. */
    open: (
      source: string,
      drawn: ScreenText["drawn"],
      menu?: { x: number; y: number },
    ) => void;
  },
) {
  let sources: string[] = [];
  let disposed = false;
  let hidden = false;
  let unknown = "";
  let tries = 0;
  let asking: number | undefined;
  let looking: number | undefined;
  /** The drawing of each source. Nothing while it is made, and null when it
   * cannot be drawn: then its text stays in view. */
  let drawings = new Map<string, Drawing[] | null | undefined>();
  /** The diagrams that the person turned to text, or to a drawing. */
  const asText = new Map<string, boolean>();
  /** How many rows a whole diagram takes. */
  const heights = new Map<string, number>();
  const items = new Map<string, HTMLElement>();
  /** The drawing that is in view for each source, and how wide it is. */
  const views = new Map<string, ScreenText["drawn"]>();
  const layer = document.createElement("div");
  layer.className = "terminal-diagrams";

  const forget = () => {
    for (const made of drawings.values())
      for (const { url } of made ?? []) URL.revokeObjectURL(url);
    drawings = new Map();
  };

  const draw = (source: string) => {
    const into = drawings;
    into.set(source, undefined);
    const make = async (text: string): Promise<Drawing> => {
      const { svg, width } = await drawMermaid(text);
      const [, , wide, high] = (/viewBox="([^"]+)"/.exec(svg)?.[1] ?? "")
        .split(/[\s,]+/)
        .map(Number);
      const height = wide > 0 && high > 0 ? (width * high) / wide : width;
      return { source: text, url: drawingUrl(svg), width, height };
    };
    const across = sideways(source);
    void make(source)
      .then(async (own) => [
        own,
        ...(across
          ? await make(across).then(
              (one) => [one],
              () => [],
            )
          : []),
      ])
      .then(
        (made) => {
          // The palette changed, or the pane is gone.
          if (disposed || into !== drawings)
            return made.forEach(({ url }) => URL.revokeObjectURL(url));
          into.set(source, made);
          look();
        },
        () => void into.set(source, null),
      );
  };

  const ask = () => {
    asking = undefined;
    tries++;
    void replies()
      .then(diagramsIn, () => [])
      .then((next) => {
        if (disposed) return;
        // An agent can start a new session, whose file has less.
        sources = [...new Set([...next, ...sources])].slice(0, 200);
        look();
      });
  };

  /** A new item, with the picture and the buttons over it. */
  const create = (source: string) => {
    const item = document.createElement("div");
    item.className = "terminal-diagram";
    const figure = document.createElement("figure");
    figure.title = `${mac ? "⌘" : "Ctrl"}-click to enlarge`;
    const picture = document.createElement("img");
    picture.draggable = false;
    figure.append(picture);
    const actions = document.createElement("div");
    actions.className = "terminal-diagram-actions";
    const button = (action: string, run: () => void) => {
      const button = document.createElement("button");
      button.type = "button";
      // Tab belongs to the program. Preview output has the key.
      button.tabIndex = -1;
      button.dataset.action = action;
      button.addEventListener("click", run);
      actions.append(button);
      return button;
    };
    const enlarge = () => open(source, views.get(source));
    button("enlarge", enlarge).textContent = "Enlarge";
    button("source", () => {
      asText.set(source, !item.hasAttribute("data-source"));
      look();
    });
    // The keys stay with the terminal, and the program below hears nothing.
    const keep = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
    };
    for (const type of ["mousedown", "mouseup", "click"] as const) {
      actions.addEventListener(type, keep);
      // Without the key, a press goes on to the terminal.
      figure.addEventListener(type, (event) => {
        // The terminal would select a word under the drawing, and show it.
        if (event.button === 2) event.stopPropagation();
        if (event.button || !(mac ? event.metaKey : event.ctrlKey)) return;
        keep(event);
        if (type === "click") enlarge();
      });
    }
    item.addEventListener("contextmenu", (event) => {
      keep(event);
      open(source, views.get(source), { x: event.clientX, y: event.clientY });
    });
    item.append(figure, actions);
    return item;
  };

  /** Puts a diagram over its rows. The first row is one of the screen. */
  const place = (
    item: HTMLElement,
    at: DiagramRows,
    made: Drawing[],
    screen: Element,
  ) => {
    const cut = at.above + at.below > 0;
    const shown = at.last - at.first + 1;
    if (!cut) heights.set(at.source, shown);
    const lines = at.source.split("\n").length;
    const whole = cut ? (heights.get(at.source) ?? lines + 1) : shown;
    const above = !at.above ? 0 : at.below ? at.above : whole - shown;
    item.style.top = (100 * at.first) / term.rows + "%";
    item.style.height = (100 * shown) / term.rows + "%";
    item.style.left = (100 * at.indent) / term.cols + "%";
    // Text can take the last column too, and none of it may stick out.
    item.style.right = "0";
    const [figure, actions] = item.children as unknown as HTMLElement[];
    figure.style.top = (-100 * Math.max(0, above)) / shown + "%";
    figure.style.height = (100 * Math.max(whole, shown)) / shown + "%";
    // The buttons stay on the screen while the diagram scrolls out of it.
    actions.style.top = `calc(${(100 * Math.max(0, -at.first)) / shown}% + 5px)`;
    const cell = screen.clientHeight / term.rows;
    const wide =
      (screen.clientWidth * (term.cols - at.indent)) / term.cols - frame;
    const high = Math.max(whole, shown) * cell - frame;
    const scale = ({ width, height }: Drawing) =>
      Math.min(1, wide / width, high / height);
    const drawing = made.reduce((best, one) =>
      scale(one) > scale(best) ? one : best,
    );
    const text = asText.get(at.source) ?? scale(drawing) < smallest;
    item.toggleAttribute("data-source", text);
    const width = drawing.width * scale(drawing);
    views.set(at.source, { source: drawing.source, width });
    // With no room beside the picture, Enlarge waits for the pointer. Over the
    // text it is the way to the picture, so it shows.
    item.toggleAttribute("data-tight", !text && (wide - width) / 2 < besides);
    const picture = figure.firstElementChild as HTMLImageElement;
    if (picture.src !== drawing.url) {
      picture.src = drawing.url;
      picture.alt = diagramName(drawing.source);
      picture.style.maxWidth = drawing.width + "px";
    }
    const toggle = actions.lastElementChild as HTMLButtonElement;
    toggle.textContent = text ? "Diagram" : "Source";
    toggle.title = text ? "Show the diagram" : "Show the text of the diagram";
  };

  function look() {
    window.clearTimeout(looking);
    looking = undefined;
    const screen = term.element?.querySelector(".xterm-screen");
    if (disposed || !screen) return;
    const buffer = term.buffer.active;
    const start = Math.max(0, buffer.viewportY - beyond);
    const end = Math.min(buffer.length, buffer.viewportY + term.rows + beyond);
    const rows: string[] = [];
    for (let row = start; row < end; row++)
      rows.push(buffer.getLine(row)?.translateToString(true) ?? "");
    const found = findDiagrams(rows, sources);

    const next = unknownDiagram(rows, found);
    if (next !== unknown) {
      unknown = next;
      tries = 0;
      window.clearTimeout(asking);
      asking = undefined;
    }
    if (unknown && tries < waits.length)
      asking ??= window.setTimeout(ask, waits[tries]);

    const selection = term.getSelectionPosition();
    const used = new Set<string>();
    for (const at of found) {
      const made = drawings.get(at.source);
      if (!drawings.has(at.source)) draw(at.source);
      if (!made) continue;
      const first = start + at.first;
      const last = start + at.last;
      const top = first - buffer.viewportY;
      if (top >= term.rows || last < buffer.viewportY) continue;
      let count = 0;
      while (used.has(at.source + "\n" + count)) count++;
      const key = at.source + "\n" + count;
      used.add(key);
      let item = items.get(key);
      if (!item) items.set(key, (item = create(at.source)));
      if (item.parentElement !== layer) layer.append(item);
      place(
        item,
        { ...at, first: top, last: last - buffer.viewportY },
        made,
        screen,
      );
      // The person sees what they select, and what Find marks.
      item.hidden =
        hidden ||
        (!!selection && selection.start.y <= last && selection.end.y >= first);
    }
    for (const [key, item] of items)
      if (!used.has(key)) {
        item.remove();
        items.delete(key);
      }
    if (!used.size) layer.remove();
    else if (layer.parentElement !== screen) screen.append(layer);
  }

  // A picture moves with its rows. Without one, output that streams gets one
  // look for all that came in this time.
  const onRender = () => {
    if (items.size) look();
    else looking ??= window.setTimeout(look, pause);
  };
  const onPalette = () => {
    forget();
    look();
  };
  const listeners = [
    term.onRender(onRender),
    term.onSelectionChange(() => items.size && look()),
  ];
  window.addEventListener("canopy-palette", onPalette);
  // A click that ends a selection of all rows tells nobody.
  const onRelease = () => void (items.size && look());
  window.addEventListener("mouseup", onRelease);

  return {
    hide(next: boolean) {
      hidden = next;
      if (items.size) look();
    },
    dispose() {
      disposed = true;
      window.clearTimeout(looking);
      window.clearTimeout(asking);
      window.removeEventListener("canopy-palette", onPalette);
      window.removeEventListener("mouseup", onRelease);
      for (const listener of listeners) listener.dispose();
      layer.remove();
      forget();
    },
  };
}
