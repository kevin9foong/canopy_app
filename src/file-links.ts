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
// Files that agents often name and Preview does not open.
const others =
  "ts tsx mts cts js jsx mjs cjs json jsonc yaml yml toml ini lock txt log csv " +
  "tsv xml html htm css scss less rs go py rb php java kt swift c h cc cpp hpp " +
  "cs sh bash zsh fish ps1 bat sql graphql proto vue svelte tf ipynb pdf docx " +
  "xlsx pptx zip";
const types: Record<string, string> = {
  jpg: "image/jpeg",
  svg: "image/svg+xml",
};

const extension = (path: string) =>
  /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase() ?? "";

/** What Preview shows for a path, if it shows it at all. */
export const fileKind = (path: string): FileKind | undefined =>
  kinds[extension(path)];

/** Why Preview does not show a file. */
export const notShown = (path: string) => {
  const type = extension(path);
  return `Preview does not open ${type ? `.${type}` : "such"} files`;
};

/** The same for a person who pressed its path, with what they can do. A link
 * does not show its path, so the words must. */
export const openElsewhere = (path: string, link?: boolean) =>
  `${notShown(path)}. Copy the path to open it in another app${link ? `: ${path}` : "."}`;

/** What Preview shows, for a person who asked for something else. */
export const shownFiles = "Markdown, Mermaid and image files";

/** What is wrong with an image that does not show, and what to do. */
export const badImage =
  "The file is damaged or is not an image. Ask the agent to make it again.";

/** The media type of an image path. */
export const imageType = (path: string) =>
  types[extension(path)] ?? "image/" + extension(path);

export const fileName = (path: string) => path.split(/[\\/]/).pop()!;

// Quotes and the lines of a drawn table enclose a name and are not in it. A
// closing single quote is not here: it is also an apostrophe.
const enclosing = "\u201c\u201d\u2018\u2500-\u259f";

const pathsWith = (extensions: string[]) =>
  new RegExp(
    `[^\\s"'\`<>()\\[\\]{}|,;${enclosing}]+\\.(?:` +
      extensions.join("|") +
      ")(?!_*(?:[a-z0-9/-]|\\.\\w))",
    "gi",
  );
const pattern = pathsWith(Object.keys(kinds));
/** Finds the paths that Preview does not open. */
export const otherFiles = pathsWith(others.split(" "));
// Marks before a path: bold, a mention, or a word such as "file:". One
// letter and a colon is a drive. An underscore can start a name, so it is
// a mark only when one follows the path too.
const marks = /^(?:[*@]|[a-z]{2,}:(?!\/\/))+/i;
const italicMarks = /^(?:[*@_]|[a-z]{2,}:(?!\/\/))+/i;

// The line of a file, as in "plan.md:12" or "plan.md:12-20".
const lineNumber = /:\d+(?:[:-]\d+)*$/;

/** Paths in a line of terminal text that Preview can show. Web addresses
 * are not paths, and neither is an extension alone, as in "*.md". */
export function findPaths(
  line: string,
  files = pattern,
): { path: string; start: number }[] {
  return [...line.matchAll(files)]
    .map(({ 0: text, index }) => {
      const italic = line[index + text.length] === "_";
      const bare = text.replace(italic ? italicMarks : marks, "");
      // A mention has an @ before its path, and a folder can have one in
      // its name. The @ stays, and the reader tries the path both ways.
      const path = text.slice(0, -bare.length || undefined).endsWith("@")
        ? "@" + bare
        : bare;
      return { path, start: index + text.length - path.length };
    })
    .filter(({ path }) => !/^(?:[a-z][a-z0-9+.-]*:\/\/|\.\w+$)/i.test(path));
}

/** The path that a piece of code in a document is, if it is one path that
 * Preview can show and nothing more. A line number can follow it. */
export function codePath(code: string): string | undefined {
  const [found] = findPaths(code);
  return found &&
    found.path === code.replace(lineNumber, "") &&
    !/[*?]/.test(found.path)
    ? found.path
    : undefined;
}

/** The paths in the text of a document. An agent also writes a path with a part
 * left out, or one that stands for many: those name no file. */
export const textPaths = (text: string) =>
  // A long run of characters with no space is data, and slow to look through.
  /\S{1000}/.test(text)
    ? []
    : findPaths(text).filter(({ path }) => !/[*?…]|\.{3}/.test(path));

const part = `[^\\s"'*(){}|\\\\^<>\`${enclosing}]`;
const group = `\\((?:${part}|\\(${part}*\\))*\\)`;

/**
 * A web address in terminal text. Parentheses that open and close inside
 * the address belong to it. One that closes the text around it does not,
 * and neither does the punctuation after it.
 */
export const webAddress = new RegExp(
  `(?:https?|HTTPS?)://(?:${part}|${group})*(?:(?![:,.!?~\u2019[\\]])${part}|${group})`,
);

/** One cell of a terminal row: what it shows and how many columns it takes.
 * The cell after a wide character takes none. */
export type Cell = { chars: string; width: number };
type Place = { x: number; y: number };
/** One line of output. A long one folds over several rows. */
export type Line = readonly (readonly Cell[])[];

/**
 * The text of one line of output, and the cells that a part of it covers. A
 * long line folds over several rows of the terminal, and a wide character
 * takes two columns, so a place in the text is not a place on the screen.
 * Columns and rows count from 1, and rows count from the first row of the
 * line.
 */
function readLine(rows: Line) {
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
  return {
    text,
    cells(start: number, length: number): { start: Place; end: Place } {
      const from = places[start];
      const to = places[start + length - 1];
      return {
        start: { x: from.first, y: from.y },
        end: { x: to.last, y: to.y },
      };
    },
  };
}

/** The paths in one line of output and the cells each covers. */
export function pathRanges(rows: Line, files?: RegExp) {
  const { text, cells } = readLine(rows);
  return findPaths(text, files).map(({ path, start }) => ({
    path,
    ...cells(start, path.length),
  }));
}

/**
 * The markers of pasted images, such as `[Image #2]`, in lines that follow
 * each other, and the cells each covers. Claude Code breaks its own lines at
 * a space, so a marker can end on the line after the one it starts on. Rows
 * count from the first row of the first line.
 */
export function markerRanges(lines: readonly Line[]) {
  const found: { number: number; start: Place; end: Place }[] = [];
  let above = 0;
  let open: Place | undefined;
  for (const rows of lines) {
    const { text, cells } = readLine(rows);
    const at = (start: number, length: number) => {
      const range = cells(start, length);
      range.start.y += above;
      range.end.y += above;
      return range;
    };
    const rest = open && /^(\s*)(#(\d{1,6})\])/.exec(text);
    if (rest)
      found.push({
        number: Number(rest[3]),
        start: open!,
        end: at(rest[1].length, rest[2].length).end,
      });
    for (const { 0: marker, 1: number, index } of text.matchAll(
      /\[Image #(\d{1,6})\]/g,
    ))
      found.push({ number: Number(number), ...at(index, marker.length) });
    const cut = /\[Image\s*$/.exec(text);
    open = cut ? at(cut.index, 1).start : undefined;
    above += rows.length;
  }
  return found;
}

/**
 * The file that a document names, as a path that the pane can open, if
 * Preview shows that kind of file. A path that is not whole starts at the
 * folder of the document, and a line number after its name is left out. A
 * web address, or any other address with a scheme, is not a file.
 */
export function fileBeside(
  document: string | undefined,
  href: string,
): string | undefined {
  const path = joined(document, href);
  return path && fileKind(path) ? path : undefined;
}

/** The path of any file that a link names, from where the path of the document
 * starts: "../src/a.ts" in "docs/plan.md" is "src/a.ts". */
export function pathBeside(document: string | undefined, href: string) {
  let path = joined(document, href) ?? href;
  // A folder and the "../" after it are nothing.
  const up = /(^|[\\/])(?!\.\.?[\\/])[^\\/]+[\\/]\.\.[\\/]/;
  while (up.test(path)) path = path.replace(up, "$1");
  return path;
}

function joined(
  document: string | undefined,
  href: string,
): string | undefined {
  // A webview skips these characters, so " java\nscript:" has a scheme.
  href = href
    .replace(/^[\0-\x20]+|[\t\r\n]/g, "")
    .split(/[?#]/, 1)[0]
    .replace(lineNumber, "");
  const drive = /^[a-z]:[\\/]/i.test(href);
  if (!drive && /^[a-z][a-z0-9+.-]*:/i.test(href)) return;
  let path: string;
  try {
    path = decodeURIComponent(href);
  } catch {
    return;
  }
  // Two slashes of either kind start a network path on Windows. A look at
  // one sends this computer to a server that the document chose.
  if (/^[\\/]{2}/.test(path)) return;
  // "./a.png" is "a.png".
  path = path.replace(/^(?:\.[\\/])+/, "");
  if (drive || /^~?\//.test(path) || !document) return path;
  return document.slice(0, document.search(/[^\\/]*$/)) + path;
}

declare global {
  /** The name of this computer. The app sets it before the page starts. */
  var canopyComputer: string | null | undefined;
}

// Codex names the computer in its links, in lower case. The same computer
// can have a longer name on a network: "mac.local" is "mac".
function thisComputer(host: string) {
  const short = (name: string) => name.split(".", 1)[0].toLowerCase();
  return (
    /^(?:localhost)?$/i.test(host) ||
    (!!globalThis.canopyComputer &&
      short(host) === short(globalThis.canopyComputer))
  );
}

// "/C:/a.png" is the path of a file on a Windows drive.
function local(uri: string) {
  const [, host, path] = /^file:\/\/([^/]*)(\/.*)$/i.exec(uri) ?? [];
  if (path === undefined || !thisComputer(host)) return;
  return path.replace(/^\/(?=[a-z]:\/)/i, "");
}

/** The file of this computer that a link in terminal text names, if Preview
 * shows that kind of file. */
export function linkedFile(uri: string): string | undefined {
  const path = local(uri);
  return path && fileBeside(undefined, path);
}

/** The path of any file that a link names, to copy it. */
export function linkedPath(uri: string): string {
  try {
    return decodeURIComponent(local(uri) ?? uri);
  } catch {
    return uri;
  }
}
