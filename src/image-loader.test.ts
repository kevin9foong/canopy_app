import { expect, test } from "vitest";
import { imageLoader } from "./image-loader";

const bytes = (size: number) => new ArrayBuffer(size);

test("each image of a document is read one time, however it is spelled", async () => {
  const read: string[] = [];
  const load = imageLoader("docs/plan.md", async (path) => {
    read.push(path);
    return bytes(4);
  });
  const blobs = await Promise.all([
    load("a.png"),
    load("./a.png"),
    load("a.png?raw=1"),
    load("img/b.svg"),
  ]);
  expect(read).toEqual(["docs/a.png", "docs/img/b.svg"]);
  expect(blobs.map((blob) => blob?.type)).toEqual([
    "image/png",
    "image/png",
    "image/png",
    "image/svg+xml",
  ]);
  expect(blobs[0]).toBe(blobs[1]);
});

test("what is not an image file of this computer is not read", () => {
  const load = imageLoader("docs/plan.md", () => {
    throw Error("read");
  });
  for (const href of ["https://example.com/a.png", "notes.md", "//s/a.png"])
    expect(load(href)).toBeUndefined();
});

test("a document reads no more images than the limits allow", async () => {
  const read: string[] = [];
  const load = imageLoader(
    undefined,
    async (path) => {
      read.push(path);
      return bytes(10);
    },
    { count: 4, bytes: 25 },
  );
  const all = ["a.png", "b.png", "c.png", "d.png", "e.png"].map((href) =>
    load(href),
  );
  // The fifth image is past the count.
  await expect(all[4]).rejects.toThrow("shows the first 4 images");
  const done = await Promise.allSettled(all.slice(0, 4));
  // Three images hold 30 bytes, which is past 25: the fourth is not read.
  expect(done.map((result) => result.status)).toEqual([
    "fulfilled",
    "fulfilled",
    "fulfilled",
    "rejected",
  ]);
  expect(read).toEqual(["a.png", "b.png", "c.png"]);
});

test("an image that cannot be read does not stop the next one", async () => {
  const load = imageLoader(undefined, async (path) => {
    if (path === "gone.png") throw Error("not found");
    return bytes(1);
  });
  const [gone, there] = await Promise.allSettled([
    load("gone.png"),
    load("there.png"),
  ]);
  expect([gone.status, there.status]).toEqual(["rejected", "fulfilled"]);
});
