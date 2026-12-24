import { expect, test } from "vitest";
import { dropText } from "./drop-paths";

test("macOS escapes each character that a shell reads as more than itself", () => {
  expect(dropText(["/Users/me/shot.png"], "mac")).toBe("/Users/me/shot.png ");
  expect(dropText(["/tmp/My Shots/a b (1).png"], "mac")).toBe(
    "/tmp/My\\ Shots/a\\ b\\ \\(1\\).png ",
  );
  expect(dropText(['/tmp/it\'s $HOME; `id` & "x" *?.md'], "mac")).toBe(
    '/tmp/it\\\'s\\ \\$HOME\\;\\ \\`id\\`\\ \\&\\ \\"x\\"\\ \\*\\?.md ',
  );
  expect(dropText(["/tmp/日本語 ñ 🚀.txt"], "mac")).toBe(
    "/tmp/日本語\\ ñ\\ 🚀.txt ",
  );
});

test("several files become several words", () => {
  expect(dropText(["/a/one", "/a/two three"], "mac")).toBe(
    "/a/one /a/two\\ three ",
  );
  expect(dropText([], "mac")).toBe("");
});

test("Windows quotes a path that has a space", () => {
  expect(dropText(["C:\\Users\\me\\a.png"], "other")).toBe(
    "C:\\Users\\me\\a.png ",
  );
  expect(dropText(["C:\\Users\\me\\My Docs\\a b.png"], "other")).toBe(
    '"C:\\Users\\me\\My Docs\\a b.png" ',
  );
});
