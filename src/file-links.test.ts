import { expect, test } from "vitest";
import {
  fileKind,
  fileName,
  findPaths,
  fileBeside,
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
    "script.js",
    "notes.txt",
    "%E0%A4%A.png",
    "",
  ])
    expect(fileBeside("docs/plan.md", href)).toBeUndefined();
});
