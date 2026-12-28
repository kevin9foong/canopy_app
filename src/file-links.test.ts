import { expect, test } from "vitest";
import {
  codePath,
  fileKind,
  fileName,
  findPaths,
  textPaths,
  fileBeside,
  imageType,
  linkedFile,
  markerRanges,
  pathBeside,
  pathRanges,
  webAddress,
  type Cell,
} from "./file-links";

const paths = (line: string) => findPaths(line).map(({ path }) => path);

test("paths to documents and images are found in terminal text", () => {
  expect(paths("Wrote docs/plan.md and ./out/flow.mmd")).toEqual([
    "docs/plan.md",
    "./out/flow.mmd",
  ]);
  expect(paths("Saved to ~/shots/Screen-1.PNG.")).toEqual([
    "~/shots/Screen-1.PNG",
  ]);
  expect(paths("see (/tmp/a b/chart.png), `README.md`")).toEqual([
    "b/chart.png",
    "README.md",
  ]);
  expect(findPaths("  M README.md")).toEqual([{ path: "README.md", start: 4 }]);
});

test("other files and web addresses are left alone", () => {
  expect(paths("src/main.rs notes.txt archive.md.bak plan.mdx")).toEqual([]);
  expect(paths("https://example.com/logo.png")).toEqual([]);
  expect(paths("file:///etc/readme.md")).toEqual([]);
});

test("the marks around a path are not part of it", () => {
  for (const shown of [
    "**docs/plan.md**",
    "*docs/plan.md*",
    "_docs/plan.md_",
    "__docs/plan.md__",
    "**_docs/plan.md_**",
    "\u201cdocs/plan.md\u201d",
    "\u2018docs/plan.md\u2019",
    "\u2502docs/plan.md\u2502",
    "file:docs/plan.md",
    "docs/plan.md:12:3",
  ])
    expect([shown, paths(`Wrote ${shown} now`)]).toEqual([
      shown,
      ["docs/plan.md"],
    ]);
  expect(paths("\u2502a.md\u2502docs/b.png\u2502")).toEqual([
    "a.md",
    "docs/b.png",
  ]);
  // The link covers the path and not its marks.
  expect(findPaths("see **a.md**")).toEqual([{ path: "a.md", start: 6 }]);
});

test("an @ before a path stays, for the file can have it in its name", () => {
  expect(paths("see @scope/pkg/README.md")).toEqual(["@scope/pkg/README.md"]);
  expect(paths("Read @docs/plan.md now")).toEqual(["@docs/plan.md"]);
  expect(paths("Read **@docs/plan.md** now")).toEqual(["@docs/plan.md"]);
});

test("a mark that belongs to a path stays in it", () => {
  for (const path of [
    "node_modules/@scope/pkg/readme.md",
    "_drafts/plan.md",
    "docs/_plan_.md",
    "icon@2x.png",
    "C:\\work\\plan.md",
    "C:/work/plan.md",
    "shot-2026-01-02T10:20:30.png",
  ])
    expect(paths(`Wrote ${path} now`)).toEqual([path]);
  expect(paths("plan.md_old *.md **https://example.com/logo.png**")).toEqual(
    [],
  );
});

test("a web address keeps its own parentheses and no others", () => {
  const address = (line: string) => webAddress.exec(line)?.[0];
  const wiki = "https://en.wikipedia.org/wiki/Rust_(programming_language)";
  for (const line of [
    wiki,
    `See ${wiki}.`,
    `(${wiki})`,
    `(see ${wiki}, or not)`,
    `[Rust](${wiki})`,
    `**${wiki}**`,
    `\u201c${wiki}\u201d`,
    `\u2018${wiki}\u2019`,
    `\u2502${wiki}\u2502`,
  ])
    expect([line, address(line)]).toEqual([line, wiki]);
  for (const [line, url] of [
    ["(see https://example.com/a)", "https://example.com/a"],
    ["(see https://example.com/a).", "https://example.com/a"],
    ["https://example.com/a(b", "https://example.com/a"],
    ["https://example.com/a_(b_(c))/d?e=(f)#g", undefined],
    ["https://example.com/#!/inbox", undefined],
    ["Done: https://example.com/a!", "https://example.com/a"],
    ["'https://example.com/a'", "https://example.com/a"],
    ["\u2018https://example.com/a\u2019", "https://example.com/a"],
    ["http://[::1]:8080/", undefined],
    ["file:///etc/hosts", ""],
  ] as const)
    expect([line, address(line) ?? ""]).toEqual([line, url ?? line]);
});

test("the extension decides what Preview shows", () => {
  expect(
    ["a.md", "b.MARKDOWN", "c.mmd", "d.jpeg", "e.rs", "md"].map(fileKind),
  ).toEqual(["markdown", "markdown", "diagram", "image", undefined, undefined]);
  expect(["a.png", "b.JPG", "c.svg", "d.webp"].map(imageType)).toEqual([
    "image/png",
    "image/jpeg",
    "image/svg+xml",
    "image/webp",
  ]);
  expect(fileName("docs/plans/q3.md")).toBe("q3.md");
  expect(fileName("C:\\work\\chart.png")).toBe("chart.png");
});

// Rows as a terminal of the given width holds a line: a wide character
// takes two columns, and the second one is an empty cell of no width.
function fold(line: string, columns: number): Cell[][] {
  const rows: Cell[][] = [[]];
  for (const chars of line) {
    const width = /[\u1100-\uffdc\u{1f300}-\u{1faff}]/u.test(chars) ? 2 : 1;
    if (rows.at(-1)!.length + width > columns) {
      // The terminal leaves an empty cell where a wide character did not
      // fit.
      while (rows.at(-1)!.length < columns)
        rows.at(-1)!.push({ chars: "", width: 1 });
      rows.push([]);
    }
    rows.at(-1)!.push({ chars, width });
    if (width === 2) rows.at(-1)!.push({ chars: "", width: 0 });
  }
  while (rows.at(-1)!.length < columns)
    rows.at(-1)!.push({ chars: "", width: 1 });
  return rows;
}

test("a path that folds over two rows is one link", () => {
  expect(
    pathRanges(fold("see /Users/me/project/docs/plan.md now", 20)),
  ).toEqual([
    {
      path: "/Users/me/project/docs/plan.md",
      start: { x: 5, y: 1 },
      end: { x: 14, y: 2 },
    },
  ]);
  // The fold falls inside the name. Each row alone names another file,
  // or none.
  expect(pathRanges(fold("0123456789 docs/plan.md", 18))).toEqual([
    { path: "docs/plan.md", start: { x: 12, y: 1 }, end: { x: 5, y: 2 } },
  ]);
});

test("a wide character that moves to the next row does not cut the path", () => {
  // Ten columns: "/tmp/abcd" takes nine, and "文" needs two, so it starts
  // the next row and the tenth cell stays empty.
  const rows = fold("/tmp/abcd文档.md", 10);
  expect(rows[0].at(-1)).toEqual({ chars: "", width: 1 });
  expect(pathRanges(rows)).toEqual([
    { path: "/tmp/abcd文档.md", start: { x: 1, y: 1 }, end: { x: 7, y: 2 } },
  ]);
});

test("a wide character before a path moves the link by two columns", () => {
  expect(pathRanges(fold("日本語 a.md", 40))).toEqual([
    { path: "a.md", start: { x: 8, y: 1 }, end: { x: 11, y: 1 } },
  ]);
  expect(pathRanges(fold("🚀 out/chart.png", 40))).toEqual([
    { path: "out/chart.png", start: { x: 4, y: 1 }, end: { x: 16, y: 1 } },
  ]);
  // A wide character at the end of a path ends the link at its second
  // column.
  expect(pathRanges(fold("x 図.md 図/a.png", 40))).toEqual([
    { path: "図.md", start: { x: 3, y: 1 }, end: { x: 7, y: 1 } },
    { path: "図/a.png", start: { x: 9, y: 1 }, end: { x: 16, y: 1 } },
  ]);
});

test("a file that a document names starts at the folder of the document", () => {
  expect(fileBeside("docs/plan.md", "img/chart.png")).toBe(
    "docs/img/chart.png",
  );
  expect(fileBeside("/work/docs/plan.md", "../shots/a%20b.PNG?raw=1#top")).toBe(
    "/work/docs/../shots/a b.PNG",
  );
  expect(fileBeside("C:\\work\\plan.md", "img\\chart.png")).toBe(
    "C:\\work\\img\\chart.png",
  );
  expect(fileBeside("plan.md", "chart.svg")).toBe("chart.svg");
  expect(fileBeside("docs/plan.md", "././chart.svg")).toBe("docs/chart.svg");
  expect(fileBeside("docs/plan.md", "design.md#goals")).toBe("docs/design.md");
  expect(fileBeside("docs/plan.md", "flow.mmd")).toBe("docs/flow.mmd");
  // A copied path works outside the document, for any kind of file.
  for (const [document, href, path] of [
    ["docs/plan.md", "../src/a.ts", "src/a.ts"],
    ["docs/plan.md", "a%20b.ts", "docs/a b.ts"],
    ["docs/plan.md", "../../lib/a.ts", "../lib/a.ts"],
    ["../docs/plan.md", "../src/a.ts", "../src/a.ts"],
    ["C:\\work\\docs\\plan.md", "..\\src\\a.ts", "C:\\work\\src\\a.ts"],
    ["docs/plan.md", "/work/src/a.ts", "/work/src/a.ts"],
    [undefined, "../src/a.ts", "../src/a.ts"],
  ] as const)
    expect(pathBeside(document, href)).toBe(path);
  // A line number after the name is not part of it.
  for (const place of ["plan.md:12", "plan.md:12:3", "plan.md:12-20#goals"])
    expect(fileBeside("docs/a.md", place)).toBe("docs/plan.md");
  // Text from the terminal has no document: the path starts at the pane.
  expect(fileBeside(undefined, "out/chart.png")).toBe("out/chart.png");
  // A whole path stays as it is.
  for (const whole of ["/tmp/a.png", "~/shots/a.png", "C:/tmp/a.png"])
    expect(fileBeside("docs/plan.md", whole)).toBe(whole);
});

test("an address that is not a file for Preview on this computer is not read", () => {
  for (const href of [
    "https://example.com/logo.png",
    "file:///etc/logo.png",
    "data:image/png;base64,AAAA",
    "//server/share/logo.png",
    "/\\server\\share\\logo.png",
    "\\/server/share/logo.png",
    "%2F%2Fserver/share/logo.png",
    "\\\\server\\share\\logo.png",
    // A webview skips these characters when it reads the scheme.
    "\tjavascript:alert(1)//a.md",
    "java\nscript:alert(1)//a.md",
    " //server/share/logo.png",
    "javascript:12",
    "https://example.com/logo.png:12",
    "script.js",
    "notes.txt",
    "%E0%A4%A.png",
    "",
  ])
    expect(fileBeside("docs/plan.md", href)).toBeUndefined();
});

test("a link to a file of this computer opens when Preview shows its kind", () => {
  expect(linkedFile("file:///tmp/a%20b/images/2.png")).toBe(
    "/tmp/a b/images/2.png",
  );
  expect(linkedFile("file://localhost/tmp/plan.md")).toBe("/tmp/plan.md");
  expect(linkedFile("file:///C:/work/a.png")).toBe("C:/work/a.png");
  for (const uri of [
    "file:///tmp/run.sh",
    "file://server/share/a.png",
    "file:////server/share/a.png",
    "file:///%2Fserver/share/a.png",
    "javascript:alert(1)//a.png",
    "https://example.com/a.png",
  ])
    expect(linkedFile(uri), uri).toBeUndefined();
});

test("a link that names this computer opens, and one to another does not", () => {
  globalThis.canopyComputer = "Work-Mac-2023-.local";
  try {
    for (const host of ["work-mac-2023-", "work-mac-2023-.lan"])
      expect(linkedFile(`file://${host}/tmp/a.svg`)).toBe("/tmp/a.svg");
    expect(linkedFile("file://build-server/tmp/a.svg")).toBeUndefined();
    globalThis.canopyComputer = null;
    expect(linkedFile("file://null/tmp/a.svg")).toBeUndefined();
  } finally {
    globalThis.canopyComputer = undefined;
  }
});

test("the marker of a pasted image is found, also where a line breaks", () => {
  const row = (text: string) =>
    [...text.padEnd(20)].map((chars) => ({ chars, width: 1 }));
  expect(markerRanges([[row("see [Image #2] now")]])).toEqual([
    { number: 2, start: { x: 5, y: 1 }, end: { x: 14, y: 1 } },
  ]);
  // Claude Code breaks a line at a space and indents the next one.
  expect(
    markerRanges([[row("see this [Image")], [row("  #12] [Image #3]")]]),
  ).toEqual([
    { number: 12, start: { x: 10, y: 1 }, end: { x: 6, y: 2 } },
    { number: 3, start: { x: 8, y: 2 }, end: { x: 17, y: 2 } },
  ]);
  // The terminal folds a line at any character.
  expect(markerRanges([[row("0123456789012 [Image"), row(" #4]")]])).toEqual([
    { number: 4, start: { x: 15, y: 1 }, end: { x: 4, y: 2 } },
  ]);
  for (const lines of [
    ["[Image #]", "[image 2]", "Image #2"],
    ["[Image", "then", "#2]"],
    ["[Image", "see #2]"],
    ["an issue", "#2] is open"],
  ])
    expect(markerRanges(lines.map((text) => [row(text)]))).toEqual([]);
});

test("code is a path only when it is one path and nothing more", () => {
  expect(codePath("docs/plan.md")).toBe("docs/plan.md");
  expect(codePath("plan.md:12-20")).toBe("plan.md");
  for (const code of [
    "src/main.rs",
    "cat docs/plan.md",
    "a.md b.md",
    "docs/*.md",
    ".md",
    "https://example.com/plan.md",
    "npm test",
  ])
    expect(codePath(code), code).toBeUndefined();
});

test("a path in the text of a document is one that names a file", () => {
  const found = (text: string) => textPaths(text).map(({ path }) => path);
  expect(found("Read docs/plan.md:12, then (shot.png).")).toEqual([
    "docs/plan.md",
    "shot.png",
  ]);
  for (const text of [
    "each .md file",
    "docs/*.md",
    "report-?.png",
    "…/docs/plan.md",
    ".../docs/plan.md",
    "src/main.rs and e.g. Node.js",
    "x".repeat(200_000) + ".md",
  ])
    expect(found(text), text.slice(0, 40)).toEqual([]);
});
