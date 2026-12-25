import { expect, it } from "vitest";
import type { ImageAddon } from "@xterm/addon-image";
import { multipartImages } from "./multipart-images";

// An add-on that records each sequence that its handler gets to the end.
function pane(limit?: number) {
  const got: string[] = [];
  let text = "";
  const handler = {
    start: () => void (text = ""),
    put(data: Uint32Array, start: number, end: number) {
      for (let at = start; at < end; at++)
        text += String.fromCharCode(data[at]);
    },
    end: (success: boolean) => (success && got.push(text), true),
    reset: () => {},
  };
  const addon = {
    _handlers: new Map([["iip", handler]]),
    _opts: limit ? { iipSizeLimit: limit } : undefined,
  } as unknown as ImageAddon;
  expect(multipartImages(addon)).toBe(true);
  // One sequence as the terminal gives it, in pieces of a few characters.
  const send = (text: string, piece = text.length, success = true) => {
    const codes = Uint32Array.from(text, (char) => char.charCodeAt(0));
    handler.start();
    for (let at = 0; at < codes.length; at += piece)
      handler.put(codes, at, Math.min(at + piece, codes.length));
    return handler.end(success);
  };
  return { got, send, reset: () => handler.reset() };
}

it("gives the add-on a picture in parts as one sequence", () => {
  for (const piece of [1, 2, 5, 9, 14, 100]) {
    const { got, send } = pane();
    send("MultipartFile=inline=1;size=6;width=4;name=YQ==", piece);
    send("FilePart=QUJD", piece);
    // A shell can say where it is in the middle of a picture.
    send("CurrentDir=/tmp", piece);
    send("FilePart=REVG", piece);
    expect(got).toEqual(["CurrentDir=/tmp"]);
    expect(send("FileEnd", piece)).toBe(true);
    expect(got[1]).toBe("File=inline=1;size=6;width=4;name=YQ==:QUJDREVG");
    expect(got.length).toBe(2);
  }
});

it("gives the add-on every other sequence as it came", () => {
  for (const piece of [1, 5, 100])
    for (const text of [
      "File=inline=1;size=3:QUJD",
      "File=inline=1:QUJD",
      "FileEnds",
      "FileParts=QUJD",
      "MultipartFiles=inline=1",
      "SetMark",
      "",
    ]) {
      const { got, send } = pane();
      send(text, piece);
      expect(got).toEqual([text]);
    }
});

it("drops parts that no picture began, and a picture that never ends", () => {
  const { got, send } = pane();
  send("FilePart=QUJD");
  send("FileEnd");
  send("MultipartFile=inline=1;name=b25l");
  send("FilePart=QUJD");
  send("MultipartFile=inline=1;name=dHdv");
  send("FilePart=REVG");
  send("FileEnd");
  // The end of a picture ends it once.
  send("FilePart=R0hJ");
  send("FileEnd");
  expect(got).toEqual(["File=inline=1;name=dHdv:REVG"]);
});

it("drops a picture that is cut short or reset", () => {
  const { got, send, reset } = pane();
  send("MultipartFile=inline=1", 100, false);
  send("FilePart=QUJD");
  send("FileEnd");
  send("MultipartFile=inline=1");
  send("FilePart=QUJD", 100, false);
  send("FilePart=REVG");
  send("FileEnd");
  send("MultipartFile=inline=1");
  send("FilePart=QUJD");
  reset();
  send("FilePart=REVG");
  send("FileEnd");
  expect(got).toEqual([]);
});

it("holds no more of a picture than the add-on takes", () => {
  const { got, send } = pane(30_000);
  const parts = (count: number) => {
    send("MultipartFile=inline=1");
    for (let at = 0; at < count; at++) send("FilePart=" + "QUJD".repeat(50));
    send("FileEnd");
  };
  // 200 characters hold 150 bytes.
  parts(200);
  expect(got).toEqual(["File=inline=1:" + "QUJD".repeat(10_000)]);
  got.length = 0;
  parts(1000);
  expect(got).toEqual([]);
  // The next picture is not held back by it.
  parts(1);
  expect(got).toEqual(["File=inline=1:" + "QUJD".repeat(50)]);
});

it("keeps the parts of two panes apart", () => {
  const [one, two] = [pane(), pane()];
  one.send("MultipartFile=inline=1;width=1");
  two.send("MultipartFile=inline=1;width=2");
  one.send("FilePart=QUJD");
  two.send("FilePart=REVG");
  one.send("FileEnd");
  two.send("FileEnd");
  expect(one.got).toEqual(["File=inline=1;width=1:QUJD"]);
  expect(two.got).toEqual(["File=inline=1;width=2:REVG"]);
});

it("leaves an add-on alone that keeps its handler elsewhere", () => {
  expect(multipartImages({} as ImageAddon)).toBe(false);
});

it("drops a picture that holds a character outside its alphabet", () => {
  // The picture is kept as bytes. A character that takes more than one
  // would come out as another letter, and so as another picture.
  const { got, send } = pane();
  send("MultipartFile=inline=1;size=3;name=YQ==");
  send("FilePart=QU\u0141JD");
  send("FileEnd");
  expect(got).toEqual([]);
});
