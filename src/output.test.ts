import { expect, test } from "vitest";
import { unpackReply } from "./output";

// The test beside `ReplyV1::packed` in src/session.rs writes the same bytes.
const packed = [0, 40, 0, 44, 1, 1, 2, 3, 4, 104, 105, 255];

test("a frame has its numbers before its output", () => {
  const frame = {
    kind: "frame",
    reset: false,
    rows: 40,
    cols: 300,
    seq: 0x04030201,
    bytes: Uint8Array.from([104, 105, 255]),
  };
  expect(unpackReply(Uint8Array.from(packed).buffer)).toEqual(frame);
  expect(unpackReply(packed)).toEqual(frame);
  expect(unpackReply([1, ...packed.slice(1)])).toEqual({
    ...frame,
    reset: true,
  });
});

test("a frame with no output and the end of a session", () => {
  expect(unpackReply(packed.slice(0, 9))).toMatchObject({
    kind: "frame",
    bytes: new Uint8Array(),
  });
  expect(unpackReply([2])).toEqual({ kind: "ended" });
});
