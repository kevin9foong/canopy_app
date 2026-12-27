import { useEffect, useState } from "react";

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
  paths,
  read,
  remove,
}: {
  paths: string[];
  read: TaskImages["read"];
  remove?: (path: string) => void;
}) {
  if (!paths.length) return null;
  return (
    <ul className="task-images" aria-label="Images">
      {paths.map((path, index) => {
        const label = `Image ${index + 1}`;
        return (
          <li key={path}>
            <Thumbnail path={path} label={label} read={read} />
            {remove && (
              <button
                type="button"
                aria-label={"Remove " + label.toLowerCase()}
                title="Remove"
                onClick={() => remove(path)}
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
