import { expect, test } from "vitest";
import { defaultFontSize, macTextKey, resizeFont } from "./keys";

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
