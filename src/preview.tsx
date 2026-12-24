import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { CopyButton } from "./copy-button";
import { Diagram } from "./diagram";
import { fileName, imageType, type FileKind } from "./file-links";
import { Markdown } from "./markdown";
import { fenceDiagrams, isDiagram, tidy } from "./preview-text";
import "./preview.css";

export type PreviewSource =
  | {
      text: string;
      /** Where the text came from, shown beside the title. */
      origin: "Selection" | "Screen";
    }
  | {
      /** A file opened from a path in the terminal. */
      file: { path: string; kind: FileKind; data: ArrayBuffer };
    };

/**
 * An image as a PNG, which every app accepts from the clipboard. A PNG file
 * goes as it is. The app may not fetch, so the bytes come from the file and
 * not from its address.
 */
async function pngOf(data: ArrayBuffer, url: string): Promise<Blob> {
  const type = "image/png";
  if (isPng(data)) return new Blob([data], { type });
  const image = new Image();
  image.src = url;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth || 1024;
  canvas.height = image.naturalHeight || 1024;
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject()), type),
  );
}

const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const isPng = (data: ArrayBuffer) =>
  data.byteLength >= signature.length &&
  signature.every((byte, at) => new Uint8Array(data)[at] === byte);

// Terminal text shown as a document: headings, lists, tables and code blocks
// with a Copy button each.
export function Preview({
  source,
  onLink,
  onClose,
}: {
  source: PreviewSource;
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
          : new TextDecoder().decode(source.file.data)
        : tidy(source.text),
    [source],
  );
  // A selection that is only a diagram needs no Markdown around it.
  const diagram = file ? file.kind === "diagram" : isDiagram(text);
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
    >
      <header>
        <h2 id="preview-title">
          Preview{" "}
          <small title={file?.path}>
            {file ? fileName(file.path) : (source as { origin: string }).origin}
          </small>
        </h2>
        <div>
          {image ? (
            <CopyButton
              label="Copy image"
              text={image}
              copy={() =>
                navigator.clipboard.write([
                  new ClipboardItem({
                    "image/png": pngOf(file!.data, image),
                  }),
                ])
              }
            />
          ) : (
            <CopyButton
              label={diagram ? "Copy source" : "Copy Markdown"}
              text={text}
            />
          )}
          <button type="button" onClick={onClose} aria-keyshortcuts="Escape">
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
      >
        {image ? (
          <img
            className="preview-image"
            src={image}
            alt={fileName(file!.path)}
          />
        ) : diagram ? (
          <Diagram source={text} bare={!file} />
        ) : text ? (
          <Markdown source={fenceDiagrams(text)} onLink={onLink} />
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
