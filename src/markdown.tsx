import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { lexer, type Token, type Tokens } from "marked";
import { CopyButton } from "./copy-button";
import { Diagram } from "./diagram";
import { fades, look } from "./fades";
import { fileBeside, fileName } from "./file-links";

// Markdown as React elements. Terminal output is not trusted, so nothing
// here turns source text into HTML: tags in the source show as text.
export function Markdown({
  source,
  onLink,
}: {
  source: string;
  onLink?: (url: string) => void;
}) {
  // Text can nest deeper than a person can read, such as a line of a
  // thousand quote marks: each level moves the text to the right. One
  // engine fails on such text and another draws nothing. It shows as it
  // was written in both.
  try {
    const { matter, tokens } = parse(source);
    return (
      <>
        {matter && <CodeBlock lang="yaml" text={matter} wrapped />}
        {blocks(tokens, onLink)}
      </>
    );
  } catch {
    return <pre className="md-plain md-wrapped">{source}</pre>;
  }
}

/** The front matter and the tokens of a text. It throws on too deep text. */
export function parse(source: string) {
  const [matter, rest] = frontMatter(source);
  const tokens = lexer(rest, { gfm: true });
  if (tooDeep(tokens, 0)) throw Error("too deep");
  return { matter, tokens };
}

// More levels of quotes and lists than fit across the dialog.
const deepest = 60;
const tooDeep = (tokens: Token[], level: number): boolean =>
  level > deepest ||
  tokens.some((token) => {
    const inner = token as Tokens.Generic;
    return tooDeep(inner.tokens ?? inner.items ?? [], level + 1);
  });

// A key is one word, or it has quotes. "Key points:" is a line of prose.
const yamlKey = /^(?:[^\s#"'-][^\s:]*|"[^"]*"|'[^']*'):(?:\s|$)/;
const yamlOther = /^(?:\s|#|-\s|[\]}]|$)/;

/**
 * The YAML at the start of a document, and the document after it. Markdown
 * reads the line that ends the YAML as the underline of a heading. A
 * document can also start with a rule, so each line must look like YAML.
 */
export function frontMatter(source: string): [string, string] {
  const found = /^---[ \t]*\r?\n([^]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source);
  const lines = found?.[1].split(/\r?\n/) ?? [];
  return found &&
    lines[0].trim() &&
    lines.some((line) => yamlKey.test(line)) &&
    lines.every((line) => yamlKey.test(line) || yamlOther.test(line))
    ? [lines.join("\n"), source.slice(found[0].length)]
    : ["", source];
}

/**
 * Reads the image that a document names. It gives nothing for an address
 * that is not a file the document may show.
 */
export type ImageLoader = (href: string) => Promise<Blob> | undefined;
export const Images = createContext<ImageLoader | undefined>(undefined);

// An image of the document. The image shows from a blob address, which can
// run no script and load nothing. Until it is read, and when it cannot be
// shown, its place shows what the source says.
function Picture({
  href,
  alt,
  children,
}: {
  href: string;
  alt: string;
  children: ReactNode;
}) {
  const load = useContext(Images);
  const [url, setUrl] = useState<string>();
  const [lost, setLost] = useState(false);
  useEffect(() => {
    let made: string | undefined;
    let gone = false;
    void load?.(href)?.then(
      (blob) => {
        if (gone) return;
        made = URL.createObjectURL(blob);
        setUrl(made);
      },
      () => gone || setLost(true),
    );
    return () => {
      gone = true;
      setUrl(undefined);
      setLost(false);
      if (made) URL.revokeObjectURL(made);
    };
  }, [load, href]);
  return url && !lost ? (
    <img
      className="md-image"
      src={url}
      alt={alt}
      title={href}
      onError={() => setLost(true)}
    />
  ) : (
    <>
      {children}
      {lost && (
        <span className="md-lost">
          {" "}
          Could not show {fileName(fileBeside(undefined, href) ?? href)}
        </span>
      )}
    </>
  );
}

/**
 * Gives the way to open the file that a link of the document names. It
 * gives nothing for a link that is not a file Preview shows.
 */
export type FileOpener = (href: string) => (() => void) | undefined;
export const Files = createContext<FileOpener | undefined>(undefined);

// True inside a link. An image or an address there is part of that link, so
// that one click opens one thing.
const Linked = createContext(false);

// A link to a web address, or to another document or image on this
// computer. Other links show their text only.
function Link({
  href,
  follow,
  children,
}: {
  href: string;
  follow: Follow;
  children: ReactNode;
}) {
  const file = useContext(Files)?.(href);
  const open = follow && web.test(href) ? () => follow(href) : file;
  if (useContext(Linked)) return children;
  return open ? (
    <a
      href={href}
      title={href}
      onClick={(event) => {
        event.preventDefault();
        open();
      }}
    >
      <Linked value={true}>{children}</Linked>
    </a>
  ) : (
    <span className="md-link" title={href}>
      <Linked value={true}>{children}</Linked>
    </span>
  );
}

type Follow = ((url: string) => void) | undefined;
const web = /^https?:\/\//;
// Box-drawing characters mean the text was laid out in columns already.
export const drawn = /[\u2500-\u257f]/;
const named: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
};

// The lexer leaves character references as written.
export function decode(text: string): string {
  return text.replace(
    /&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));/gi,
    (all, decimal, hex, name) => {
      if (name) return named[name.toLowerCase()] ?? all;
      const code = decimal ? Number(decimal) : parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    },
  );
}

// A cell of a table has no other way to start a line. No other tag in the
// source has a meaning here.
const lineBreak = /^<br ?\/?>$/;

/** The words that a part of a line shows. */
export function plain(tokens: Token[]): string {
  return (tokens as Tokens.Generic[])
    .map((token) => {
      switch (token.type) {
        case "codespan":
        case "escape":
          return token.text;
        case "br":
          return " ";
        case "html":
          return lineBreak.test(token.raw) ? " " : token.raw;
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

function blocks(tokens: Token[], follow: Follow): ReactNode[] {
  return tokens.map((token, key) =>
    block(token as Tokens.Generic, key, follow),
  );
}

function block(token: Tokens.Generic, key: number, follow: Follow): ReactNode {
  switch (token.type) {
    case "heading": {
      // The dialog title is the h2 above this text.
      const Tag = `h${Math.min(6, token.depth + 2)}` as "h3";
      return (
        <Tag key={key} data-depth={token.depth}>
          {inline(token.tokens, follow)}
        </Tag>
      );
    }
    case "paragraph":
      if (drawn.test(token.raw))
        return (
          <pre key={key} className="md-plain">
            {token.raw.replace(/\n+$/, "")}
          </pre>
        );
      return <p key={key}>{inline(token.tokens, follow)}</p>;
    case "text":
      return (
        <span key={key}>
          {token.tokens ? inline(token.tokens, follow) : decode(token.text)}
        </span>
      );
    case "code":
      return <CodeBlock key={key} lang={token.lang ?? ""} text={token.text} />;
    case "blockquote":
      return (
        <blockquote key={key}>{blocks(token.tokens ?? [], follow)}</blockquote>
      );
    case "list": {
      const list = token as Tokens.List;
      const items = list.items.map((item, index) => (
        <li key={index} className={item.task ? "md-task" : undefined}>
          {blocks(item.tokens, follow)}
        </li>
      ));
      return list.ordered ? (
        <ol key={key} start={list.start === "" ? undefined : list.start}>
          {items}
        </ol>
      ) : (
        <ul key={key}>{items}</ul>
      );
    }
    case "checkbox":
      return (
        <input
          key={key}
          type="checkbox"
          checked={token.checked}
          disabled
          readOnly
        />
      );
    case "table":
      return <Table key={key} table={token as Tokens.Table} follow={follow} />;
    case "hr":
      return <hr key={key} />;
    case "html":
      return (
        <pre key={key} className="md-plain">
          {token.text.replace(/\n+$/, "")}
        </pre>
      );
    case "space":
    case "def":
      return null;
    default:
      return <p key={key}>{token.raw}</p>;
  }
}

function inline(tokens: Token[] | undefined, follow: Follow): ReactNode[] {
  return (tokens ?? []).map((item, key) => {
    const token = item as Tokens.Generic;
    switch (token.type) {
      case "strong":
        return <strong key={key}>{inline(token.tokens, follow)}</strong>;
      case "em":
        return <em key={key}>{inline(token.tokens, follow)}</em>;
      case "del":
        return <del key={key}>{inline(token.tokens, follow)}</del>;
      case "codespan":
        return <code key={key}>{token.text}</code>;
      case "br":
        return <br key={key} />;
      case "link":
      case "image": {
        const href = decode(token.href);
        if (token.type === "link")
          return (
            <Link key={key} href={href} follow={follow}>
              {inline(token.tokens, follow)}
            </Link>
          );
        return (
          <Picture key={key} href={href} alt={token.text}>
            <Link href={href} follow={follow}>
              {`Image: ${token.text || token.href}`}
            </Link>
          </Picture>
        );
      }
      case "checkbox":
        return block(token, key, follow);
      case "text":
        return token.tokens ? (
          <span key={key}>{inline(token.tokens, follow)}</span>
        ) : (
          decode(token.text)
        );
      case "escape":
        return token.text;
      case "html":
        return lineBreak.test(token.raw) ? <br key={key} /> : token.raw;
      default:
        return token.raw;
    }
  });
}

/** A table with a button that copies it. The names of its columns stay in view.
 * One that is wider than the dialog scrolls to the side in a box of its own,
 * which keeps the first column in view too and fades at each side where it goes
 * on. Every table goes up and down with the document. */
function Table({ table, follow }: { table: Tokens.Table; follow: Follow }) {
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = scroller.current!;
    const table = box.querySelector("table")!;
    const names = box.previousElementSibling!.firstElementChild as HTMLElement;
    const bar = box.nextElementSibling as HTMLElement;
    const cells = [...table.querySelectorAll("th")];
    // Where the table put the bar. The bar tells of that move later, when the
    // table can be further on.
    let put = 0;
    const scrolled = () => {
      names.scrollLeft = bar.scrollLeft = box.scrollLeft;
      put = bar.scrollLeft;
      look(box);
      look(names);
    };
    const pulled = () => {
      if (bar.scrollLeft !== put) box.scrollLeft = bar.scrollLeft;
    };
    const measure = () => {
      // Its cells fold when that makes it fit, so it is measured so.
      const { scrollLeft } = box;
      box.removeAttribute("data-wide");
      for (const cell of cells) cell.style.width = "";
      const wide = box.scrollWidth - box.clientWidth > 1;
      box.toggleAttribute("data-wide", wide);
      // The keyboard goes to it only to scroll it.
      if (wide) box.tabIndex = 0;
      else box.removeAttribute("tabindex");
      // In whole pixels, or the line between two columns can go.
      const widths = cells.map((cell) => getComputedStyle(cell).width);
      if (wide)
        cells.forEach((cell, at) => {
          cell.style.width = Math.ceil(parseFloat(widths[at])) + "px";
        });
      const [{ offsetWidth: first, offsetHeight: head }] = cells;
      const { offsetWidth: whole } = table;
      // A wide first column would leave no room for the others.
      const kept = wide && first < box.clientWidth * 0.4;
      box.toggleAttribute("data-kept", kept);
      const size = (name: string, pixels: number) =>
        box.parentElement!.style.setProperty(name, pixels + "px");
      size("--first", kept ? first : 0);
      size("--head", head);
      size("--table", whole);
      names.replaceChildren();
      names.toggleAttribute("data-kept", kept);
      if (wide) {
        const copy = table.cloneNode() as HTMLTableElement;
        copy.append(table.tHead!.cloneNode(true));
        names.append(copy);
      }
      box.scrollLeft = scrollLeft;
      scrolled();
    };
    measure();
    // The box changes its own size here, which an observer may not do.
    let frame = 0;
    const sizes = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    sizes.observe(box);
    sizes.observe(table);
    box.addEventListener("scroll", scrolled, { passive: true });
    bar.addEventListener("scroll", pulled, { passive: true });
    return () => {
      sizes.disconnect();
      cancelAnimationFrame(frame);
      box.removeEventListener("scroll", scrolled);
      bar.removeEventListener("scroll", pulled);
    };
  }, []);
  let fills = false;
  const cell = (item: Tokens.TableCell, index: number) => {
    const Tag = item.header ? "th" : "td";
    const { length } = plain(item.tokens);
    // About the text that fills the widest cell of preview.css.
    fills ||= length > 44;
    // A letter is about half an em wide. A column keeps the width of half of
    // its text, or a table with many columns puts each word on its own line.
    const minWidth = Math.min(length / 4, 16) + "em";
    return (
      <Tag key={index} style={{ textAlign: item.align ?? undefined, minWidth }}>
        {inline(item.tokens, follow)}
      </Tag>
    );
  };
  const source = table.raw.trim();
  const head = <tr>{table.header.map(cell)}</tr>;
  const rows = table.rows.map((row, index) => (
    <tr key={index}>{row.map(cell)}</tr>
  ));
  return (
    <div className="md-table-block" data-fills={fills || undefined}>
      <CopyButton
        label="Copy"
        text={source}
        copy={() =>
          navigator.clipboard.write([
            new ClipboardItem({
              "text/html": new Blob(
                [scroller.current!.querySelector("table")!.outerHTML],
                { type: "text/html" },
              ),
              "text/plain": new Blob([source], { type: "text/plain" }),
            }),
          ])
        }
      />
      {/* The names of a wide table again, over its own. A box that scrolls to
          the side keeps its names from staying in view in the document. */}
      <div className="md-names" inert>
        <div />
      </div>
      <div ref={scroller} className="md-table">
        <table>
          <thead>{head}</thead>
          <tbody>{rows}</tbody>
        </table>
      </div>
      <div className="md-table-bar" tabIndex={-1} aria-hidden="true">
        <div />
      </div>
    </div>
  );
}

function CodeBlock({
  lang,
  text,
  wrapped,
}: {
  lang: string;
  text: string;
  wrapped?: boolean;
}) {
  const name = lang.split(/\s/)[0];
  if (/^(mermaid|mmd)$/i.test(name))
    return <Diagram source={text} bare={/\sbare$/.test(lang)} />;
  return (
    <figure className="md-code">
      <figcaption>
        <span>{name || "text"}</span>
        <CopyButton label="Copy" text={text} />
      </figcaption>
      <pre
        key={text}
        ref={fades}
        tabIndex={0}
        className={wrapped ? "md-wrapped" : undefined}
      >
        <code>{text}</code>
      </pre>
    </figure>
  );
}
