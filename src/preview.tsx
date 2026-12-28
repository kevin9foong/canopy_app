import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { currentPlatform, shortcutLabel } from "./commands";
import { appCopies, PictureCopy } from "./copy-actions";
import { CopyMenu } from "./copy-button";
import { fenced } from "./copy-for";
import { DiagramBlock, diagramPicture, useDiagram } from "./diagram";
import { DocumentFind } from "./document-find";
import { fileBeside, fileName, imageType, type FileKind } from "./file-links";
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
  isDiagram,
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

// Terminal text shown as a document: headings, lists, tables and code blocks
// with a Copy button each. An image or a diagram on its own needs no document
// around it: it has the whole window, to be zoomed and moved around.
export function Preview({
  source,
  readFile,
  openFile,
  onLink,
  onClose,
}: {
  source: PreviewSource;
  /** Reads a file by a path as the pane of the source understands it. */
  readFile?: (path: string) => Promise<ArrayBuffer>;
  /** Shows another file in place of this one. */
  openFile?: (path: string) => Promise<void>;
  onLink?: (url: string) => void;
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
  // A text that is only a diagram needs no Markdown around it.
  const diagram = file
    ? file.kind === "diagram"
    : (source as ScreenText).origin === "Diagram" || isDiagram(text);
  const find = useRef<() => void>(undefined);
  const findable = !!text.trim() && !diagram;
  // The copies are for apps that do not know a bare diagram.
  const markdown = diagram ? fenced(text, "mermaid") : text;
  // The terminal can turn a diagram to the side. It opens as it was there,
  // and a copy has what the agent wrote.
  const pressed = "drawn" in source ? source.drawn : undefined;
  const drawn = useDiagram(
    diagram ? (pressed?.source ?? text) : undefined,
    !file,
  );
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
      (drawn.state === "loading" ||
        (drawn.state === "drawn" && !drawn.rest.trim()));
  // The images that the document names, each read one time.
  const reader = useRef(readFile);
  reader.current = readFile;
  const images = useMemo<ImageLoader>(() => {
    const load = imageLoader(file?.path, (path) => reader.current!(path));
    return (href) => (reader.current ? load(href) : undefined);
  }, [file]);
  // The name of a linked file that could not be read.
  const [lost, setLost] = useState("");
  // Another file in the same dialog starts at its top. The link that
  // opened it is gone, and it had the keyboard: the document takes it.
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = 0;
    if (!dialog.current?.contains(document.activeElement))
      (view.stage.current ?? body.current)?.focus();
    setLost("");
  }, [source, alone]);
  // A link to another document or image opens it here.
  const opener = useRef(openFile);
  opener.current = openFile;
  const files = useMemo<FileOpener>(
    () => (href) => {
      const path = fileBeside(file?.path, href);
      return path && opener.current
        ? () => {
            setLost("");
            void opener.current?.(path).catch(() => setLost(fileName(path)));
          }
        : undefined;
    },
    [file],
  );
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    (view.stage.current ?? body.current)?.focus();
    return () => element.close();
  }, []);

  return (
    <Pictures of={source}>
      <dialog
        ref={dialog}
        className="preview"
        data-picture={alone ? "" : undefined}
        aria-labelledby="preview-title"
        onCancel={(event) => {
          event.preventDefault();
          onClose();
        }}
        onKeyDown={alone ? view.onKeyDown : undefined}
      >
        <header className="dialog-header">
          <h2 id="preview-title" className="dialog-title">
            Preview{" "}
            <small title={file?.path}>
              {file
                ? fileName(file.path)
                : diagram
                  ? diagramName(text)
                  : (source as { origin: string }).origin}
            </small>
          </h2>
          <div>
            {findable && (
              <button
                type="button"
                className="copy-button"
                title={`Find in this document (${shortcutLabel("terminal.find", currentPlatform(), defaults)})`}
                // The bar closes when its field loses the keys.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => find.current?.()}
              >
                Find
              </button>
            )}
            {alone && <ZoomControl view={view} />}
            {alone && picture ? (
              <PictureCopy picture={picture} size={view.size} />
            ) : (
              !image && (
                <CopyMenu
                  label={diagram ? "Copy source" : "Copy Markdown"}
                  text={text}
                  ways={appCopies(markdown)}
                />
              )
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
        {findable && <DocumentFind body={body} open={find} />}
        {lost && (
          <p role="alert" className="preview-lost">
            Could not open {lost}
          </p>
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
            tabIndex={0}
          >
            {"cut" in source && source.cut && (
              <p className="preview-empty">
                The start of this output is cut. Preview shows at most its last{" "}
                {outputLimit.toLocaleString("en")} lines.
              </p>
            )}
            {damaged ? (
              <p role="alert">
                Could not show {fileName(file!.path)}. The file is damaged or is
                not an image.
              </p>
            ) : diagram ? (
              <DiagramBlock source={text} drawn={drawn} />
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
        )}
      </dialog>
    </Pictures>
  );
}
