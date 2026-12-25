import { expect, it } from "vitest";
import type { ImageAddon } from "@xterm/addon-image";
import { unsizedImages } from "./unsized-images";

// A handler that records what the add-on's handler would get.
function parts(limit?: number) {
  const calls: string[] = [];
  const handler = {
    start: () => void calls.push("start"),
    put(data: Uint32Array, start: number, end: number) {
      const text = String.fromCharCode(...data.subarray(start, end));
      if (calls.at(-1)?.startsWith("put ")) calls[calls.length - 1] += text;
      else calls.push("put " + text);
    },
    end: (success: boolean) => (calls.push("end " + success), true),
  };
  const addon = {
    _handlers: new Map([["iip", handler]]),
    _opts: limit ? { iipSizeLimit: limit } : undefined,
  };
  // The sequence as the terminal gives it, in pieces of a few characters.
  const feed = (text: string, piece = text.length, success = true) => {
    const codes = Uint32Array.from(text, (char) => char.charCodeAt(0));
    handler.start();
    for (let at = 0; at < codes.length; at += piece)
      handler.put(codes, at, Math.min(at + piece, codes.length));
    return handler.end(success);
  };
  return { addon: addon as unknown as ImageAddon, handler, calls, feed };
}

it("adds the size of the file to an inline picture without one", () => {
  for (const piece of [1, 3, 7, 100]) {
    const { addon, calls, feed } = parts();
    expect(unsizedImages(addon)).toBe(true);
    // Four characters hold three bytes.
    expect(feed("File=inline=1:QUJD", piece)).toBe(true);
    expect(calls).toEqual([
      "start",
      "put File=size=3;inline=1:QUJD",
      "end true",
    ]);
    // Padding and line ends hold none, and the add-on gets them as sent.
    calls.length = 0;
    feed("File=inline=1;width=4:QUI=\n", piece);
    expect(calls[1]).toBe("put File=size=2;inline=1;width=4:QUI=\n");
    calls.length = 0;
    feed("File=inline=1:QQ==", piece);
    expect(calls[1]).toBe("put File=size=1;inline=1:QQ==");
    calls.length = 0;
    feed("File=inline=1:QUJD\nREVG\n", piece);
    expect(calls[1]).toBe("put File=size=6;inline=1:QUJD\nREVG\n");
    // A header that ends with a semicolon, and a name that ends in "size".
    calls.length = 0;
    feed("File=inline=1;:QUJD", piece);
    expect(calls[1]).toBe("put File=size=3;inline=1;:QUJD");
    calls.length = 0;
    feed("File=name=cGFnZXNpemU;inline=1:QUJD", piece);
    expect(calls[1]).toBe("put File=size=3;name=cGFnZXNpemU;inline=1:QUJD");
  }
});

it("gives the add-on every other sequence as it came", () => {
  const sequences = [
    "File=inline=1;size=3:QUJD",
    "File=size=3;inline=1:QUJD",
    "SetMark",
    "CurrentDir=/tmp",
    "Other=inline=1:QUJD",
    "File=inline=1",
    "",
    // A header longer than the add-on reads.
    "File=name=" + "a".repeat(1100) + ":QUJD",
  ];
  for (const piece of [1, 5, 2000])
    for (const text of sequences) {
      const { addon, calls, feed } = parts();
      unsizedImages(addon);
      feed(text, piece);
      expect(calls, text).toEqual(
        text ? ["start", "put " + text, "end true"] : ["start", "end true"],
      );
    }
});

it("holds nothing of a sequence that has a size", () => {
  const { addon, handler, feed } = parts();
  const pieces: number[] = [];
  const put = handler.put;
  handler.put = (data, start, end) => {
    pieces.push(end - start);
    put(data, start, end);
  };
  unsizedImages(addon);
  feed("File=inline=1;size=9:" + "QUJD".repeat(3), 4);
  // The header in one piece when its end is known, then the data in the
  // pieces that the terminal gives.
  expect(pieces).toEqual([20, 4, 4, 4, 1]);
});

it("drops a picture that is larger than the add-on takes", () => {
  // A limit of 6 bytes is 8 characters.
  const { addon, calls, feed } = parts(6);
  unsizedImages(addon);
  feed("File=inline=1:QUJDREVG", 3);
  expect(calls).toEqual([
    "start",
    "put File=size=6;inline=1:QUJDREVG",
    "end true",
  ]);
  calls.length = 0;
  feed("File=inline=1:QUJDREVGR0hJ", 3);
  expect(calls).toEqual(["start", "end false"]);
  // The next picture is not held back by it.
  calls.length = 0;
  feed("File=inline=1:QUJD");
  expect(calls).toEqual(["start", "put File=size=3;inline=1:QUJD", "end true"]);
});

it("gives up a picture with no data", () => {
  const { addon, calls, feed } = parts();
  unsizedImages(addon);
  feed("File=inline=1:");
  expect(calls).toEqual(["start", "end true"]);
});

it("gives up a picture whose sequence is cut short", () => {
  const { addon, calls, feed } = parts();
  unsizedImages(addon);
  feed("File=inline=1:QUJD", 4, false);
  expect(calls).toEqual(["start", "end false"]);
});

it("leaves an add-on alone that keeps its handler elsewhere", () => {
  const none = { _handlers: new Map() } as unknown as ImageAddon;
  expect(unsizedImages(none)).toBe(false);
  expect(unsizedImages({} as ImageAddon)).toBe(false);
});
