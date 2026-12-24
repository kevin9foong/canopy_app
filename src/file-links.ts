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

/** One cell of a terminal row: what it shows and how many columns it takes.
 * The cell after a wide character takes none. */
export type Cell = { chars: string; width: number };
type Place = { x: number; y: number };

/**
 * The paths in one line of output and the cells each covers. A long line
 * folds over several rows of the terminal, and a wide character takes two
 * columns, so a place in the text is not a place on the screen. Columns
 * and rows count from 1, and rows count from the first row of the line.
 */
export function pathRanges(
  rows: readonly (readonly Cell[])[],
): { path: string; start: Place; end: Place }[] {
  let text = "";
  // For each character of the text, the first and last column of its cell.
  const places: { y: number; first: number; last: number }[] = [];
  rows.forEach((cells, row) => {
    // A wide character that does not fit at the end of a row goes to the
    // next row, and the terminal leaves an empty cell behind. That cell is
    // no space in the text: the row before a fold ends at its last
    // character.
    let end = cells.length;
    if (row < rows.length - 1) while (end && !cells[end - 1].chars) end--;
    cells.slice(0, end).forEach(({ chars, width }, column) => {
      if (!width) return;
      const shown = chars || " ";
      text += shown;
      for (let i = 0; i < shown.length; i++)
        places.push({ y: row + 1, first: column + 1, last: column + width });
    });
  });
  return findPaths(text).map(({ path, start }) => {
    const from = places[start];
    const to = places[start + path.length - 1];
    return {
      path,
      start: { x: from.first, y: from.y },
      end: { x: to.last, y: to.y },
    };
  });
}

/**
 * The file that a document names, as a path that the pane can open, if
 * Preview shows that kind of file. A path that is not whole starts at the
 * folder of the document. A web address, or any other address with a
 * scheme, is not a file.
 */
export function fileBeside(
  document: string | undefined,
  href: string,
): string | undefined {
  const drive = /^[a-z]:[\\/]/i.test(href);
  if (!drive && /^[a-z][a-z0-9+.-]*:/i.test(href)) return;
  let path: string;
  try {
    path = decodeURIComponent(href.split(/[?#]/, 1)[0]);
  } catch {
    return;
  }
  // Two slashes of either kind start a network path on Windows. A look at
  // one sends this computer to a server that the document chose.
  if (/^[\\/]{2}/.test(path)) return;
  // "./a.png" is "a.png".
  path = path.replace(/^(?:\.[\\/])+/, "");
  if (!fileKind(path)) return;
  if (drive || /^~?\//.test(path) || !document) return path;
  return document.slice(0, document.search(/[^\\/]*$/)) + path;
}
