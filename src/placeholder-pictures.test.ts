import { expect, it } from "vitest";
import {
  graphicsReader,
  tileOf as tile,
  withoutPictures,
  type Command,
  type Tile,
} from "./placeholder-pictures";

const bytes = (text: string) => new TextEncoder().encode(text);
const cell = "\u{10EEEE}";

function read(...writes: string[]) {
  const found: [string, string][] = [];
  const reader = graphicsReader(({ keys, data }: Command) =>
    found.push([[...keys].map((pair) => pair.join("=")).join(), data]),
  );
  const text = writes
    .map((write) => new TextDecoder().decode(reader.push(bytes(write))))
    .join("");
  return { found, text, reader };
}

it("finds each graphics command, however the output is split", () => {
  const output =
    "a\x1b[1mb\x1b_Ga=T,U=1,i=7;QUJD\x1b\\c\x1b]0;title\x07\x1b_Ga=d,d=I,i=7\x1b\\d";
  const expected = [
    ["a=T,U=1,i=7", "QUJD"],
    ["a=d,d=I,i=7", ""],
  ];
  for (let at = 0; at <= output.length; at++) {
    const { found, text } = read(output.slice(0, at), output.slice(at));
    expect(found).toEqual(expected);
    // The terminal gets all of it, and skips the commands itself.
    expect(text).toBe(output);
  }
});

it("takes no command that is cut short or is for something else", () => {
  expect(
    read(
      "\x1b_Ga=T;QUJD\x1b[0m",
      "\x1b_other\x1b\\",
      "\x1bP_Ga=T\x1b\\",
      "_Ga=T;x\x1b\\",
    ).found,
  ).toEqual([]);
  const { found, reader } = read("\x1b_Ga=T;QUJD");
  reader.reset();
  reader.push(bytes("\x1b\\\x1b_Ga=p\x1b\\"));
  expect(found).toEqual([["a=p", ""]]);
});

it("gives the terminal a space for each cell and changes nothing else", () => {
  const row = cell + "\u0305\u0305" + cell + "\u0305\u030d";
  const { text } = read(`│ ${row}│e\u0305 ô`);
  expect(text).not.toContain(cell);
  expect(withoutPictures(text)).toBe("│   │e\u0305 ô");
  // A mark that comes in the next write stays with its cell.
  const split = read(cell, "\u0305\u0305" + cell + "\u0305", "\u030d").text;
  expect(split).toBe(read(row).text);
  // Other characters that start with the same byte, and other spaces.
  const other = "\u{10FFFF}\u{100000}\u00a0x\u0305";
  expect(read(other).text).toBe(other);
  expect(withoutPictures(other)).toBe(other);
});

it("reads the place of a cell from its marks, or from the cell before it", () => {
  const at = (row: number, column: number, id = 0x102030) => ({
    id,
    row,
    column,
  });
  const tileOf = (chars: string, ...rest: [number, Tile?]) =>
    tile(read(chars).text, ...rest);
  // The first, second and last mark of the list of kitty.
  expect(tileOf(cell + "\u0305\u030d", 0x102030)).toEqual(at(0, 1));
  expect(tileOf(cell + "\u{1D244}\u0305", 0x102030)).toEqual(at(296, 0));
  // The third mark is the high byte of the number.
  expect(tileOf(cell + "\u0305\u0305\u030e", 0x102030)).toEqual(
    at(0, 0, 0x02102030),
  );
  expect(tileOf(cell, 0x102030)).toEqual(at(0, 0));
  expect(tileOf(cell, 0x102030, at(3, 4))).toEqual(at(3, 5));
  expect(tileOf(cell + "\u030d", 0x102030, at(1, 4))).toEqual(at(1, 5));
  expect(tileOf(cell + "\u030d", 0x102030, at(3, 4))).toEqual(at(1, 0));
  expect(tileOf(cell, 0x102030, at(3, 4, 9))).toEqual(at(0, 0));
  expect(tileOf("x", 0x102030, at(3, 4))).toBeUndefined();
  expect(tileOf("", 0x102030)).toBeUndefined();
});
