import {
  createContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import "./picture-viewer.css";

/** A picture that fills the window. */
export type Enlarged = {
  url: string;
  name: string;
  /** The picture's own size in CSS pixels, which shows as 100%. */
  width: number;
  height: number;
  /** A diagram has no pattern behind it. */
  diagram: boolean;
};

/**
 * Shows a picture of Preview over the whole window. It is undefined where
 * there is no viewer, and pictures are then not to be enlarged.
 */
export const Enlarge = createContext<
  ((image: HTMLImageElement, name: string) => void) | undefined
>(undefined);

export function enlargedFrom(
  image: Pick<
    HTMLImageElement,
    | "src"
    | "getAttribute"
    | "closest"
    | "naturalWidth"
    | "naturalHeight"
    | "width"
    | "height"
  >,
  name: string,
): Enlarged {
  const { naturalWidth, naturalHeight } = image;
  // A vector image can have no size of its own. A diagram states its width.
  const width =
    Number(image.getAttribute("width")) || naturalWidth || image.width;
  const ratio =
    naturalWidth > 0 && naturalHeight > 0
      ? naturalHeight / naturalWidth
      : image.height / image.width;
  return {
    url: image.src,
    name,
    width,
    height: width * ratio,
    diagram: !!image.closest(".md-diagram"),
  };
}

/** "fit" follows the window as it changes size. A number is a fixed scale. */
export type Zoom = "fit" | number;

type Size = { width: number; height: number };

export const zoomStep = 1.25;
const most = 8;
const mostFit = 4;

export const fitScale = (stage: Size, picture: Size) =>
  Math.min(
    stage.width / picture.width,
    stage.height / picture.height,
    mostFit,
  ) || 1;

export const zoomRange = (fit: number) => ({
  min: Math.min(fit, 0.25),
  max: most,
});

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

/** A point of the stage, from its left and top. */
type Point = { x: number; y: number };

export function PictureViewer({
  picture,
  onClose,
}: {
  picture: Enlarged;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState<Zoom>("fit");
  const [room, setRoom] = useState<Size>({ width: 0, height: 0 });
  const [dragging, setDragging] = useState(false);
  const fit = fitScale(room, picture);
  const scale = zoomScale(zoom, fit);
  const { min, max } = zoomRange(fit);
  // Whole pixels, so that a picture that fits has no scroll bar.
  const shown = {
    width: Math.floor(picture.width * scale + 0.01),
    height: Math.floor(picture.height * scale + 0.01),
  };
  const overflows = shown.width > room.width || shown.height > room.height;

  useLayoutEffect(() => {
    const element = dialog.current!;
    const view = stage.current!;
    element.showModal();
    view.focus();
    // The outer box, which scroll bars do not make smaller.
    const measure = () => {
      const { width, height } = view.getBoundingClientRect();
      setRoom({ width, height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(view);
    return () => {
      observer.disconnect();
      element.close();
    };
  }, []);

  // The place of the picture that must not move as its size changes.
  const held = useRef<{ place: Point; point: Point }>(undefined);
  useLayoutEffect(() => {
    if (!held.current) return;
    const { place, point } = held.current;
    held.current = undefined;
    const view = stage.current!;
    view.scrollLeft = scrollFor(
      place.x,
      point.x,
      view.clientWidth,
      picture.width,
      scale,
    );
    view.scrollTop = scrollFor(
      place.y,
      point.y,
      view.clientHeight,
      picture.height,
      scale,
    );
  }, [scale, picture]);

  /** Changes the zoom about a point of the stage, or about its middle. */
  const zoomTo = (next: Zoom, at?: Point) => {
    const view = stage.current!;
    if (zoomScale(next, fit) !== scale) {
      const point = at ?? {
        x: view.clientWidth / 2,
        y: view.clientHeight / 2,
      };
      held.current = {
        point,
        place: {
          x: placeAt(
            point.x,
            view.scrollLeft,
            view.clientWidth,
            picture.width,
            scale,
          ),
          y: placeAt(
            point.y,
            view.scrollTop,
            view.clientHeight,
            picture.height,
            scale,
          ),
        },
      };
    }
    // At once: the next wheel event must start from this size.
    flushSync(() => setZoom(next === "fit" ? next : zoomScale(next, fit)));
    // A button that is now disabled would take the keyboard with it.
    if (document.activeElement?.matches(":disabled")) view.focus();
  };
  const zoomIn = (at?: Point) => zoomTo(scale * zoomStep, at);
  const zoomOut = (at?: Point) => zoomTo(scale / zoomStep, at);

  const pointOf = (event: { clientX: number; clientY: number }): Point => {
    const box = stage.current!.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };

  // The listeners below are added one time and read the latest of these.
  const latest = useRef({ scale, zoomTo, pointOf });
  latest.current = { scale, zoomTo, pointOf };
  useEffect(() => {
    const view = stage.current!;
    // A pinch is a wheel with Ctrl in Chrome and WebView2. React's own
    // wheel listener is passive and cannot stop the page from zooming.
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const { scale, zoomTo, pointOf } = latest.current;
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
      const { scale, zoomTo, pointOf } = latest.current;
      if (event.type === "gesturestart") began = scale;
      else if (event.type === "gesturechange")
        zoomTo(began * pinch.scale, pointOf(pinch));
    };
    const gestures = ["gesturestart", "gesturechange", "gestureend"];
    view.addEventListener("wheel", wheel, { passive: false });
    for (const type of gestures) view.addEventListener(type, gesture);
    return () => {
      view.removeEventListener("wheel", wheel);
      for (const type of gestures) view.removeEventListener(type, gesture);
    };
  }, []);

  // Where a drag began, and the scroll then.
  const drag = useRef<{ x: number; y: number; left: number; top: number }>(
    undefined,
  );
  // A double click that opened the viewer has its second click here.
  const clicked = useRef(false);
  const drop = () => {
    drag.current = undefined;
    setDragging(false);
  };

  return (
    <dialog
      ref={dialog}
      className="picture-viewer"
      aria-labelledby="picture-viewer-title"
      // Command+W sends the same event. See the keys in workspace.tsx.
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => {
        if (event.altKey) return;
        const command = event.ctrlKey || event.metaKey;
        const act = {
          "+": () => zoomIn(),
          "=": () => zoomIn(),
          "-": () => zoomOut(),
          "0": () => zoomTo("fit"),
          "1": command ? undefined : () => zoomTo(1),
        }[event.key];
        if (!act) return;
        event.preventDefault();
        act();
      }}
    >
      <header className="dialog-header">
        <h2 id="picture-viewer-title" className="dialog-title">
          {picture.name}
        </h2>
        <div>
          <button
            type="button"
            aria-label="Zoom out"
            aria-keyshortcuts="-"
            disabled={scale <= min}
            onClick={() => zoomOut()}
          >
            −
          </button>
          <button
            type="button"
            className="picture-scale"
            aria-label="Actual size"
            aria-keyshortcuts="1"
            onClick={() => zoomTo(1)}
          >
            <span aria-live="polite">{Math.round(scale * 100)}%</span>
          </button>
          <button
            type="button"
            aria-label="Zoom in"
            aria-keyshortcuts="+"
            disabled={scale >= max}
            onClick={() => zoomIn()}
          >
            +
          </button>
          <button
            type="button"
            aria-keyshortcuts="0"
            onClick={() => zoomTo("fit")}
          >
            Fit
          </button>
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
      <div
        ref={stage}
        className="picture-stage"
        role="region"
        aria-label="Picture"
        tabIndex={0}
        data-overflows={overflows || undefined}
        data-dragging={dragging || undefined}
        onClick={(event) => {
          if (event.detail === 1) clicked.current = true;
        }}
        onDoubleClick={(event) => {
          if (clicked.current)
            zoomTo(zoom === "fit" ? 1 : "fit", pointOf(event));
        }}
        onPointerDown={(event) => {
          // A finger scrolls by itself.
          if (event.button !== 0 || event.pointerType === "touch") return;
          const view = event.currentTarget;
          const { x, y } = pointOf(event);
          // A press on a scroll bar is for the scroll bar.
          if (x >= view.clientWidth || y >= view.clientHeight) return;
          if (!overflows) return;
          event.preventDefault();
          view.focus();
          view.setPointerCapture(event.pointerId);
          drag.current = {
            x: event.clientX,
            y: event.clientY,
            left: view.scrollLeft,
            top: view.scrollTop,
          };
          setDragging(true);
        }}
        onPointerMove={(event) => {
          const from = drag.current;
          if (!from) return;
          event.currentTarget.scrollLeft = from.left + from.x - event.clientX;
          event.currentTarget.scrollTop = from.top + from.y - event.clientY;
        }}
        onLostPointerCapture={drop}
      >
        <img
          src={picture.url}
          alt={picture.name}
          className={picture.diagram ? undefined : "picture-checked"}
          style={shown}
          draggable={false}
        />
      </div>
    </dialog>
  );
}
