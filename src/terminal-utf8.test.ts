import { Terminal } from "@xterm/xterm";
import { expect, test } from "vitest";
import { TerminalUtf8 } from "./terminal-utf8";

const encoder = new TextEncoder();

test("ASCII and terminal controls pass through without copying", () => {
  const chunk = encoder.encode("\x1b[32mready\x1b[0m\r\n");
  expect(new TerminalUtf8().push(chunk)).toBe(chunk);
});

test("only the incomplete scalar waits, even one byte at a time", () => {
  const stream = new TerminalUtf8();
  for (const scalar of ["é", "\u200d", "界", "💻", "\u{10ffff}"]) {
    const bytes = encoder.encode(scalar);
    for (let i = 0; i < bytes.length; i++) {
      const output = stream.push(bytes.subarray(i, i + 1));
      expect(output).toEqual(i + 1 === bytes.length ? bytes : new Uint8Array());
    }
  }
  const text = encoder.encode("界💻");
  expect(stream.push(text.subarray(0, -1))).toEqual(text.slice(0, -4));
  expect(stream.push(new Uint8Array())).toHaveLength(0);
  expect(stream.push(text.subarray(-1))).toEqual(text.slice(-4));
});

test("a reset discards the old suffix and frames the new snapshot", () => {
  const stream = new TerminalUtf8();
  expect(stream.push(Uint8Array.of(0xe2, 0x80))).toHaveLength(0);
  expect(stream.push(Uint8Array.of(65, 0xc3), true)).toEqual(Uint8Array.of(65));
  expect(stream.push(Uint8Array.of(0xa9))).toEqual(encoder.encode("é"));
  stream.push(Uint8Array.of(0xf0, 0x90, 0x80));
  expect(stream.push(new Uint8Array(), true)).toHaveLength(0);
  expect(stream.push(Uint8Array.of(66))).toEqual(Uint8Array.of(66));
});

test("malformed bytes are released unchanged as soon as invalid", () => {
  const stream = new TerminalUtf8();
  for (const invalid of [
    [0x80],
    [0xc1],
    [0xff],
    [0xf5],
    [0xe0, 0x9f],
    [0xed, 0xa0],
    [0xf0, 0x8f],
    [0xf4, 0x90],
    [0xf1, 0x80, 0x1b],
  ]) {
    const bytes = Uint8Array.from(invalid);
    expect(stream.push(bytes.subarray(0, -1))).toHaveLength(0);
    expect(stream.push(bytes.subarray(-1))).toEqual(bytes);
  }
});

test("large snapshots retain joiners across internal xterm boundaries", async () => {
  const term = new Terminal({ cols: 32, rows: 4 });
  const stream = new TerminalUtf8();
  const text = "👩\u200d💻!";
  const frame = new Uint8Array(131066 + encoder.encode(text).length);
  frame.set(encoder.encode(text), 131066);
  try {
    stream.push(Uint8Array.of(0xe2));
    const parts = Array.from(stream.parts(frame, true));
    expect(parts.length).toBeGreaterThan(1);
    for (const data of parts) {
      expect(data.length).toBeLessThan(131072);
      await new Promise<void>((done) => term.write(data, done));
    }
    expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe(text);
    stream.push(Uint8Array.of(0xe2));
    expect([...stream.parts(new Uint8Array(), true)]).toEqual([]);
    expect(stream.push(encoder.encode("x"))).toEqual(encoder.encode("x"));
  } finally {
    term.dispose();
  }
});

test("live xterm preserves U+200D and cursor at every byte split", async () => {
  const text = "X👩\u200d💻Y";
  const bytes = encoder.encode(text);
  for (let split = 1; split < bytes.length; split++) {
    const term = new Terminal({ cols: 32, rows: 4 });
    const stream = new TerminalUtf8();
    try {
      for (const chunk of [bytes.subarray(0, split), bytes.subarray(split)]) {
        const data = stream.push(chunk);
        await new Promise<void>((done) => term.write(data, done));
      }
      const buffer = term.buffer.active;
      expect(buffer.getLine(0)?.translateToString(true), `split ${split}`).toBe(
        text,
      );
      expect([buffer.cursorX, buffer.cursorY], `split ${split}`).toEqual([
        4, 0,
      ]);
    } finally {
      term.dispose();
    }
  }
});
