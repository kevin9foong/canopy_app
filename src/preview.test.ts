import { expect, test } from "vitest";
import { fileText } from "./preview";

const units = (text: string, little: boolean) => {
  const view = new DataView(new ArrayBuffer(text.length * 2));
  [...text].forEach((unit, at) =>
    view.setUint16(at * 2, unit.charCodeAt(0), little),
  );
  return view.buffer;
};

test("a file reads as text in the encoding of its byte-order mark", () => {
  const text = "# Gr\u00fc\u00dfe\r\n";
  expect(fileText(units("\ufeff" + text, true))).toBe(text);
  expect(fileText(units("\ufeff" + text, false))).toBe(text);
  expect(fileText(new TextEncoder().encode("\ufeff" + text).buffer)).toBe(text);
  expect(fileText(new TextEncoder().encode(text).buffer)).toBe(text);
  expect(fileText(new ArrayBuffer(0))).toBe("");
});
