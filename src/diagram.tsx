import { useContext, useEffect, useRef, useState } from "react";
import { isLightPalette } from "./palette";
import { CopyButton } from "./copy-button";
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

/** The address of a drawing as an image, in which nothing can run. */
export const drawingUrl = (svg: string) =>
  URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));

/** The words that a drawing shows, each label on a line of its own. A label
 * that folds is in parts. */
const drawnWords = (svg: string) =>
  [
    ...new DOMParser()
      .parseFromString(svg, "image/svg+xml")
      .querySelectorAll("text"),
  ]
    .map((label) =>
      [...label.childNodes].map((part) => part.textContent).join(" "),
    )
    .join("\n");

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
        setDrawn({ state: "failed", message: text.split("\n", 1)[0] });
      },
    );
    return () => {
      stale = true;
      setDrawn({ state: "loading" });
      if (url) URL.revokeObjectURL(url);
    };
  }, [source, bare]);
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

export function DiagramBlock({
  source,
  drawn,
}: {
  source: string;
  drawn: Drawn;
}) {
  const enlarge = useContext(Enlarge);
  const image = useRef<HTMLImageElement>(null);
  if (drawn.state !== "drawn")
    return (
      <>
        {drawn.state === "failed" && (
          <p role="alert" className="md-problem">
            Could not draw this diagram. {drawn.message}
          </p>
        )}
        <CodeFrame
          text={source}
          label="Copy source"
          busy={drawn.state === "loading"}
        />
      </>
    );
  const picture = diagramPicture(drawn);
  const open =
    enlarge && (() => enlarge({ ...picture, pressed: image.current!.width }));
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
  wrapped,
  busy,
}: {
  text: string;
  label?: string;
  wrapped?: boolean;
  busy?: boolean;
}) {
  return (
    <div className="md-code">
      <pre
        tabIndex={0}
        className={wrapped ? "md-wrapped" : undefined}
        aria-busy={busy}
      >
        <code>{text}</code>
      </pre>
      <span className="block-tools">
        <CopyButton label={label} text={text} drawn />
      </span>
    </div>
  );
}
