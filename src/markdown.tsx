import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { lexer, type Token, type Tokens } from "marked";
import { CopyButton } from "./copy-button";
import { Diagram } from "./diagram";
import {
  badImage,
  fileBeside,
  fileKind,
  fileName,
  notShown,
  shownFiles,
} from "./file-links";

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

const missing = "It is not in";
/** Why a file was not read, as a sentence. The app rejects with a text. The
 * name of the file is in the words before this. */
export const because = (reason: unknown) => {
  const text = reason instanceof Error ? reason.message : String(reason);
  const [, folder] = /^(.*)[\\/][^\\/]+ not found$/.exec(text) ?? [];
  return folder === undefined ? text + "." : `${missing} ${folder || "/"}.`;
};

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
  // Why the image cannot be shown.
  const [lost, setLost] = useState("");
  const linked = useContext(Linked);
  useEffect(() => {
    let made: string | undefined;
    let gone = false;
    void load?.(href)?.then(
      (blob) => {
        if (gone) return;
        made = URL.createObjectURL(blob);
        setUrl(made);
      },
      (reason) => gone || setLost(because(reason)),
    );
    return () => {
      gone = true;
      setUrl(undefined);
      setLost("");
      if (made) URL.revokeObjectURL(made);
    };
  }, [load, href]);
  return url && !lost ? (
    <img
      className="md-image"
      src={url}
      alt={alt}
      title={href}
      onError={() => setLost(badImage)}
    />
  ) : (
    <>
      {/* A link to a file that is not there, or is no image, would fail in the
          same way. */}
      <Linked value={linked || lost.startsWith(missing) || lost === badImage}>
        {children}
      </Linked>
      {load && web.test(href) ? (
        <span className="md-lost"> (not loaded from the web)</span>
      ) : (
        lost && (
          <span className="md-lost">
            {" "}
            Could not show {fileName(fileBeside(undefined, href) ?? href)}.{" "}
            {/* The text after an image can start with a full stop. */}
            {lost.startsWith(missing)
              ? `${lost} Ask the agent where it is`
              : lost.replace(/\.$/, "")}
          </span>
        )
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
  // A person who rests on a link that does nothing sees why.
  const path = filePath.exec(href)?.[1];
  const other = path && !fileKind(path) ? path : undefined;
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
    <span
      className="md-link"
      data-other={other}
      title={
        other ? `${href}\n${notShown(other)}. It opens ${shownFiles}.` : href
      }
    >
      <Linked value={true}>{children}</Linked>
    </span>
  );
}

type Follow = ((url: string) => void) | undefined;
const web = /^https?:\/\//;
// The path of a file that a link names, before a line or a heading.
const filePath =
  /^(?![a-z][a-z0-9+.-]*:)([^?#]*?\.\w+)(?::\d+(?:[:-]\d+)*)?(?:[?#]|$)/i;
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
          <CodeBlock
            key={key}
            lang="text columns"
            text={token.raw.replace(/\n+$/, "")}
          />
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
    case "table": {
      const table = token as Tokens.Table;
      const cell = (item: Tokens.TableCell, index: number) => {
        const Tag = item.header ? "th" : "td";
        return (
          <Tag key={index} style={{ textAlign: item.align ?? undefined }}>
            {inline(item.tokens, follow)}
          </Tag>
        );
      };
      return (
        <div key={key} className="md-table" tabIndex={0}>
          <table>
            <thead>
              <tr>{table.header.map(cell)}</tr>
            </thead>
            <tbody>
              {table.rows.map((row, index) => (
                <tr key={index}>{row.map(cell)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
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
      default:
        return token.raw;
    }
  });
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
    <figure
      className="md-code"
      data-columns={/\scolumns$/.test(lang) || undefined}
    >
      <figcaption>
        <span>{name || "text"}</span>
        <CopyButton label="Copy" text={text} />
      </figcaption>
      <pre tabIndex={0} className={wrapped ? "md-wrapped" : undefined}>
        <code>{text}</code>
      </pre>
    </figure>
  );
}
