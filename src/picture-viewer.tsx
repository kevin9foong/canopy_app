import {
  createContext,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { PictureCopy } from "./copy-actions";
import { DocumentFind, FindButton } from "./document-find";
import { drawnLabels } from "./drawn-words";
import "./picture-viewer.css";

/** A picture that a person can zoom and move around. */
export type Picture = {
  /** A blob address: it can run no script and load nothing. */
  url: string;
  name: string;
  /** The width at 100%, for a picture that does not state its own. */
  width?: number;
  /** The width that it had where the person pressed it. It opens larger. */
  pressed?: number;
  /** It starts at its left side, as a flowchart that runs to the right does.
   * Any other picture starts at its top. */
  across?: boolean;
  /** The text of a diagram. Other pictures are images. */
  diagram?: { source: string; svg: string };
  /** The bytes of an image, if they are at hand. */
  data?: ArrayBuffer;
};

export type Size = { width: number; height: number };

/**
 * Shows a picture over the whole window. It is undefined where there is no
 * viewer, and pictures are then not to be enlarged.
 */
export const Enlarge = createContext<((picture: Picture) => void) | undefined>(
  undefined,
);

/** The size of a loaded picture at 100%. */
export function ownSize(
  {
    naturalWidth,
    naturalHeight,
  }: { naturalWidth: number; naturalHeight: number },
  stated?: number,
): Size {
  const width = stated || naturalWidth || 300;
  const ratio =
    naturalWidth > 0 && naturalHeight > 0 ? naturalHeight / naturalWidth : 0.5;
  return { width, height: width * ratio };
}

/**
 * The width to give a vector image that states none, or a part of the room
 * that it has. An engine shows such an image small, or not at all. Its own
 * units are pixels, but a small icon has a few of them.
 */
export function drawnWidth(svg: string): number | undefined {
  const root = /<svg\b[^>]*>/.exec(svg)?.[0] ?? "";
  if (/\swidth\s*=\s*["']\s*[\d.]+\s*[a-z]*\s*["']/i.test(root)) return;
  const own = /\sviewBox\s*=\s*["']\s*\S+?[\s,]+\S+?[\s,]+([\d.]+)/.exec(root);
  return own ? Math.max(300, Number(own[1])) : 800;
}

/** "fit" follows the window as it changes size. A number is a fixed scale. */
export type Zoom = "fit" | number;

export const zoomStep = 1.25;
const most = 8;
const mostFit = 2;
/** The room that fit leaves on each side of the picture. */
export const margin = 16;

export const fitScale = (stage: Size, picture: Size) =>
  Math.min(
    Math.max(0, stage.width - 2 * margin) / picture.width,
    Math.max(0, stage.height - 2 * margin) / picture.height,
    mostFit,
  );

export const zoomRange = (fit: number) => ({
  min: Math.min(fit, 0.25),
  max: most,
});

/** The least scale at which the words of a diagram can be read. */
const readable = 0.6;
/** The least scale at which there is no need to make them larger. */
const clear = 0.9;

/** The scale that a picture opens at, from its scale where it was pressed. When
 * the window cannot show all of it larger, it opens twice as large, up to its
 * actual size, or else one step larger. A diagram has words. When they
 * are clear with all of it in view, it opens so, and not with an end cut off
 * for a small gain. When they are too small to read, it opens at its actual
 * size. */
export const openScale = (fit: number, pressed: number, words = false): Zoom =>
  words && fit < readable
    ? Math.max(pressed * zoomStep, 1)
    : fit >= pressed * (words && fit >= clear ? 1 : zoomStep)
      ? "fit"
      : Math.max(pressed * zoomStep, Math.min(1, pressed * 2));

export function zoomScale(zoom: Zoom, fit: number): number {
  const { min, max } = zoomRange(fit);
  return zoom === "fit" ? fit : Math.min(max, Math.max(min, zoom));
}

// Along one axis: a picture that is smaller than the stage is in its middle.
const inset = (stage: number, size: number) => Math.max(0, (stage - size) / 2);

/** The place in the picture, at 100%, that is under a point of the stage. */
export const placeAt = (
  point: number,
  scroll: number,
  stage: number,
  size: number,
  scale: number,
) => (scroll + point - inset(stage, size * scale)) / scale;

/** The scroll that puts that place under that point again. */
export const scrollFor = (
  place: number,
  point: number,
  stage: number,
  size: number,
  scale: number,
) => place * scale + inset(stage, size * scale) - point;

/** A point of the stage or of a picture, from its left and top. */
type Point = { x: number; y: number };

/** The middle of the box that a chart starts with: the one nearest to its top,
 * or to its left side. A tree with branches of unequal size has it anywhere
 * along that side. Other drawings have no boxes. */
function firstBox(svg: string, across: boolean): Point | undefined {
  const drawing = new DOMParser().parseFromString(svg, "image/svg+xml");
  let first: Point | undefined;
  for (const box of drawing.querySelectorAll(".nodes > .node")) {
    const place = /^translate\(([-\d.]+)[,\s]+([-\d.]+)\)/.exec(
      box.getAttribute("transform") ?? "",
    );
    if (!place) continue;
    const [x, y] = [Number(place[1]), Number(place[2])];
    if (!first || (across ? x < first.x : y < first.y)) first = { x, y };
  }
  return first;
}

export type PictureView = {
  picture: Picture | undefined;
  /** The size at 100%, once the picture and its dialog can be measured. */
  size: Size | undefined;
  stage: RefObject<HTMLDivElement | null>;
  /** The part of the dialog that the picture has. */
  room: Size;
  setRoom: (room: Size) => void;
  setSize: (size: Size) => void;
  scale: number;
  fit: number;
  /** The place of the picture that must not move as its size changes. */
  held: RefObject<{ place: Point; point: Point } | undefined>;
  zoomTo: (next: Zoom, at?: Point) => void;
  /** Between fit and 100%. From any other zoom, back to fit. */
  toggle: (at?: Point) => void;
  onKeyDown: (event: KeyboardEvent) => void;
};

/** The zoom of one picture. ZoomControl and PictureStage show it. */
export function usePictureView(picture: Picture | undefined): PictureView {
  const url = picture?.url;
  const stage = useRef<HTMLDivElement>(null);
  const held = useRef<{ place: Point; point: Point }>(undefined);
  const [room, setRoom] = useState<Size>({ width: 0, height: 0 });
  // Both belong to one picture. Another picture starts at fit, or larger.
  const [loaded, setLoaded] = useState<{ url?: string; size: Size }>();
  const [chosen, setChosen] = useState<{ url?: string; zoom: Zoom }>();
  // A picture can load before its dialog has a size. It has no fit until then.
  const size = loaded?.url === url && room.width > 0 ? loaded?.size : undefined;
  const fit = size ? fitScale(room, size) : 1;
  const pressed = size && picture?.pressed ? picture.pressed / size.width : 0;
  const zoom =
    chosen && chosen.url === url
      ? chosen.zoom
      : openScale(fit, pressed, !!picture?.diagram);
  const scale = zoomScale(zoom, fit);

  /** Changes the zoom about a point of the stage, or about its middle. */
  const zoomTo = (next: Zoom, at?: Point) => {
    const view = stage.current;
    if (!view || !size) return;
    if (zoomScale(next, fit) !== scale) {
      const { clientWidth, clientHeight, scrollLeft, scrollTop } = view;
      const point = at ?? { x: clientWidth / 2, y: clientHeight / 2 };
      held.current = {
        point,
        place: {
          x: placeAt(point.x, scrollLeft, clientWidth, size.width, scale),
          y: placeAt(point.y, scrollTop, clientHeight, size.height, scale),
        },
      };
    }
    // At once: the next wheel event must start from this size.
    flushSync(() =>
      setChosen({ url, zoom: next === "fit" ? next : zoomScale(next, fit) }),
    );
    // A button that is now disabled would take the keyboard with it.
    if (document.activeElement?.matches(":disabled")) view.focus();
  };

  return {
    picture,
    size,
    stage,
    room,
    setRoom,
    setSize: (size) => setLoaded({ url, size }),
    scale,
    fit,
    held,
    zoomTo,
    toggle: (at) => zoomTo(zoom === "fit" ? 1 : "fit", at),
    onKeyDown: (event) => {
      if (event.altKey) return;
      const command = event.ctrlKey || event.metaKey;
      // A digit in the field of Find is a part of the word.
      if (!command && event.target instanceof HTMLInputElement) return;
      const act = {
        "+": () => zoomTo(scale * zoomStep),
        "=": () => zoomTo(scale * zoomStep),
        "-": () => zoomTo(scale / zoomStep),
        "0": () => zoomTo("fit"),
        "1": command ? undefined : () => zoomTo(1),
      }[event.key];
      if (!act) return;
      event.preventDefault();
      act();
    },
  };
}

/** One control: a step out, the zoom, and a step in. */
export function ZoomControl({ view }: { view: PictureView }) {
  const { scale, fit, size, zoomTo, toggle } = view;
  const { min, max } = zoomRange(fit);
  const next = scale === fit ? "Actual size" : "Fit to window";
  return (
    <div
      className="zoom-control"
      role="group"
      aria-label="Zoom"
      // Find stays open, so that a person can enlarge what it found.
      onMouseDown={(event) => event.preventDefault()}
    >
      <button
        type="button"
        aria-label="Zoom out"
        title="Zoom out (−)"
        disabled={!size || scale <= min}
        onClick={() => zoomTo(scale / zoomStep)}
      >
        <svg aria-hidden="true" viewBox="0 0 16 16">
          <path d="M3.5 8h9" />
        </svg>
      </button>
      <button
        type="button"
        className="zoom-scale"
        aria-description={next}
        title={`${next} (${scale === fit ? 1 : 0})`}
        disabled={!size}
        onClick={() => toggle()}
      >
        <span aria-live="polite">{size && Math.round(scale * 100) + "%"}</span>
      </button>
      <button
        type="button"
        aria-label="Zoom in"
        title="Zoom in (+)"
        disabled={!size || scale >= max}
        onClick={() => zoomTo(scale * zoomStep)}
      >
        <svg aria-hidden="true" viewBox="0 0 16 16">
          <path d="M3.5 8h9M8 3.5v9" />
        </svg>
      </button>
    </div>
  );
}

/** The picture itself, in all the room that the dialog has. */
export function PictureStage({
  view,
  label,
  onError,
}: {
  view: PictureView;
  label: string;
  onError?: () => void;
}) {
  const { picture, size, stage, room, setRoom, setSize, scale, held } = view;
  const [dragging, setDragging] = useState(false);
  // Whole pixels, so that a picture that fits has no scroll bar.
  const shown = size && {
    width: Math.floor(size.width * scale + 0.01),
    height: Math.floor(size.height * scale + 0.01),
  };
  const overflows =
    !!shown && (shown.width > room.width || shown.height > room.height);
  // The words of an image cannot be marked, so Find marks a box over each.
  const svg = picture?.diagram?.svg;
  const width = size?.width;
  const labels = useMemo(
    () => (svg && width ? drawnLabels(svg, width) : []),
    [svg, width],
  );

  useLayoutEffect(() => {
    const element = stage.current!;
    // The outer box, which scroll bars do not make smaller.
    const measure = () => {
      const { width, height } = element.getBoundingClientRect();
      setRoom({ width, height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!size) return;
    const element = stage.current!;
    const { clientWidth, clientHeight } = element;
    // A picture opens where it starts: at its first box, or else in the middle
    // of that side.
    const across = !!picture?.across;
    const first =
      !held.current && picture?.diagram
        ? firstBox(picture.diagram.svg, across)
        : undefined;
    const { place, point } = held.current ?? {
      place: across
        ? { x: 0, y: first?.y ?? size.height / 2 }
        : { x: first?.x ?? size.width / 2, y: 0 },
      point: across
        ? { x: 0, y: clientHeight / 2 }
        : { x: clientWidth / 2, y: 0 },
    };
    held.current = undefined;
    element.scrollLeft = scrollFor(
      place.x,
      point.x,
      clientWidth,
      size.width,
      scale,
    );
    element.scrollTop = scrollFor(
      place.y,
      point.y,
      clientHeight,
      size.height,
      scale,
    );
  }, [scale, size]);

  const pointOf = (event: { clientX: number; clientY: number }): Point => {
    const box = stage.current!.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };

  // The listeners below are added one time and read the latest of these.
  const latest = useRef(view);
  latest.current = view;
  useEffect(() => {
    const element = stage.current!;
    // A pinch is a wheel with Ctrl in Chrome and WebView2. React's own
    // wheel listener is passive and cannot stop the page from zooming.
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const { scale, zoomTo } = latest.current;
      // A notch of a mouse wheel is far larger than a step of a pinch.
      const lines = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
      const delta = Math.max(-25, Math.min(25, event.deltaY * lines));
      zoomTo(scale * Math.exp(-delta / 100), pointOf(event));
    };
    // WebKit on macOS reports a pinch as gestures, with the scale since the
    // pinch began.
    let began = 1;
    const gesture = (event: Event) => {
      event.preventDefault();
      const pinch = event as Event & {
        scale: number;
        clientX: number;
        clientY: number;
      };
      const { scale, zoomTo } = latest.current;
      if (event.type === "gesturestart") began = scale;
      else if (event.type === "gesturechange")
        zoomTo(began * pinch.scale, pointOf(pinch));
    };
    const gestures = ["gesturestart", "gesturechange", "gestureend"];
    element.addEventListener("wheel", wheel, { passive: false });
    for (const type of gestures) element.addEventListener(type, gesture);
    return () => {
      element.removeEventListener("wheel", wheel);
      for (const type of gestures) element.removeEventListener(type, gesture);
    };
  }, []);

  // Where a drag began, and the scroll then.
  const drag = useRef<{ x: number; y: number; left: number; top: number }>(
    undefined,
  );
  // A double click that opened the viewer has its second click here.
  const clicked = useRef(false);

  return (
    <div
      ref={stage}
      className="picture-stage"
      role="region"
      aria-label={label}
      aria-busy={!size}
      tabIndex={0}
      data-overflows={overflows || undefined}
      data-dragging={dragging || undefined}
      onClick={(event) => {
        if (event.detail === 1) clicked.current = true;
      }}
      onDoubleClick={(event) => {
        if (clicked.current) view.toggle(pointOf(event));
      }}
      onPointerDown={(event) => {
        // A finger scrolls by itself.
        if (event.button !== 0 || event.pointerType === "touch") return;
        const element = event.currentTarget;
        const { x, y } = pointOf(event);
        // A press on a scroll bar is for the scroll bar.
        if (x >= element.clientWidth || y >= element.clientHeight) return;
        if (!overflows) return;
        event.preventDefault();
        element.focus();
        element.setPointerCapture(event.pointerId);
        drag.current = {
          x: event.clientX,
          y: event.clientY,
          left: element.scrollLeft,
          top: element.scrollTop,
        };
        setDragging(true);
      }}
      onPointerMove={(event) => {
        const from = drag.current;
        if (!from) return;
        event.currentTarget.scrollLeft = from.left + from.x - event.clientX;
        event.currentTarget.scrollTop = from.top + from.y - event.clientY;
      }}
      onLostPointerCapture={() => {
        drag.current = undefined;
        setDragging(false);
      }}
    >
      {picture && (
        <div className="picture-sheet">
          <img
            key={picture.url}
            src={picture.url}
            alt={picture.name}
            className={picture.diagram ? undefined : "picture-checked"}
            style={shown ?? { visibility: "hidden" }}
            draggable={false}
            onLoad={(event) =>
              setSize(ownSize(event.currentTarget, picture.width))
            }
            onError={onError}
          />
          {labels.map(({ words, ...box }, at) => (
            <span
              key={at}
              data-words={words}
              style={Object.fromEntries(
                Object.entries(box).map(([side, part]) => [
                  side,
                  100 * part + "%",
                ]),
              )}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function PictureViewer({
  picture,
  onClose,
}: {
  picture: Picture;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const find = useRef<() => void>(undefined);
  const view = usePictureView(picture);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    view.stage.current!.focus();
    return () => element.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="preview picture-viewer"
      data-picture=""
      aria-labelledby="picture-viewer-title"
      // Command+W sends the same event. See the keys in workspace.tsx.
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      onKeyDown={(event) => {
        // The task board has keys of its own.
        event.stopPropagation();
        view.onKeyDown(event);
      }}
    >
      <header className="dialog-header">
        <h2 id="picture-viewer-title" className="dialog-title">
          {picture.name}
        </h2>
        <div>
          {picture.diagram && <FindButton find={find} where="diagram" />}
          <ZoomControl view={view} />
          <PictureCopy picture={picture} size={view.size} />
          <button
            type="button"
            className="dialog-close"
            onClick={onClose}
            aria-keyshortcuts="Escape"
          >
            Close <kbd>Esc</kbd>
          </button>
        </div>
      </header>
      {picture.diagram && (
        <DocumentFind body={view.stage} where="diagram" open={find} />
      )}
      <PictureStage view={view} label="Picture" />
    </dialog>
  );
}

/**
 * Lets a person enlarge the pictures inside. A picture belongs to what was
 * shown when it opened, so another `of` closes it.
 */
export function Pictures({
  of,
  children,
}: {
  of: unknown;
  children: ReactNode;
}) {
  const [open, setOpen] = useState<{ of: unknown; picture: Picture }>();
  const enlarge = useCallback(
    (picture: Picture) => setOpen({ of, picture }),
    [of],
  );
  return (
    <Enlarge value={enlarge}>
      {children}
      {/* At the end of the page, so that Command+W finds it on top. */}
      {open?.of === of &&
        open &&
        createPortal(
          <PictureViewer
            picture={open.picture}
            onClose={() => setOpen(undefined)}
          />,
          document.body,
        )}
    </Enlarge>
  );
}
