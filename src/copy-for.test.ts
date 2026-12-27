import { expect, test } from "vitest";
import { notionMarkdown, slackHtml } from "./copy-for";

test("Slack gets the formatting that its message box has", () => {
  expect(
    slackHtml(
      "# Plan\n\n**bold** _it_ ~~old~~ `a < b` [docs](https://example.com)  \nnext\n\n> quoted\n> on\n\n***\n\n```sh\nnpm test\n```\n",
    ),
  ).toBe(
    "<p><strong>Plan</strong></p>" +
      "<p><strong>bold</strong> <em>it</em> <del>old</del> <code>a &lt; b</code> " +
      '<a href="https://example.com">docs</a><br>next</p>' +
      "<blockquote><p>quoted on</p></blockquote>" +
      "<p>———</p>" +
      "<pre>npm test</pre>",
  );
});

test("Slack gets nested lists, their start and their task boxes", () => {
  expect(slackHtml("3. one\n4. two\n   - deep\n     - deeper\n")).toBe(
    '<ol start="3"><li>one</li><li>two<ul><li>deep<ul><li>deeper</li></ul></li></ul></li></ol>',
  );
  expect(slackHtml("- [x] done\n\n- [ ] open\n\n  more\n")).toBe(
    "<ul><li>☑ done</li><li>☐ open<br>more</li></ul>",
  );
});

test("Slack gets a table as padded columns that keep their alignment", () => {
  expect(
    slackHtml(
      "| Step | Risk | Owner |\n| :--- | ---: | :---: |\n| `migrate` | low | **A&amp;B** |\n| 2 | medium | x |\n",
    ),
  ).toBe(
    "<pre>Step    |   Risk | Owner\n" +
      "--------|--------|------\n" +
      "migrate |    low |  A&amp;B\n" +
      "2       | medium |   x</pre>",
  );
});

test("Slack links only web and mail addresses", () => {
  expect(slackHtml("<a@example.com> www.example.com")).toBe(
    '<p><a href="mailto:a@example.com">a@example.com</a> <a href="http://www.example.com">www.example.com</a></p>',
  );
  for (const href of [
    "javascript:alert(1)",
    "javascript&#58;alert(1)",
    "&#106;avascript:alert(1)",
    "&#9;vbscript:x",
    "data&#x3a;text/html,x",
    "file:///etc/passwd",
    "src/main.rs",
  ]) {
    expect(slackHtml(`[text](${href})`)).toBe("<p>text</p>");
    expect(slackHtml(`![alt](${href})`)).toBe("<p>alt</p>");
  }
  expect(slackHtml("[a](https://example.com/?a=1&amp;b=2)")).toBe(
    '<p><a href="https://example.com/?a=1&amp;b=2">a</a></p>',
  );
});

test("an image is a link with its alt text, and no link holds a link", () => {
  expect(slackHtml("![chart](https://example.com/c.png)")).toBe(
    '<p><a href="https://example.com/c.png">chart</a></p>',
  );
  expect(
    slackHtml("[![npm](https://example.com/n.svg)](https://example.com/p)"),
  ).toBe('<p><a href="https://example.com/p">npm</a></p>');
});

test("nothing in the source becomes a tag or an attribute", () => {
  const hostile = [
    "<script>alert(1)</script>",
    "text <img src=x onerror=alert(1)> more",
    "# <script>x</script>",
    '[q](https://example.com/"onmouseover="alert(1))',
    "[t](https://example.com/'><script>)",
    '![<b onload="x">](https://example.com/i.png)',
    "![<i>](nowhere)",
    "`</code><script>`",
    "| <script> | `<b>` |\n| - | - |\n| </pre><img src=x> | [<u>](x) |",
    "```</pre><script>\n</pre><script>\n```",
    "---\nname: </pre><script>\n---\n",
    "- <script>\n- [ ] <iframe>",
    "> <script>",
    "flowchart LR\n  A[</pre><script>] --> B",
    "┌─ </pre><script> ─┐",
    ">".repeat(100) + " <script>",
  ];
  const tags =
    /^<\/?(p|strong|em|del|code|pre|a|blockquote|ul|ol|li|br)( href="[^"<>]*"| start="\d+")?>$/;
  for (const source of hostile) {
    const html = slackHtml(source);
    for (const tag of html.match(/<[^>]*>?/g) ?? []) expect(tag).toMatch(tags);
  }
  expect(slackHtml("<script>alert(1)</script>")).toBe(
    "<pre>&lt;script&gt;alert(1)&lt;/script&gt;</pre>",
  );
  expect(slackHtml('[q](https://example.com/"x)')).toBe(
    '<p><a href="https://example.com/&quot;x">q</a></p>',
  );
});

test("front matter, diagrams and drawn boxes are code", () => {
  const source =
    "---\nname: deploy\n---\n\nflowchart LR\n  A --> B\n\n┌───┐\n│ a │\n└───┘\n";
  expect(slackHtml(source)).toBe(
    "<pre>name: deploy</pre><pre>flowchart LR\n  A --&gt; B</pre><pre>┌───┐\n│ a │\n└───┘</pre>",
  );
  expect(notionMarkdown(source)).toBe(
    "```yaml\nname: deploy\n```\n\n```mermaid\nflowchart LR\n  A --> B\n```\n\n```\n┌───┐\n│ a │\n└───┘\n```\n",
  );
});

test("Notion gets other Markdown as it was written", () => {
  const source =
    "# Plan\n\n- [x] a\n  - b\n\n1. c\n\n| A | B |\n|:-|-:|\n| 1 | 2 |\n\n> q\n\n[r][1] <b>raw</b>  \nAT&amp;T\n\n[1]: https://example.com\n\n````md\n```mermaid\ngraph LR\n```\n````\n\n<div>\n</div>\n\n---\n";
  expect(notionMarkdown(source)).toBe(source);
});

test("a fence that the copy adds is longer than the backticks inside", () => {
  expect(notionMarkdown("│ use ```` here\n\nafter\n")).toBe(
    "`````\n│ use ```` here\n`````\n\nafter\n",
  );
  expect(notionMarkdown("---\nrun: ```sh\n---\nText")).toBe(
    "````yaml\nrun: ```sh\n````\n\nText",
  );
});

test("text that is too deep is copied as it was written", () => {
  const source = ">".repeat(1000) + " <b>";
  expect(notionMarkdown(source)).toBe(source);
  expect(slackHtml(source)).toBe(`<pre>${"&gt;".repeat(1000)} &lt;b&gt;</pre>`);
});
