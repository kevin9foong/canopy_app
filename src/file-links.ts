export type FileKind = "markdown" | "diagram" | "image";

// Keep in step with the extensions that src/files.rs reads.
const kinds: Record<string, FileKind> = {
  md: "markdown",
  markdown: "markdown",
  mmd: "diagram",
  mermaid: "diagram",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  svg: "image",
  bmp: "image",
  avif: "image",
};
const types: Record<string, string> = {
  jpg: "image/jpeg",
  svg: "image/svg+xml",
};

const extension = (path: string) =>
  /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase() ?? "";

/** What Preview shows for a path, if it shows it at all. */
export const fileKind = (path: string): FileKind | undefined =>
  kinds[extension(path)];

/** The media type of an image path. */
export const imageType = (path: string) =>
  types[extension(path)] ?? "image/" + extension(path);

export const fileName = (path: string) => path.split(/[\\/]/).pop()!;

const pattern = new RegExp(
  "[^\\s\"'`<>()\\[\\]{}|,;]+\\.(?:" +
    Object.keys(kinds).join("|") +
    ")(?![\\w/-]|\\.\\w)",
  "gi",
);

/** Paths in a line of terminal text that Preview can show. Web addresses
 * are not paths. */
export function findPaths(line: string): { path: string; start: number }[] {
  return [...line.matchAll(pattern)]
    .filter((match) => !/^[a-z][a-z0-9+.-]*:\/\//i.test(match[0]))
    .map((match) => ({ path: match[0], start: match.index }));
}
