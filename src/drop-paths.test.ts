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

test("Windows quotes a name that could end the command or start another", () => {
  for (const name of ["a;calc.exe;.png", "a&b.png", "(1).png", "50%.png"])
    expect(dropText(["C:\\tmp\\" + name], "other")).toBe(`"C:\\tmp\\${name}" `);
  expect(dropText(["C:\\tmp\\日本語-1_a.png"], "other")).toBe(
    "C:\\tmp\\日本語-1_a.png ",
  );
  // The wide space of Japanese text and a no-break space are spaces.
  for (const name of ["資料\u3000最終.md", "a\u00a0b.md"])
    expect(dropText(["C:\\docs\\" + name], "other")).toBe(
      `"C:\\docs\\${name}" `,
    );
});

test("Windows quotes a path that has a space", () => {
  expect(dropText(["C:\\Users\\me\\a.png"], "other")).toBe(
    "C:\\Users\\me\\a.png ",
  );
  expect(dropText(["C:\\Users\\me\\My Docs\\a b.png"], "other")).toBe(
    '"C:\\Users\\me\\My Docs\\a b.png" ',
  );
});
