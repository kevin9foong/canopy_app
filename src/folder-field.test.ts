import { expect, test } from "vitest";
import { namesFrom, typedPath } from "./folder-field";

const at = (text: string, windows: boolean) => {
  const path = typedPath(text, windows);
  return path && [path.parent, path.word, path.separator];
};

test("a path on macOS splits at its last slash", () => {
  expect(at("/", false)).toEqual(["/", "", "/"]);
  expect(at(" ~/code/ca", false)).toEqual(["~/code/", "ca", "/"]);
  expect(at("~", false)).toEqual(["", "~", "/"]);
  // A backslash can be a part of a name.
  expect(at("/a\\b", false)).toEqual(["/", "a\\b", "/"]);
  for (const text of ["", "code/ca", "~other/a", "C:\\work"])
    expect(at(text, false)).toBeUndefined();
});

test("a path on Windows keeps the slash that the person types", () => {
  expect(at("C:\\Users\\k", true)).toEqual(["C:\\Users\\", "k", "\\"]);
  expect(at("c:/Users/k", true)).toEqual(["c:/Users/", "k", "/"]);
  expect(at("C:/Users\\k", true)).toEqual(["C:/Users\\", "k", "\\"]);
  expect(at("~\\k", true)).toEqual(["~\\", "k", "\\"]);
  expect(at("~", true)).toEqual(["", "~", "\\"]);
  expect(at("d:", true)).toEqual(["", "d:", "\\"]);
  // A look at a network path would sign in to a half-typed server.
  for (const text of ["\\\\server\\share\\", "//server/a", "\\a", "C:a\\b"])
    expect(at(text, true)).toBeUndefined();
});

test("names match without capitals, and hidden ones only when typed", () => {
  const folders = [".git", "Canopy", "cafe\u0301", "site"].map((name) => ({
    name,
    hidden: name === ".git",
  }));
  expect(namesFrom("", folders)).toEqual(["Canopy", "cafe\u0301", "site"]);
  expect(namesFrom("CAN", folders)).toEqual(["Canopy"]);
  expect(namesFrom("caf\u00e9", folders)).toEqual(["cafe\u0301"]);
  expect(namesFrom(".", folders)).toEqual([".git"]);
  expect(namesFrom("ite", folders)).toEqual([]);
});
