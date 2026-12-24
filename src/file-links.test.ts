import { expect, test } from "vitest";
import { fileKind, fileName, findPaths, imageType } from "./file-links";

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
