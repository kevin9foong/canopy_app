import { expect, test } from "vitest";
import {
  fileKind,
  fileName,
  findPaths,
  imageType,
  pathRanges,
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
    if (rows.at(-1)!.length + width > columns) rows.push([]);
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
