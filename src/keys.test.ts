import { expect, test } from "vitest";
import { defaultFontSize, shortcut } from "./keys";

const ctrl = { ctrlKey: true, shiftKey: false, altKey: false, metaKey: false };

test("reserve shifted clipboard shortcuts and leave shell input alone", () => {
  for (const key of ["c", "v", "Tab", "Enter"])
    expect(shortcut({ ...ctrl, key }, 14)).toBeUndefined();
  const shifted = { ...ctrl, shiftKey: true };
  expect(shortcut({ ...shifted, key: "C" }, 14)).toBe("copy");
  expect(shortcut({ ...shifted, key: "v" }, 14)).toBe("paste");
  expect(shortcut({ ...shifted, key: "C", altKey: true }, 14)).toBeUndefined();
  expect(shortcut({ ...shifted, key: "V", metaKey: true }, 14)).toBeUndefined();
});

test("zoom in single steps within bounds and reset", () => {
  expect(shortcut({ ...ctrl, key: "=" }, 14)).toBe(15);
  expect(shortcut({ ...ctrl, key: "+", shiftKey: true }, 32)).toBe(32);
  expect(shortcut({ ...ctrl, key: "-" }, 15)).toBe(14);
  expect(shortcut({ ...ctrl, key: "-" }, 8)).toBe(8);
  expect(shortcut({ ...ctrl, key: "0" }, 22)).toBe(defaultFontSize);
  expect(shortcut({ ...ctrl, key: "=", ctrlKey: false }, 14)).toBeUndefined();
});
