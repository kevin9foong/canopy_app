import { expect, test } from "vitest";
import { decode, frontMatter } from "./markdown";

test("character references read as characters", () => {
  expect(decode("AT&amp;T &lt;b&gt; &quot;x&quot; &#169; &#x1F680;")).toBe(
    'AT&T <b> "x" © 🚀',
  );
});

test("unknown or impossible references stay as written", () => {
  expect(decode("&bogus; &#0; &#x110000; a & b")).toBe(
    "&bogus; &#0; &#x110000; a & b",
  );
});

test("front matter is told apart from the document", () => {
  expect(
    frontMatter("---\nname: deploy\ntags:\n- a\n---\n\n# Deploy\n"),
  ).toEqual(["name: deploy\ntags:\n- a", "\n# Deploy\n"]);
  expect(frontMatter('---\r\n# note\r\n"date made": 1\r\n---\r\nText')).toEqual(
    ['# note\n"date made": 1', "Text"],
  );
  expect(frontMatter("---\ndescription: >\n  Two\n\n  parts\n---")).toEqual([
    "description: >\n  Two\n\n  parts",
    "",
  ]);
});

test("a rule at the start of a document is not front matter", () => {
  for (const source of [
    "---\n\nNote: all passed.\n\n---\n\nText",
    "---\nAll passed.\n---\nText",
    "---\nname: deploy\nAll passed.\n---\nText",
    "---\nname: deploy\n\nText",
    "# Title\n\n---\nname: deploy\n---\n",
    "---\n# Title\n---\n",
    "---\n---\n",
    // A label of two words over a list, between two rules.
    "---\nKey points:\n- first\n- second: detail\n---\nMore",
  ])
    expect(frontMatter(source)).toEqual(["", source]);
});
