import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { currentPlatform } from "./commands";
import { CopyButton, CopyMenu } from "./copy-button";
import { fenced, notionMarkdown, slackHtml } from "./copy-for";
import { Diagram } from "./diagram";
import {
  badImage,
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
import {
  Files,
  Images,
  Markdown,
  because,
  type FileOpener,
  type ImageLoader,
} from "./markdown";
import {
  fenceDiagrams,
  isDiagram,
  keepLines,
  lastWords,
  outputLimit,
  tidy,
  type ScreenText,
} from "./preview-text";
import { imageLoader } from "./image-loader";
import "./preview.css";

export type PreviewSource = {
  /** The pane that the text or the file came from. */
  pane: number;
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
// with a Copy button each.
export function Preview({
  source,
  readFile,
  openFile,
  onLink,
  onReply,
  onClose,
}: {
  source: PreviewSource;
  /** Reads a file by a path as the pane of the source understands it. */
  readFile?: (path: string) => Promise<ArrayBuffer>;
  /** Shows another file in place of this one. */
  openFile?: (path: string) => Promise<void>;
  onLink?: (url: string) => void;
  /** Shows the last reply in place of the screen. */
  onReply: (text: string) => void;
  onClose: () => void;
}) {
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
  // Why the file that a person asked for does not open.
  const [lost, setLost] = useState<ReactNode>("");
  // Another file in the same dialog starts at its top. The link that
  // opened it is gone, and it had the keyboard: the document takes it.
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = 0;
    if (!dialog.current?.contains(document.activeElement))
      body.current?.focus();
    setLost("");
  }, [source]);
  // A link to another document or image opens it here.
  const opener = useRef(openFile);
  opener.current = openFile;
  const files = useMemo<FileOpener>(
    () => (href) => {
      const path = fileBeside(file?.path, href);
      return path && opener.current
        ? () => {
            setLost("");
            void opener
              .current?.(path)
              .catch((reason) =>
                setLost(`Could not open ${fileName(path)}. ${because(reason)}`),
              );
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
    body.current?.focus();
    return () => element.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="preview"
      aria-labelledby="preview-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      // A click beside the document leaves the keys with it, so that they
      // still scroll it.
      onClick={() => {
        const active = document.activeElement;
        if (active === dialog.current || active === document.body)
          body.current?.focus({ preventScroll: true });
      }}
    >
      <header className="dialog-header">
        <h2 id="preview-title" className="dialog-title">
          Preview{" "}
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
            aria-keyshortcuts="Escape"
          >
            Close <kbd>Esc</kbd>
          </button>
        </div>
      </header>
      <div
        ref={body}
        className="preview-body"
        role="region"
        aria-label="Preview content"
        tabIndex={0}
        // The document has the keyboard when it opens, which needs no ring.
        // A person who comes back to it with Tab sees one.
        onKeyUp={({ key, target, currentTarget }) => {
          if (key === "Tab" && target === currentTarget)
            currentTarget.dataset.reached = "";
        }}
        onBlur={({ currentTarget }) => delete currentTarget.dataset.reached}
        // A path of a file that Preview does not open is text, and a press on
        // it says so, as in the terminal.
        onClick={({ target, clientX, clientY }) => {
          if (getSelection()?.toString()) return;
          const link = (target as Element).closest<HTMLElement>("[data-other]");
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
        {image && image === broken ? (
          <p role="alert">
            Could not show {fileName(file!.path)}. {badImage}
          </p>
        ) : image ? (
          <img
            ref={picture}
            className="preview-image"
            src={image}
            alt={fileName(file!.path)}
            onError={() => setBroken(image)}
          />
        ) : text.trim() && diagram ? (
          <Diagram source={text} bare={!file} />
        ) : text.trim() ? (
          <Files value={files}>
            <Images value={images}>
              <Markdown
                source={
                  cols
                    ? keepLines(fenceDiagrams(text), cols)
                    : fenceDiagrams(text)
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
      </div>
    </dialog>
  );
}
