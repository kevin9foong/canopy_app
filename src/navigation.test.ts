import { expect, test } from "vitest";
import { findName } from "./navigation";

const names = ["claude", "npm run dev", "api claude", "Café", "run"];

test("letters lead to the start of a name, of a word, or to any part", () => {
  expect(findName(names, "npm", 0)).toBe(1);
  expect(findName(names, "run", 0)).toBe(4);
  expect(findName(names, "dev", 0)).toBe(1);
  expect(findName(names, "aude", 0)).toBe(0);
  expect(findName(names, "CAFE\u0301", 0)).toBe(3);
  expect(findName(names, "zsh", 0)).toBe(-1);
});

test("one letter goes on to the next name, and more letters stay", () => {
  expect(findName(names, "c", 0)).toBe(3);
  expect(findName(names, "cc", 3)).toBe(0);
  expect(findName(names, "cl", 0)).toBe(0);
  // A letter that is left when the others are taken back stays too.
  expect(findName(names, "c", 0, true)).toBe(0);
  // Nothing has the keyboard yet.
  expect(findName(names, "c", -1)).toBe(0);
});
