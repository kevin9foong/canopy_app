import { expect, test } from "vitest";
import { cursorKey, defaultFontSize, macTextKey, resizeFont } from "./keys";

test("zoom in single steps within bounds and reset", () => {
  expect(resizeFont("terminal.font-bigger", 14)).toBe(15);
  expect(resizeFont("terminal.font-bigger", 32)).toBe(32);
  expect(resizeFont("terminal.font-smaller", 15)).toBe(14);
  expect(resizeFont("terminal.font-smaller", 8)).toBe(8);
  expect(resizeFont("terminal.font-reset", 22)).toBe(defaultFontSize);
});

test("Cmd with an arrow or Backspace edits the line as macOS apps do", () => {
  const cmd = { metaKey: true, ctrlKey: false, altKey: false, shiftKey: false };
  expect(macTextKey({ ...cmd, key: "ArrowLeft" })).toBe("\x01");
  expect(macTextKey({ ...cmd, key: "ArrowRight" })).toBe("\x05");
  expect(macTextKey({ ...cmd, key: "Backspace" })).toBe("\x15");
  expect(macTextKey({ ...cmd, key: "ArrowUp" })).toBeUndefined();
  expect(macTextKey({ ...cmd, key: "a" })).toBeUndefined();
  for (const extra of ["ctrlKey", "altKey", "shiftKey"])
    expect(
      macTextKey({ ...cmd, [extra]: true, key: "ArrowLeft" }),
    ).toBeUndefined();
  expect(
    macTextKey({ ...cmd, metaKey: false, key: "ArrowLeft" }),
  ).toBeUndefined();
});

test("Option edits by word and Shift+Enter adds a line, each with no other modifier", () => {
  const none = {
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
  };
  const option = { ...none, altKey: true };
  expect(macTextKey({ ...option, key: "ArrowLeft" })).toBe("\x1bb");
  expect(macTextKey({ ...option, key: "ArrowRight" })).toBe("\x1bf");
  expect(macTextKey({ ...option, key: "Delete" })).toBe("\x1bd");
  expect(macTextKey({ ...option, key: "ArrowUp" })).toBeUndefined();
  expect(macTextKey({ ...none, shiftKey: true, key: "Enter" })).toBe("\n");
  expect(macTextKey({ ...none, key: "Enter" })).toBeUndefined();
  for (const extra of ["ctrlKey", "metaKey"]) {
    expect(
      macTextKey({ ...option, [extra]: true, key: "ArrowLeft" }),
    ).toBeUndefined();
    expect(
      macTextKey({ ...none, shiftKey: true, [extra]: true, key: "Enter" }),
    ).toBeUndefined();
  }
});

test("only a plain cursor key has a form for application cursor keys", () => {
  for (const key of "ABCDHF") {
    expect(cursorKey("\x1b[" + key, true)).toBe("\x1bO" + key);
    expect(cursorKey("\x1b[" + key, false)).toBe("\x1b[" + key);
  }
  for (const data of ["\x1b[1;2A", "\x1b[3~", "\x1b[Z", "[A", "a"])
    expect(cursorKey(data, true)).toBe(data);
});
