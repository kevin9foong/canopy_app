import type { Token, Tokens } from "marked";

// The HTML that people write in Markdown for GitHub, as tokens that Preview
// draws. The source is not trusted, and none of it becomes HTML: each tag of
// this short list turns into a token of its own, which has only the words, the
// address and the size that it names. A picture and a link are the same tokens
// as those of Markdown, with the same checks. Every other tag stays text.

type Part = Tokens.Generic;

/** Tags around words, and the token that each becomes. */
const around: Record<string, string> = {
  a: "link",
  b: "strong",
  strong: "strong",
  i: "em",
  em: "em",
  s: "del",
  del: "del",
  kbd: "tag",
  sub: "tag",
  sup: "tag",
  code: "tag",
  picture: "picture",
};
/** Tags around lines. What is in them shows as a paragraph or a heading. */
const lines = /^(?:p|div|center|details|summary|h[1-6])$/;
const alone = /^(?:img|br|source)$/;

const tag =
  /<(\/?)([a-z][a-z0-9]*)((?:\s(?:[^<>"']|"[^"<]*"|'[^'<]*')*)?)\/?>/gi;
const attribute =
  /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

type Tag = {
  name: string;
  closes: boolean;
  /** The value of an attribute, as it is in the source. */
  get: (name: string) => string | undefined;
};

/** The tag that a token is, if it is one of the list. */
function tagOf(part: Part): Tag | undefined {
  if (part.type !== "html") return;
  const [found] = part.raw.trim().matchAll(tag);
  if (!found || found[0] !== part.raw.trim()) return;
  const name = found[2].toLowerCase();
  if (!Object.hasOwn(around, name) && !lines.test(name) && !alone.test(name))
    return;
  return {
    name,
    closes: !!found[1],
    get: (wanted) => {
      for (const [, key, ...values] of found[3].matchAll(attribute))
        if (key.toLowerCase() === wanted)
          return values.find((value) => value !== undefined) ?? "";
    },
  };
}

const text = (raw: string): Part => ({ type: "text", raw, text: raw });

/** Whether a part shows anything. */
const shows = (part: Part): boolean =>
  part.type === "image" ||
  (part.tokens
    ? part.tokens.some(shows)
    : part.type !== "br" && !!part.raw.trim());

const size = (value: string | undefined) =>
  value && /^\d{1,4}(?:px)?$/.test(value) ? parseInt(value) : undefined;

function picture({ get }: Tag, raw: string): Part | undefined {
  const href = get("src")?.trim();
  if (!href) return;
  return {
    type: "image",
    raw,
    href,
    text: get("alt") ?? "",
    width: size(get("width")),
    height: size(get("height")),
  };
}

function pair(open: Tag, tokens: Part[]): Part {
  const type = around[open.name];
  const group = { type: "text", raw: "", text: "", tokens };
  // The sources of a picture are for a browser that chooses one.
  if (type === "picture")
    return { ...group, tokens: tokens.filter(({ type }) => type === "image") };
  const href = open.get("href");
  // A link with no address is a place to go to.
  if (type === "link" && href === undefined) return group;
  return { type, raw: "", tag: open.name, href, tokens };
}

/** The parts of a line, with each pair of tags as one part. A tag with no
 * partner stays text: it is a word about HTML, and no HTML. */
function line(parts: Part[]): Part[] {
  const made: Part[] = [];
  const open: { tag: Tag; at: number }[] = [];
  const counts: Record<string, number> = {};
  for (const part of parts) {
    const tag = tagOf(part);
    if (!tag) {
      made.push(part.tokens ? { ...part, tokens: line(part.tokens) } : part);
    } else if (tag.name === "br") {
      made.push({ type: "br", raw: part.raw });
    } else if (tag.name === "img") {
      made.push(picture(tag, part.raw) ?? part);
    } else if (!(tag.name in around)) {
      made.push(part);
    } else if (!tag.closes) {
      open.push({ tag, at: made.length });
      counts[tag.name] = (counts[tag.name] ?? 0) + 1;
      made.push(part);
    } else if (counts[tag.name]) {
      let last;
      do {
        last = open.pop()!;
        counts[last.tag.name]--;
      } while (last.tag.name !== tag.name);
      const inner = made.splice(last.at).slice(1);
      made.push(pair(last.tag, inner));
    } else made.push(part);
  }
  return made;
}

/** The tags and the words of a block of HTML. It gives nothing for a block
 * with anything else in it, such as a script or a comment. */
function split({ text: source }: Part): Part[] | undefined {
  const parts: Part[] = [];
  let end = 0;
  for (const { 0: raw, index } of source.matchAll(tag)) {
    if (index > end) parts.push(text(source.slice(end, index)));
    const part = { type: "html", raw };
    if (!tagOf(part)) return;
    parts.push(part);
    end = index + raw.length;
  }
  if (end < source.length) parts.push(text(source.slice(end)));
  return parts.some(
    ({ type, raw }) => type === "text" && /<[a-z!?/]/i.test(raw),
  )
    ? undefined
    : parts;
}

/** The tags around lines that open and close, in one or more blocks. */
function pairs(blocks: (Part[] | undefined)[]): Set<Part> {
  const found = new Set<Part>();
  const open: { name: string; part: Part }[] = [];
  const counts: Record<string, number> = {};
  for (const part of blocks.flatMap((block) => block ?? [])) {
    const tag = tagOf(part);
    if (!tag || !lines.test(tag.name)) continue;
    const { name } = tag;
    if (!tag.closes) {
      open.push({ name, part });
      counts[name] = (counts[name] ?? 0) + 1;
    } else if (counts[name]) {
      let last;
      do {
        last = open.pop()!;
        counts[last.name]--;
      } while (last.name !== name);
      found.add(last.part).add(part);
    }
  }
  return found;
}

/** The paragraphs and headings of a block of HTML. It gives nothing for one
 * that is only words about HTML. */
function paragraphs(parts: Part[], paired: Set<Part>): Part[] | undefined {
  const made: Part[] = [];
  let known = false;
  let run: Part[] = [];
  let name = "";
  const flush = () => {
    const tokens = line(run);
    run = [];
    known ||= tokens.some(
      ({ type, tokens }) => tokens || (type !== "text" && type !== "html"),
    );
    if (!tokens.some(shows)) return;
    const depth = Number(/^h(\d)$/.exec(name)?.[1]);
    made.push(
      depth
        ? { type: "heading", raw: "", depth, tokens }
        : {
            type: "paragraph",
            raw: "",
            tokens:
              name === "summary"
                ? [{ type: "strong", raw: "", tokens }]
                : tokens,
          },
    );
  };
  for (const part of parts) {
    if (!paired.has(part)) {
      run.push(part);
      continue;
    }
    flush();
    known = true;
    const tag = tagOf(part)!;
    name = tag.closes ? "" : tag.name;
  }
  flush();
  return known ? made : undefined;
}

const alert = /^\[!(note|tip|important|warning|caution)\][ \t]*(?:\n|$)/i;

/** The blocks of a quote. One that starts with a mark such as "[!NOTE]" is an
 * alert: its kind is the first line. */
function quote(token: Part): Part {
  const [first, ...rest] = token.tokens ?? [];
  const [words, ...others] = first?.type === "paragraph" ? first.tokens! : [];
  const mark = words?.type === "text" && alert.exec(words.raw);
  if (!mark) return { ...token, tokens: withTags(token.tokens ?? []) };
  const kind = mark[1].toLowerCase();
  const title = kind[0].toUpperCase() + kind.slice(1);
  const left = [text(words.raw.slice(mark[0].length)), ...others] as Part[];
  return {
    ...token,
    kind,
    tokens: [
      {
        type: "paragraph",
        raw: "",
        tokens: [{ type: "strong", raw: "", tokens: [text(title)] }],
      },
      ...(left.some(shows)
        ? [{ type: "paragraph", raw: "", tokens: line(left) }]
        : []),
      ...withTags(rest),
    ],
  };
}

/** The tokens of a document, with the tags of the list as tokens. */
export function withTags(tokens: Token[]): Part[] {
  const blocks = (tokens as Part[]).map((token) =>
    token.type === "html" ? split(token) : undefined,
  );
  const paired = pairs(blocks);
  return (tokens as Part[]).flatMap((token, at): Part | Part[] => {
    switch (token.type) {
      case "html":
        return (blocks[at] && paragraphs(blocks[at], paired)) ?? token;
      case "blockquote":
        return quote(token);
      case "list":
        return {
          ...token,
          items: token.items.map((item: Tokens.ListItem) => ({
            ...item,
            tokens: withTags(item.tokens),
          })),
        };
      case "table": {
        const cells = (row: Tokens.TableCell[]) =>
          row.map((cell) => ({ ...cell, tokens: line(cell.tokens as Part[]) }));
        return {
          ...token,
          header: cells(token.header),
          rows: token.rows.map(cells),
        };
      }
      default:
        return token.tokens ? { ...token, tokens: line(token.tokens) } : token;
    }
  });
}
