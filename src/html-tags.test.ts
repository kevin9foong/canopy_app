import { lexer, type Tokens } from "marked";
import { expect, test } from "vitest";
import { withTags } from "./html-tags";

// The tokens in short: the type of each, with what is in it.
const short = (tokens: Tokens.Generic[]): unknown[] =>
  tokens
    .filter(({ type }) => type !== "space")
    .map(({ type, raw, tag, href, kind, depth, items, text, tokens }) => {
      if (type === "br") return type;
      if (type === "image") return `image ${href} (${text})`;
      const inner = tokens ?? items;
      const about = type === "link" ? href : (kind ?? depth);
      const name = type === "tag" ? tag : type;
      return inner
        ? [about ? `${name} ${about}` : name, ...short(inner)]
        : (text ?? raw);
    });
const read = (source: string) => short(withTags(lexer(source, { gfm: true })));

test("an image tag is an image with its address, words and size", () => {
  expect(read('<img src="a.png" alt="A chart">')).toEqual([
    ["paragraph", "image a.png (A chart)"],
  ]);
  const [{ tokens }] = withTags(
    lexer("See <IMG width='40px' height=\"9\" src=b.svg /> here"),
  );
  expect(tokens![1]).toMatchObject({ href: "b.svg", width: 40, height: 9 });
  // The address in the words of another attribute is no address.
  expect(read(`x <img alt=' src="a.png"' src="b.png">`)).toEqual([
    ["paragraph", "x ", `image b.png ( src="a.png")`],
  ]);
  const picture =
    '<picture>\n<source srcset="dark.png">\n<img src="light.png">\n</picture>';
  expect(read(picture)).toEqual([
    ["paragraph", ["text", "image light.png ()"]],
  ]);
});

test("tags around words are the parts of Markdown", () => {
  expect(read("Press <kbd>Ctrl</kbd>+<kbd>*C*</kbd><br>now")).toEqual([
    [
      "paragraph",
      "Press ",
      ["kbd", "Ctrl"],
      "+",
      ["kbd", ["em", "C"]],
      "br",
      "now",
    ],
  ]);
  expect(read('**A <a href="b.md">link</a>**')).toEqual([
    ["paragraph", ["strong", "A ", ["link b.md", "link"]]],
  ]);
  expect(read("| a |\n| --- |\n| <b>c</b> |")).toHaveLength(1);
});

test("tags around lines leave their words, with Markdown between them", () => {
  expect(
    read(
      '<h2 align="center">The __init__ file</h2>\n\n<details>\n<summary>More</summary>\n\n- one\n\n</details>',
    ),
  ).toEqual([
    ["heading 2", "The __init__ file"],
    ["paragraph", ["strong", "More"]],
    ["list", ["list_item", ["text", "one"]]],
  ]);
});

test("a quote with a mark is an alert", () => {
  expect(read("> [!WARNING]\n> Not **now**.\n>\n> Later.")).toEqual([
    [
      "blockquote warning",
      ["paragraph", ["strong", "Warning"]],
      ["paragraph", "Not ", ["strong", "now"], "."],
      ["paragraph", "Later."],
    ],
  ]);
  expect(read("> [!OTHER]\n> Text")).toEqual([
    ["blockquote", ["paragraph", "[!OTHER]\nText"]],
  ]);
});

test("words about HTML and every other tag stay as they are", () => {
  for (const source of [
    "<script>\nalert(1)\n</script>",
    "<style>\np { color: red }\n</style>",
    '<iframe src="https://example.com"></iframe>',
    "<details>",
    "<div>\n<script>x</script>\n</div>",
    "<!-- a note -->",
    "<p>\n<custom-tag>x</custom-tag>\n</p>",
    '<svg onload="alert(1)">\n</svg>',
    "<img>",
  ])
    expect(read(source).flat(3).join(""), source).toContain(source);
  expect(read("Put a <div> in <b>")).toEqual([
    ["paragraph", "Put a ", "<div>", " in ", "<b>"],
  ]);
  expect(read("x <b>one <i>two</b> three</i>")).toEqual([
    ["paragraph", "x ", ["strong", "one ", "<i>", "two"], " three", "</i>"],
  ]);
});

// A slow search through these would take minutes, and the test has seconds.
test("a long or odd source is read at once", () => {
  for (const source of [
    "<b>".repeat(20_000) + "</i>".repeat(20_000),
    '<p>\n<img alt="'.repeat(10_000),
    "<div>\n\n".repeat(5_000),
  ])
    expect(read(source)).not.toHaveLength(0);
});

test("a tag with the name of a part of every object stays text", () => {
  expect(read("Use <constructor>it</constructor> here")).toEqual([
    ["paragraph", "Use ", "<constructor>", "it", "</constructor>", " here"],
  ]);
});
