import { expect, test } from "vitest";
import { commonStart } from "./task-suggest";

test("Tab types as much as all of the matches have in common", () => {
  expect(commonStart(["checkout ", "cherry-pick ", "check-attr "])).toBe("che");
  expect(commonStart(["src/", "src/a "])).toBe("src/");
  expect(commonStart(["one ", "one "])).toBe("one");
  expect(commonStart(["a", "b"])).toBe("");
  expect(commonStart(["📁 a", "📂 b"])).toBe("");
});
