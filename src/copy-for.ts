import type { Token, Tokens } from "marked";
import { decode, drawn, parse } from "./markdown";
import { fenceDiagrams } from "./preview-text";

/** A code block whose fence no run of backticks in the text can close. */
export function fenced(text: string, info: string): string {
  const runs = text.match(/`+/g) ?? [];
  const fence = "`".repeat(
    runs.reduce((length, run) => Math.max(length, run.length + 1), 3),
  );
  return `${fence}${info}\n${text}\n${fence}`;
}

/** Markdown that Notion turns into blocks when it is pasted. */
export function notionMarkdown(source: string): string {
  try {
    const { matter, tokens } = parse(fenceDiagrams(source, "mermaid"));
    const body = tokens
      .map((token) => {
        if (token.type !== "paragraph" || !drawn.test(token.raw))
          return token.raw;
        const text = token.raw.replace(/\n+$/, "");
        return fenced(text, "") + token.raw.slice(text.length);
      })
      .join("");
    // Without a fence, Notion reads front matter as a rule and a heading.
    return matter
      ? `${fenced(matter, "yaml")}\n\n${body.replace(/^\n+/, "")}`
      : body;
  } catch {
    return source;
  }
}

/** HTML for the message box of Slack, which has no headings and no tables. */
export function slackHtml(source: string): string {
  // The source is not trusted: all of it that reaches the HTML goes through
  // escape.
  try {
    const { matter, tokens } = parse(fenceDiagrams(source, "mermaid"));
    return (matter ? pre(matter) : "") + blocks(tokens);
  } catch {
    return pre(source);
  }
}

const entities: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
const escape = (text: string) =>
  text.replace(/[&<>"']/g, (mark) => entities[mark]);

// HTML drops a line break that directly follows the tag.
const pre = (text: string) =>
  `<pre>${text.startsWith("\n") ? "\n" : ""}${escape(text)}</pre>`;

const paragraph = (html: string) => `<p>${html}</p>`;

const linkable = /^(?:https?:\/\/|mailto:)/i;
const link = (href: string, html: string) =>
  `<a href="${escape(href)}">${html}</a>`;

const box = (checked: boolean | undefined) => (checked ? "☑ " : "☐ ");

const blocks = (tokens: Token[]): string =>
  tokens.map((token) => block(token as Tokens.Generic)).join("");

function block(token: Tokens.Generic): string {
  switch (token.type) {
    case "heading":
      return paragraph(`<strong>${inline(token.tokens)}</strong>`);
    case "paragraph":
      return drawn.test(token.raw)
        ? pre(token.raw.replace(/\n+$/, ""))
        : paragraph(inline(token.tokens));
    case "text":
      return inline([token]);
    case "code":
      return pre(token.text);
    case "blockquote":
      return `<blockquote>${blocks(token.tokens ?? [])}</blockquote>`;
    case "list": {
      const list = token as Tokens.List;
      const items = list.items.map(listItem).join("");
      if (!list.ordered) return `<ul>${items}</ul>`;
      const start =
        list.start === "" || list.start === 1 ? "" : ` start="${list.start}"`;
      return `<ol${start}>${items}</ol>`;
    }
    case "checkbox":
      return box(token.checked);
    case "table":
      return pre(columns(token as Tokens.Table));
    case "hr":
      return paragraph("———");
    case "html":
      return pre(token.text.replace(/\n+$/, ""));
    case "space":
    case "def":
      return "";
    default:
      return paragraph(escape(token.raw));
  }
}

// The text of an item stays on the line of its bullet, also in a list with
// blank lines between its items.
function listItem(item: Tokens.ListItem): string {
  let html = "";
  let line = false;
  for (const token of item.tokens as Tokens.Generic[]) {
    if (token.type === "space") continue;
    const text = token.type === "text" || token.type === "paragraph";
    if (text && !drawn.test(token.raw)) {
      html += (line ? "<br>" : "") + inline(token.tokens ?? [token]);
      line = true;
    } else {
      html += block(token);
      line = false;
    }
  }
  return `<li>${html}</li>`;
}

function inline(tokens: Token[] | undefined, linked = false): string {
  return (tokens ?? [])
    .map((item) => {
      const token = item as Tokens.Generic;
      switch (token.type) {
        case "strong":
        case "em":
        case "del":
          return `<${token.type}>${inline(token.tokens, linked)}</${token.type}>`;
        case "codespan":
          return `<code>${escape(token.text)}</code>`;
        case "br":
          return "<br>";
        case "link": {
          const href = decode(token.href);
          const open = !linked && linkable.test(href);
          const html = inline(token.tokens, linked || open);
          return open ? link(href, html) : html;
        }
        case "image": {
          const href = decode(token.href);
          const name = escape(decode(token.text) || href);
          return !linked && /^https?:\/\//i.test(href)
            ? link(href, name)
            : name;
        }
        case "checkbox":
          return box(token.checked);
        case "text":
          return token.tokens
            ? inline(token.tokens, linked)
            : // A line break in a paragraph is a space, as Preview draws it.
              escape(decode(token.text)).replace(/\n/g, " ");
        case "escape":
          return escape(token.text);
        default:
          return escape(token.raw);
      }
    })
    .join("");
}

// The words of a cell, for a table that is drawn with characters.
function plain(tokens: Token[]): string {
  return (tokens as Tokens.Generic[])
    .map((token) => {
      switch (token.type) {
        case "codespan":
        case "escape":
          return token.text;
        case "br":
          return " ";
        case "image":
          return decode(token.text || token.href);
        case "text":
          return token.tokens ? plain(token.tokens) : decode(token.text);
        default:
          return token.tokens ? plain(token.tokens) : token.raw;
      }
    })
    .join("");
}

function columns({ header, rows, align }: Tokens.Table): string {
  const cells = [header, ...rows].map((row) =>
    row.map((cell) => plain(cell.tokens)),
  );
  const length = (text: string) => [...text].length;
  const widths = header.map((_, at) =>
    cells.reduce((width, row) => Math.max(width, length(row[at])), 3),
  );
  const line = (row: string[]) =>
    row
      .map((text, at) => {
        const space = widths[at] - length(text);
        const left =
          align[at] === "right"
            ? space
            : align[at] === "center"
              ? Math.floor(space / 2)
              : 0;
        return " ".repeat(left) + text + " ".repeat(space - left);
      })
      .join(" | ")
      .trimEnd();
  const rule = widths.map((width) => "-".repeat(width)).join("-|-");
  return [line(cells[0]), rule, ...cells.slice(1).map(line)].join("\n");
}
