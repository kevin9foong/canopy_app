import { fileBeside, fileKind, imageType } from "./file-links";

/** The most images that one document reads, and the most bytes in all. */
export const imageLimits = { count: 24, bytes: 96 * 1024 * 1024 };

/**
 * Reads the images that a document names. It gives nothing for an address
 * that is not an image file the document may show. Each file is read one
 * time, and one at a time, so that the sum of their sizes is known before
 * the next read starts. A read past a limit fails.
 */
export function imageLoader(
  document: string | undefined,
  read: (path: string) => Promise<ArrayBuffer>,
  limits = imageLimits,
): (href: string) => Promise<Blob> | undefined {
  const images = new Map<string, Promise<Blob>>();
  let last: Promise<unknown> = Promise.resolve();
  let bytes = 0;
  return (href) => {
    const path = fileBeside(document, href);
    if (!path || fileKind(path) !== "image") return;
    if (!images.has(path)) {
      if (images.size >= limits.count) return;
      const next = last.then(async () => {
        if (bytes >= limits.bytes) throw Error("too many images");
        const data = await read(path);
        bytes += data.byteLength;
        return new Blob([data], { type: imageType(path) });
      });
      last = next.catch(() => {});
      images.set(path, next);
    }
    return images.get(path);
  };
}
