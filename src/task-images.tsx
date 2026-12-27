import { useEffect, useState } from "react";
import type { ImageV1 } from "./board-api";

/** Keeps the images of tasks in the profile, and reads them back. */
export type TaskImages = {
  /** Resolves to the path of the file. */
  save(image: Blob): Promise<string>;
  read(path: string): Promise<ArrayBuffer>;
};

// What Claude Code and Codex accept. Claude takes no image over 5 MB as
// base64, which is a third longer than the file.
const types = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const SIDE = 2000;
const BYTES = 3.5 * 1024 * 1024;

/** The images of a paste, or none when the paste is text. A copy from an
 * office app holds formatted text and a picture of it. */
export function pastedImages(data: DataTransfer): File[] {
  if (data.getData("text/plain") && data.getData("text/html")) return [];
  return [...data.files].filter((file) => file.type.startsWith("image/"));
}

/** The image as an agent can take it. A large one gets smaller. */
export async function fitImage(file: Blob): Promise<Blob> {
  const image = await createImageBitmap(file).catch(() => {
    throw Error("Could not read the pasted image.");
  });
  const scale = Math.min(1, SIDE / Math.max(image.width, image.height));
  if (scale === 1 && types.includes(file.type) && file.size <= BYTES)
    return file;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const context = canvas.getContext("2d")!;
  const draw = () =>
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const as = (type: string) =>
    new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) =>
          blob ? resolve(blob) : reject(Error("Could not resize the image.")),
        type,
        0.9,
      ),
    );
  draw();
  const png = await as("image/png");
  if (png.size <= BYTES) return png;
  // JPEG has no transparency. Without this, a clear background turns black.
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  draw();
  return as("image/jpeg");
}

/** The place of an image in the prompt. */
export const marker = (number: number) => `[Image #${number}]`;

/** The highest number of the images and of the markers in the text. */
export function lastNumber(text: string, images: ImageV1[]) {
  const written = [...text.matchAll(/\[Image #(\d{1,6})\]/g)];
  return Math.max(
    0,
    ...images.map((image) => image.number),
    ...written.map((match) => Number(match[1])),
  );
}

// As a person types and deletes, so that Undo takes it back. An assignment
// to the value would empty the undo history of the field.
export function typeAt(
  field: HTMLTextAreaElement | HTMLInputElement,
  from: number,
  to: number,
  text = "",
) {
  field.focus();
  field.setSelectionRange(from, to);
  document.execCommand(text ? "insertText" : "delete", false, text);
}

/** Types markers at the cursor, with a space between them and a word. */
export function addMarkers(field: HTMLTextAreaElement, numbers: number[]) {
  const { value, selectionStart: from, selectionEnd: to } = field;
  const before = from > 0 && !/\s/.test(value[from - 1]) ? " " : "";
  const after = /[\s\p{P}]/u.test(value[to] ?? "") ? "" : " ";
  typeAt(field, from, to, before + numbers.map(marker).join(" ") + after);
}

/** Deletes each copy of a word, and the space that it leaves over. */
export function removeWord(field: HTMLTextAreaElement, word: string) {
  for (;;) {
    const { value } = field;
    let from = value.indexOf(word);
    if (from < 0) return;
    let to = from + word.length;
    const spaced = from === 0 || /\s/.test(value[from - 1]);
    if (spaced && value[to] === " ") to++;
    else if (value[from - 1] === " " && /\p{P}/u.test(value[to] ?? "")) from--;
    typeAt(field, from, to);
    if (field.value === value) return;
  }
}

/** Puts one word in the place of another, and keeps the focus. */
export function swapWord(field: HTMLTextAreaElement, old: string, now: string) {
  const focused = document.activeElement;
  for (let at = 0; (at = field.value.indexOf(old, at)) >= 0; at += now.length)
    typeAt(field, at, at + old.length, now);
  if (focused instanceof HTMLElement) focused.focus();
}

function Thumbnail({
  path,
  label,
  read,
}: {
  path: string;
  label: string;
  read: TaskImages["read"];
}) {
  const [url, setUrl] = useState<string>();
  const [lost, setLost] = useState(false);
  useEffect(() => {
    let live = true;
    let made: string | undefined;
    read(path).then(
      (data) => {
        if (live) setUrl((made = URL.createObjectURL(new Blob([data]))));
      },
      () => live && setLost(true),
    );
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [path, read]);
  if (lost) return <span role="alert">{label} is missing</span>;
  return <img src={url} alt={label} />;
}

export function Thumbnails({
  images,
  read,
  remove,
}: {
  images: ImageV1[];
  read: TaskImages["read"];
  remove?: (number: number) => void;
}) {
  if (!images.length) return null;
  return (
    <ul className="task-images" aria-label="Images">
      {images.map(({ number, path }) => {
        const label = `Image ${number}`;
        return (
          <li key={path}>
            <Thumbnail path={path} label={label} read={read} />
            <small aria-hidden="true">#{number}</small>
            {remove && (
              <button
                type="button"
                aria-label={"Remove " + label.toLowerCase()}
                title="Remove"
                onClick={() => remove(number)}
              >
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d="m4 4 8 8M12 4l-8 8" />
                </svg>
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
