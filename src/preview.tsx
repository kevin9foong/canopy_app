import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { currentPlatform, matchCommand, shortcutLabel } from "./commands";
import { CopyButton, CopyMenu } from "./copy-button";
import { fenced, notionMarkdown, slackHtml } from "./copy-for";
import { Diagram } from "./diagram";
import {
  codePath,
  fileBeside,
  fileName,
  imageType,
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
  fenceDiagrams,
  headingNames,
  isDiagram,
  outputLimit,
  tidy,
  type ScreenText,
} from "./preview-text";
import { imageLoader } from "./image-loader";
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

/**
 * An image as a PNG, which every app accepts from the clipboard. A PNG file
 * goes as it is. The app may not fetch, so the bytes come from the file and
 * not from its address. A vector image with no size of its own takes the size
 * that it shows at.
 */
async function pngOf(
  data: ArrayBuffer,
  shown: HTMLImageElement,
): Promise<Blob> {
  const type = "image/png";
  if (isPng(data)) return new Blob([data], { type });
  const image = new Image();
  image.src = shown.src;
  await image.decode();
  const canvas = document.createElement("canvas");
  const own = image.naturalWidth >= shown.width;
  canvas.width = own ? image.naturalWidth : shown.width;
  canvas.height = own ? image.naturalHeight : shown.height;
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject()), type),
  );
}

const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const isPng = (data: ArrayBuffer) =>
  data.byteLength >= signature.length &&
  signature.every((byte, at) => new Uint8Array(data)[at] === byte);

/** The message box of Slack takes the HTML, and a plain text field the rest. */
const copyForSlack = (markdown: string) =>
  navigator.clipboard.write([
    new ClipboardItem({
      "text/html": new Blob([slackHtml(markdown)], { type: "text/html" }),
      "text/plain": new Blob([markdown], { type: "text/plain" }),
    }),
  ]);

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

// Terminal text shown as a document: headings, lists, tables and code blocks
// with a Copy button each.
export function Preview({
  source,
  readFile,
  openFile,
  opening,
  onLink,
  onBack,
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
  // A text that is only a diagram needs no Markdown around it.
  const diagram = file
    ? file.kind === "diagram"
    : (source as ScreenText).origin === "Diagram" || isDiagram(text);
  // The copies are for apps that do not know a bare diagram.
  const markdown = () => (diagram ? fenced(text, "mermaid") : text);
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
  const picture = useRef<HTMLImageElement>(null);
  // The address of an image that is damaged, or is no image.
  const [broken, setBroken] = useState<string>();
  // The images that the document names, each read one time.
  const reader = useRef(readFile);
  reader.current = readFile;
  const images = useMemo<ImageLoader>(() => {
    const load = imageLoader(file?.path, (path) => reader.current!(path));
    return (href) => (reader.current ? load(href) : undefined);
  }, [file]);
  // What a link asked for and Preview could not show.
  const [lost, setLost] = useState("");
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
      body.current?.focus();
    setLost("");
    setPlaces([]);
    return () => {
      if (!source.from && (down.current || left?.text === text))
        left = { text, top: down.current };
    };
  }, [source]);
  const goTo = (heading: HTMLElement) => {
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    heading.scrollIntoView();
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
          const place = {
            top: body.current!.scrollTop,
            link: document.activeElement,
          };
          setPlaces((places) => [...places, place]);
          goTo(heading);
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
              .catch(() => setLost("Could not open " + fileName(path)));
          }
        : undefined;
    },
    [file],
  );
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    body.current?.focus();
    return () => element.close();
  }, []);
  // The document opens at the heading that the link names, or where the person
  // left it. The drawings and images above that place come late and move it, so
  // it is put back until the person does something.
  useLayoutEffect(() => {
    const { heading: name } = source;
    const heading = name && headingIn(body.current!, name);
    const top = !source.from && left?.text === text ? left.top : 0;
    if (!heading && !top) return;
    if (heading) goTo(heading);
    const put = () =>
      heading ? heading.scrollIntoView() : body.current!.scrollTo({ top });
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
    <dialog
      ref={dialog}
      className="preview"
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
        }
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
        {/* A file is known by its name, which takes all the room there is. */}
        <h2
          id={title}
          className="dialog-title"
          data-file={file ? "" : undefined}
        >
          <span>Preview </span>
          <small title={file?.path}>
            {file ? fileName(file.path) : (source as { origin: string }).origin}
          </small>
        </h2>
        <div>
          {image ? (
            <CopyButton
              label="Copy image"
              text={image === broken ? "" : image}
              copy={() =>
                navigator.clipboard.write([
                  new ClipboardItem({
                    "image/png": pngOf(file!.data, picture.current!),
                  }),
                ])
              }
            />
          ) : (
            <CopyMenu
              label={diagram ? "Copy source" : "Copy Markdown"}
              text={text}
              apps={[
                { name: "Slack", copy: () => copyForSlack(markdown()) },
                {
                  name: "Notion",
                  copy: () =>
                    navigator.clipboard.writeText(notionMarkdown(markdown())),
                },
              ]}
            />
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
      {lost && (
        <p role="alert" className="preview-lost">
          {lost}
        </p>
      )}
      {opening && (
        <p role="status" className="preview-lost" data-opening="">
          Opening {opening}…
        </p>
      )}
      <div
        ref={body}
        className="preview-body"
        role="region"
        aria-label="Preview content"
        onScroll={({ currentTarget }) =>
          (down.current = currentTarget.scrollTop)
        }
        tabIndex={0}
      >
        {"cut" in source && source.cut && (
          <p className="preview-empty">
            The start of this output is cut. Preview shows at most its last{" "}
            {outputLimit.toLocaleString("en")} lines.
          </p>
        )}
        {image && image === broken ? (
          <p role="alert">
            Could not show {fileName(file!.path)}. The file is damaged or is not
            an image.
          </p>
        ) : image ? (
          <img
            ref={picture}
            className="preview-image"
            src={image}
            alt={fileName(file!.path)}
            onError={() => setBroken(image)}
          />
        ) : diagram ? (
          <Diagram source={text} bare={!file} />
        ) : text ? (
          <Files value={files}>
            <Images value={images}>
              <Markdown source={fenceDiagrams(text)} onLink={onLink} />
            </Images>
          </Files>
        ) : (
          <p className="preview-empty">
            {file
              ? "This file is empty."
              : "Nothing to preview. Select text in the terminal first."}
          </p>
        )}
      </div>
    </dialog>
  );
}
