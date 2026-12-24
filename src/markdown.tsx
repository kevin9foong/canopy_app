import { useEffect, useRef, useState, type ReactNode } from "react";
import { lexer, type Token, type Tokens } from "marked";

// Markdown as React elements. Terminal output is not trusted, so nothing
// here turns source text into HTML: tags in the source show as text.
export function Markdown({
  source,
  onLink,
}: {
  source: string;
  onLink?: (url: string) => void;
}) {
  return <>{blocks(lexer(source, { gfm: true }), onLink)}</>;
}

type Follow = ((url: string) => void) | undefined;
const web = /^https?:\/\//;
// Box-drawing characters mean the text was laid out in columns already.
const drawn = /[\u2500-\u257f]/;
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
        <div key={key} className="md-table">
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
        const label =
          token.type === "image"
            ? `Image: ${token.text || token.href}`
            : inline(token.tokens, follow);
        if (!follow || !web.test(token.href))
          return (
            <span key={key} className="md-link" title={token.href}>
              {label}
            </span>
          );
        return (
          <a
            key={key}
            href={token.href}
            title={token.href}
            onClick={(event) => {
              event.preventDefault();
              follow(token.href);
            }}
          >
            {label}
          </a>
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

function CodeBlock({ lang, text }: { lang: string; text: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = () => {
    const done = (next: "copied" | "failed") => {
      setState(next);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setState("idle"), 1600);
    };
    navigator.clipboard.writeText(text).then(
      () => done("copied"),
      () => done("failed"),
    );
  };
  const name = lang.split(/\s/)[0];
  return (
    <figure className="md-code">
      <figcaption>
        <span>{name || "text"}</span>
        <button type="button" onClick={copy} aria-live="polite">
          {state === "copied"
            ? "Copied"
            : state === "failed"
              ? "Copy failed"
              : "Copy"}
        </button>
      </figcaption>
      <pre tabIndex={0}>
        <code>{text}</code>
      </pre>
    </figure>
  );
}
