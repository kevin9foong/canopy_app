import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { currentPlatform, matchCommand, shortcutLabel } from "./commands";
import { Contents } from "./contents";
import { appCopies, PictureCopy } from "./copy-actions";
import { CopyButton, CopyMenu } from "./copy-button";
import { fenced } from "./copy-for";
import {
  DiagramBlock,
  diagramPicture,
  sourceAndError,
  useDiagram,
} from "./diagram";
import { DocumentFind, FindButton } from "./document-find";
import { fileFailed } from "./failures";
import {
  badImage,
  codePath,
  fileBeside,
  fileName,
  findPaths,
  imageType,
  openElsewhere,
  otherFiles,
  pathBeside,
  shownFiles,
  type FileKind,
} from "./file-links";
import { defaults } from "./keymap";
import {
  Files,
  Images,
  Markdown,
  type FileOpener,
  type ImageLoader,
} from "./markdown";
import {
  diagramName,
  fenceDiagrams,
  headingNames,
  isDiagram,
  keepLines,
  lastWords,
  outputLimit,
  tidy,
  type ScreenText,
} from "./preview-text";
import { imageLoader } from "./image-loader";
import {
  drawnWidth,
  Pictures,
  PictureStage,
  usePictureView,
  ZoomControl,
  type Picture,
} from "./picture-viewer";
import "./preview.css";

export type PreviewSource = {
  /** The pane that the text or the file came from. */
  pane: number;
  /** What the person read when they followed a link to this file. */
  from?: PreviewSource;
  /** The heading that the link names. */
  heading?: string;
} & (
  | ScreenText
  | {
      /** A file opened from a path in the terminal. */
      file: { path: string; kind: FileKind; data: ArrayBuffer };
    }
);

/** The text of a file. Windows PowerShell 5.1 writes UTF-16 with a mark. */
export function fileText(data: ArrayBuffer): string {
  const [first, second] = new Uint8Array(data);
  const encoding =
    first === 0xff && second === 0xfe
      ? "utf-16le"
      : first === 0xfe && second === 0xff
        ? "utf-16be"
        : "utf-8";
  return new TextDecoder(encoding).decode(data);
}

// The keys that go back in a browser. In the window they go to another pane,
// which is out of reach while Preview is open.
const backKey = () =>
  currentPlatform() === "mac" ? "pane.previous" : "pane.focus-left";

/** Where a person left the document that they closed last. */
let left: { text: string; top: number } | undefined;

/** The heading of a document that a link names. */
function headingIn(body: HTMLElement, name: string): HTMLElement | undefined {
  const all = [...body.querySelectorAll<HTMLElement>("[data-depth]")];
  return all[
    headingNames(all.map((heading) => heading.textContent)).indexOf(
      name.toLowerCase(),
    )
  ];
}

/** The heading that a link names, after the "#". "#L12" is a line. */
function headingOf(href: string): string | undefined {
  const name = /#(?!L\d+(?:-L?\d+)?$)(.+)$/.exec(href)?.[1];
  try {
    return name && decodeURIComponent(name);
  } catch {
    return name;
  }
}

/** The path under the pointer, of a file that Preview does not open. */
function otherFileAt(x: number, y: number): string | undefined {
  const at = document.caretRangeFromPoint(x, y);
  const text = at?.startContainer;
  if (!(text instanceof Text)) return;
  if (text.parentElement!.closest("a, button, pre")) return;
  // Only the text around the pointer: a paragraph can be long.
  const from = Math.max(0, at!.startOffset - 500);
  const near = text.data.slice(from, at!.startOffset + 500);
  // The caret goes to the nearest text, which can be beside the pointer.
  const range = document.createRange();
  return findPaths(near, otherFiles).find(({ path, start }) => {
    range.setStart(text, from + start);
    range.setEnd(text, from + start + path.length);
    return [...range.getClientRects()].some(
      (box) =>
        box.left <= x && x <= box.right && box.top <= y && y <= box.bottom,
    );
  })?.path;
}

// Terminal text shown as a document: headings, lists, tables and code blocks
// with a Copy button each. An image or a diagram on its own needs no document
// around it: it has the whole window, to be zoomed and moved around.
export function Preview({
  source,
  readFile,
  openFile,
  opening,
  onLink,
  onBack,
  onReply,
  onClose,
}: {
  source: PreviewSource;
  /** Reads a file by a path as the pane of the source understands it. */
  readFile?: (path: string) => Promise<ArrayBuffer>;
  /** Shows another file over this one, at a heading if it has that one. */
  openFile?: (path: string, heading?: string) => Promise<void>;
  /** The name of the file that a link asked for, when it takes long to read. */
  opening?: string;
  onLink?: (url: string) => void;
  /** Returns to the document that has the link to this one. */
  onBack?: () => void;
  /** Shows the last reply in place of the screen. */
  onReply: (text: string) => void;
  onClose: () => void;
}) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const file = "file" in source ? source.file : undefined;
  const text = useMemo(
    () =>
      "file" in source
        ? source.file.kind === "image"
          ? ""
          : fileText(source.file.data)
        : source.origin === "Last reply" || source.origin === "Diagram"
          ? source.text
          : tidy(source.text),
    [source],
  );
  // The lines of a program stay lines in the document. A copy has the text as
  // it is.
  const cols = "cols" in source ? source.cols : undefined;
  // A text that is only a diagram needs no Markdown around it.
  const diagram = file
    ? file.kind === "diagram"
    : (source as ScreenText).origin === "Diagram" || isDiagram(text);
  const find = useRef<() => void>(undefined);
  const findable = !!text.trim();
  // The copies are for apps that do not know a bare diagram.
  const markdown = diagram ? fenced(text, "mermaid") : text;
  // The terminal can turn a diagram to the side. It opens as it was there,
  // and a copy has what the agent wrote.
  const pressed = "drawn" in source ? source.drawn : undefined;
  const drawn = useDiagram(
    diagram && text.trim() ? (pressed?.source ?? text) : undefined,
    !file,
  );
  const failed = drawn.state === "failed" ? drawn : undefined;
  // The image as a blob address: it can run no script and load nothing.
  const image = useMemo(
    () =>
      file?.kind === "image"
        ? URL.createObjectURL(
            new Blob([file.data], { type: imageType(file.path) }),
          )
        : undefined,
    [file],
  );
  useEffect(() => () => void (image && URL.revokeObjectURL(image)), [image]);
  // The address of an image that is damaged, or is no image.
  const [broken, setBroken] = useState<string>();
  const damaged = !!image && image === broken;
  const picture = useMemo<Picture | undefined>(
    () =>
      image
        ? {
            url: image,
            name: fileName(file!.path),
            width:
              imageType(file!.path) === "image/svg+xml"
                ? drawnWidth(fileText(file!.data))
                : undefined,
            data: file!.data,
          }
        : drawn.state === "drawn"
          ? {
              ...diagramPicture(drawn),
              ...(pressed && {
                pressed: pressed.width,
                diagram: { source: text, svg: drawn.svg },
              }),
            }
          : undefined,
    [image, file, drawn, pressed, text],
  );
  const view = usePictureView(picture);
  // A diagram with text after it, or one that cannot be drawn, is a document.
  const alone = image
    ? !damaged
    : diagram &&
      !!text.trim() &&
      (drawn.state === "loading" ||
        (drawn.state === "drawn" && !drawn.rest.trim()));
  // The images that the document names, each read one time.
  const reader = useRef(readFile);
  reader.current = readFile;
  const images = useMemo<ImageLoader>(() => {
    const load = imageLoader(file?.path, (path) => reader.current!(path));
    return (href) => (reader.current ? load(href) : undefined);
  }, [file]);
  // Why the file that a person asked for does not open.
  const [lost, setLost] = useState<ReactNode>("");
  // Where the person was before each jump to a heading of this document.
  const [places, setPlaces] = useState<{ top: number; link: Element | null }[]>(
    [],
  );
  // How far down the document is.
  const down = useRef(0);
  // Another text in the same dialog starts at its top. What had the
  // keyboard can be gone: the document takes it.
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = 0;
    down.current = 0;
    if (!dialog.current?.contains(document.activeElement))
      (view.stage.current ?? body.current)?.focus({ preventScroll: true });
    setLost("");
    setPlaces([]);
    return () => {
      if (!source.from && (down.current || left?.text === text))
        left = { text, top: down.current };
    };
  }, [source, alone]);
  const goTo = (heading: HTMLElement) => {
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    heading.scrollIntoView();
  };
  /** Goes to a heading of this document. Back returns to this place, and gives
   * the keyboard to what had it. */
  const jump = (heading: HTMLElement, from: Element | null) => {
    const place = { top: body.current!.scrollTop, link: from };
    setPlaces((places) => [...places, place]);
    goTo(heading);
  };
  const back = places.length
    ? () => {
        const { top, link } = places.at(-1)!;
        setPlaces(places.slice(0, -1));
        (link as HTMLElement | null)?.focus({ preventScroll: true });
        body.current!.scrollTop = top;
      }
    : onBack;
  const backLabel = shortcutLabel(backKey(), currentPlatform(), defaults);
  // A link to a heading goes there. A link to another document or image
  // opens it.
  const opener = useRef(openFile);
  opener.current = openFile;
  const files = useMemo<FileOpener>(
    () => (href, code) => {
      const name = code ? undefined : headingOf(href);
      if (name && href.startsWith("#"))
        return () => {
          const heading = headingIn(body.current!, name);
          setLost(heading ? "" : `This document has no heading "${name}".`);
          if (!heading) return;
          jump(heading, document.activeElement);
        };
      // The path in code starts at the folder of the pane, as in the
      // terminal, or else at the folder of the document.
      const text = code ? codePath(href) : href;
      const path = text && fileBeside(code ? undefined : file?.path, text);
      const other = code && text && fileBeside(file?.path, text);
      const show = opener.current;
      return path && show
        ? () => {
            setLost("");
            void show(path, name)
              .catch((reason) =>
                other && other !== path ? show(other) : Promise.reject(reason),
              )
              .catch((reason) => setLost(fileFailed(path, reason)));
          }
        : undefined;
    },
    [file],
  );
  // The message goes away by itself, after as long as a message of the footer,
  // and not while its button has the keyboard.
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!lost || held) return;
    const timer = setTimeout(() => setLost(""), 8000);
    return () => clearTimeout(timer);
  }, [lost, held]);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    (view.stage.current ?? body.current)?.focus({ preventScroll: true });
    return () => element.close();
  }, []);
  // The document opens at the heading that the link names, or where the person
  // left it. The drawings and images above that place come late and move it, so
  // it is put back until the person does something.
  useLayoutEffect(() => {
    const { heading: name } = source;
    const heading =
      name && body.current ? headingIn(body.current, name) : undefined;
    const top = !source.from && left?.text === text ? left.top : 0;
    if (!body.current || (!heading && !top)) return;
    if (heading) goTo(heading);
    const put = () =>
      heading ? heading.scrollIntoView() : body.current?.scrollTo({ top });
    put();
    const sizes = new ResizeObserver(put);
    for (const part of body.current!.children) sizes.observe(part);
    const stop = () => sizes.disconnect();
    const acts = ["wheel", "pointerdown", "keydown"];
    for (const act of acts)
      dialog.current!.addEventListener(act, stop, { capture: true });
    return stop;
  }, [source]);

  return (
    <Pictures of={source}>
      <dialog
        ref={dialog}
        className="preview"
        data-picture={alone ? "" : undefined}
        aria-labelledby={title}
        onCancel={(event) => {
          event.preventDefault();
          // One step back, as from an enlarged picture.
          (onBack ?? onClose)();
        }}
        onKeyDown={(event) => {
          if (
            back &&
            matchCommand(event.nativeEvent, currentPlatform(), defaults) ===
              backKey()
          ) {
            event.preventDefault();
            if (!event.repeat) back();
          } else if (alone) view.onKeyDown(event);
        }}
        // A click beside the document leaves the keys with it, so that they
        // still scroll it.
        onClick={() => {
          const active = document.activeElement;
          if (active === dialog.current || active === document.body)
            (view.stage.current ?? body.current)?.focus({
              preventScroll: true,
            });
        }}
      >
        <header className="dialog-header">
          {back && (
            <button
              type="button"
              className="dialog-close"
              title={`Back (${backLabel})`}
              onClick={back}
            >
              Back <kbd>{back === onBack ? "Esc" : backLabel}</kbd>
            </button>
          )}
          {/* A file and a diagram are known by their names, which take all the
              room there is. */}
          <h2
            id={title}
            className="dialog-title"
            data-file={file || diagram ? "" : undefined}
          >
            <span>Preview </span>
            <small title={file?.path}>
              {file
                ? fileName(file.path)
                : diagram
                  ? diagramName(text)
                  : (source as { origin: string }).origin}
            </small>
          </h2>
          <div>
            <Contents
              body={body}
              of={source}
              goTo={(heading) => jump(heading, body.current)}
            />
            {findable && (
              <FindButton find={find} where={alone ? "diagram" : "document"} />
            )}
            {alone && <ZoomControl view={view} />}
            {alone && picture ? (
              <PictureCopy picture={picture} size={view.size} />
            ) : (
              !image && (
                <CopyMenu
                  label={
                    failed
                      ? "Copy source and error"
                      : diagram
                        ? "Copy source"
                        : "Copy Markdown"
                  }
                  text={failed ? sourceAndError(text, failed.message) : text}
                  ways={appCopies(markdown)}
                />
              )
            )}
            <button
              type="button"
              className="dialog-close"
              onClick={onClose}
              aria-keyshortcuts={onBack ? undefined : "Escape"}
            >
              {onBack ? (
                "Close"
              ) : (
                <>
                  Close <kbd>Esc</kbd>
                </>
              )}
            </button>
          </div>
        </header>
        {findable && (
          <DocumentFind
            // A diagram that cannot be drawn becomes a document.
            key={String(alone)}
            body={alone ? view.stage : body}
            where={alone ? "diagram" : "document"}
            open={find}
          />
        )}
        {alone ? (
          <PictureStage
            view={view}
            label="Preview content"
            onError={() => setBroken(image)}
          />
        ) : (
          <div
            ref={body}
            className="preview-body"
            role="region"
            aria-label="Preview content"
            onScroll={({ currentTarget }) =>
              (down.current = currentTarget.scrollTop)
            }
            tabIndex={0}
            // The document has the keyboard when it opens, which needs no ring.
            // A person who comes back to it with Tab sees one.
            onKeyUp={({ key, target, currentTarget }) => {
              if (key === "Tab" && target === currentTarget)
                currentTarget.dataset.reached = "";
            }}
            onBlur={({ currentTarget }) => delete currentTarget.dataset.reached}
            // A path of a file that Preview does not open is text, and a press
            // on it says so, as in the terminal.
            onClick={({ target, clientX, clientY }) => {
              if (getSelection()?.toString()) return;
              const link = (target as Element).closest<HTMLElement>(
                "[data-other]",
              );
              const path = link
                ? pathBeside(file?.path, link.dataset.other!)
                : otherFileAt(clientX, clientY);
              if (path)
                setLost(
                  <>
                    <span>{openElsewhere(path, !!link)}</span>
                    <CopyButton label="Copy path" text={path} />
                  </>,
                );
            }}
          >
            {"cut" in source && source.cut && (
              <p className="preview-empty">
                The start of this output is cut. Preview shows at most its last{" "}
                {outputLimit.toLocaleString("en")} lines.
              </p>
            )}
            {"last" in source && source.last && (
              <p className="preview-why">
                {lastWords[source.last.why]}
                {source.last.text && (
                  <button
                    type="button"
                    className="copy-button"
                    onClick={() => onReply(source.last!.text!)}
                  >
                    Show last reply
                  </button>
                )}
              </p>
            )}
            {damaged ? (
              <p role="alert">
                Could not show {fileName(file!.path)}. {badImage}
              </p>
            ) : text.trim() && diagram ? (
              <DiagramBlock source={text} drawn={drawn} />
            ) : text.trim() ? (
              <Files value={files}>
                <Images value={images}>
                  <Markdown
                    source={
                      cols
                        ? keepLines(fenceDiagrams(text), cols)
                        : fenceDiagrams(text)
                    }
                    printed={
                      !file && (source as ScreenText).origin !== "Last reply"
                    }
                    onLink={onLink}
                  />
                </Images>
              </Files>
            ) : (
              <p className="preview-empty">
                {file
                  ? "This file is empty."
                  : `Nothing to preview. Select text in the terminal, or ${currentPlatform() === "mac" ? "⌘-click" : "Ctrl+click"} the path of a file. Preview opens ${shownFiles}.`}
              </p>
            )}
            {lost && (
              <p
                role="alert"
                className="preview-lost"
                // A press on its button leaves the keyboard with the document.
                onMouseDown={(event) => event.preventDefault()}
                onFocus={() => setHeld(true)}
                onBlur={() => setHeld(false)}
              >
                {lost}
              </p>
            )}
            {opening && (
              <p role="status" className="preview-lost" data-opening="">
                Opening {opening}…
              </p>
            )}
          </div>
        )}
      </dialog>
    </Pictures>
  );
}
