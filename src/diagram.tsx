import { useContext, useEffect, useRef, useState } from "react";
import { isLightPalette, useLightPalette } from "./palette";
import { CopyButton } from "./copy-button";
import { fenced } from "./copy-for";
import { drawnWords } from "./drawn-words";
import { fades } from "./fades";
import { diagramName } from "./preview-text";
import { Enlarge, type Picture } from "./picture-viewer";

export type Drawn =
  | { state: "loading" }
  | { state: "failed"; message: string }
  | {
      state: "drawn";
      url: string;
      svg: string;
      width: number;
      /** The part that was drawn, and the lines after it that were not. */
      source: string;
      rest: string;
    };

let count = 0;

/** Draws a Mermaid diagram in the palette of the window. The library loads on
 * first use. */
export async function drawMermaid(source: string) {
  const { default: mermaid } = await import("mermaid");
  const { svg, width } = await mermaid.render(
    "canopy-diagram-" + ++count,
    source,
    { config: { theme: isLightPalette() ? "default" : "dark" } },
  );
  return { svg, width };
}

/** The address of a drawing as an image, in which nothing can run. Without its
 * size an engine gives it one in whole pixels, which moves the parts of a long
 * drawing. */
export function drawingUrl(svg: string) {
  const [, width, height] =
    /\sviewBox="\S+ \S+ ([\d.]+) ([\d.]+)"/.exec(svg) ?? [];
  const sized = width
    ? svg.replace(' width="100%"', ` width="${width}" height="${height}"`)
    : svg;
  return URL.createObjectURL(new Blob([sized], { type: "image/svg+xml" }));
}

/**
 * Draws a Mermaid diagram. The library loads on first use. The drawing is
 * shown as an image, so nothing inside it can run or reach into the page.
 *
 * A bare diagram had no code fence, so where it ends was a guess. A shell
 * prompt often follows it directly. When such a diagram fails at a line, the
 * lines before it are drawn and the others are shown as text.
 */
export function useDiagram(source: string | undefined, bare?: boolean): Drawn {
  const [drawn, setDrawn] = useState<Drawn>({ state: "loading" });
  // A new theme draws it again. The old drawing stays until then.
  const light = useLightPalette();
  useEffect(() => {
    if (source === undefined) return;
    let url = "";
    let stale = false;
    const draw = async () => {
      try {
        return { result: await drawMermaid(source), source, rest: "" };
      } catch (error) {
        const line = (error as { line?: unknown }).line;
        if (!bare || typeof line !== "number" || line < 3) throw error;
        const lines = source.split("\n");
        const head = lines
          .slice(0, line - 1)
          .join("\n")
          .trimEnd();
        const result = await drawMermaid(head).catch(() =>
          Promise.reject(error),
        );
        return { result, source: head, rest: lines.slice(line - 1).join("\n") };
      }
    };
    void draw().then(
      ({ result, source, rest }) => {
        if (stale) return;
        url = drawingUrl(result.svg);
        setDrawn({
          state: "drawn",
          url,
          ...result,
          source,
          rest,
        });
      },
      (error: unknown) => {
        if (stale) return;
        const text = error instanceof Error ? error.message : String(error);
        setDrawn({
          state: "failed",
          // The library repeats the whole first line, and calls it a
          // configuration.
          message: text.startsWith("No diagram type detected")
            ? "Its first line does not name a kind of diagram, such as “flowchart LR”."
            : text.split("\n", 1)[0].replace(/[\s.:]*$/, "."),
        });
      },
    );
    return () => {
      stale = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [source, bare, light]);
  // Another diagram takes the old drawing away at once.
  useEffect(() => () => setDrawn({ state: "loading" }), [source, bare]);
  return drawn;
}

/** The picture of a diagram that is drawn. */
export const diagramPicture = ({
  url,
  svg,
  width,
  source,
}: Drawn & { state: "drawn" }): Picture => ({
  url,
  name: diagramName(source),
  width,
  across: /^\s*(?:flowchart|graph)\s+LR\b/m.test(source),
  diagram: { source, svg },
});

/** A diagram in a document. */
export function Diagram({ source, bare }: { source: string; bare?: boolean }) {
  return <DiagramBlock source={source} drawn={useDiagram(source, bare)} />;
}

const problem = (message: string) => `Could not draw this diagram. ${message}`;

/** What the agent needs to fix a diagram that cannot be drawn. */
export const sourceAndError = (source: string, message: string) =>
  `${problem(message)}\n\n${fenced(source, "mermaid")}`;

/** The heading that a part of a document is under. */
function headingAbove(part: Element): string | undefined {
  for (let at: Element | null = part; at;)
    if (at.matches("[data-depth]")) return at.textContent;
    else at = at.previousElementSibling ?? at.parentElement;
}

export function DiagramBlock({
  source,
  drawn,
}: {
  source: string;
  drawn: Drawn;
}) {
  const enlarge = useContext(Enlarge);
  const image = useRef<HTMLImageElement>(null);
  if (drawn.state === "loading")
    return <CodeFrame text={source} label="Copy source" busy />;
  if (drawn.state === "failed")
    return (
      <>
        <p role="alert" className="md-problem">
          {problem(drawn.message)} Copy the source and the error, and ask the
          agent to fix it.
        </p>
        <CodeFrame
          text={source}
          label="Copy source and error"
          copies={sourceAndError(source, drawn.message)}
        />
      </>
    );
  const picture = diagramPicture(drawn);
  const open =
    enlarge &&
    (() =>
      enlarge({
        ...picture,
        // A document can have several flowcharts.
        name: [headingAbove(image.current!), picture.name]
          .filter(Boolean)
          .join(" · "),
        pressed: image.current!.width,
      }));
  return (
    <>
      <figure className="md-diagram" aria-label={picture.name}>
        <span className="block-tools">
          <CopyButton label="Copy source" text={drawn.source} drawn />
          {open && (
            <button
              type="button"
              className="block-tool"
              aria-label="Enlarge"
              title="Enlarge"
              onClick={open}
            >
              <svg aria-hidden="true" viewBox="0 0 16 16">
                <path d="M9.5 3h3.5v3.5M13 3 9 7M6.5 13H3V9.5M3 13l4-4" />
              </svg>
            </button>
          )}
        </span>
        <img
          ref={image}
          className={open && "enlargeable"}
          onClick={open}
          src={drawn.url}
          width={drawn.width}
          alt={picture.name}
          data-words={drawnWords(drawn.svg)}
          draggable={false}
        />
      </figure>
      {drawn.rest.trim() && <pre className="md-plain">{drawn.rest}</pre>}
    </>
  );
}

/** Text as it was written, with a button that copies it. */
export function CodeFrame({
  text,
  label = "Copy",
  copies = text,
  wrapped,
  columns,
  busy,
}: {
  text: string;
  label?: string;
  /** What the button copies, when that is more than the text. */
  copies?: string;
  wrapped?: boolean;
  /** It is in columns, so it takes the width that they need. */
  columns?: boolean;
  busy?: boolean;
}) {
  return (
    <div className="md-code" data-columns={columns || undefined}>
      <pre
        key={text}
        ref={fades}
        tabIndex={0}
        className={wrapped ? "md-wrapped" : undefined}
        aria-busy={busy}
      >
        <code>{text}</code>
      </pre>
      <span className="block-tools">
        <CopyButton label={label} text={copies} drawn />
      </span>
    </div>
  );
}
