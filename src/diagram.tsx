import { useEffect, useState } from "react";
import { isLightPalette } from "./palette";
import { CopyButton } from "./copy-button";

type Drawn =
  | { state: "loading" }
  | { state: "failed"; message: string }
  | {
      state: "drawn";
      url: string;
      svg: string;
      width: number;
      kind: string;
      /** The part that was drawn, and the lines after it that were not. */
      source: string;
      rest: string;
    };

let count = 0;

/** Draws a Mermaid diagram in the palette of the window. The library loads on
 * first use. */
export async function drawMermaid(source: string) {
  const { default: mermaid } = await import("mermaid");
  const { svg, width, diagramType } = await mermaid.render(
    "canopy-diagram-" + ++count,
    source,
    { config: { theme: isLightPalette() ? "default" : "dark" } },
  );
  return { svg, width, kind: diagramType.replace(/-v\d+$/, "") };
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

// A Mermaid diagram. The drawing is shown as an image, so nothing inside it can
// run or reach into the page.
//
// A bare diagram had no code fence, so where it ends was a guess. A shell
// prompt often follows it directly. When such a diagram fails at a line, the
// lines before it are drawn and the others are shown as text.
export function Diagram({ source, bare }: { source: string; bare?: boolean }) {
  const [drawn, setDrawn] = useState<Drawn>({ state: "loading" });
  useEffect(() => {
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
      if (url) URL.revokeObjectURL(url);
    };
  }, [source, bare]);
  const figure = (
    <figure className="md-code md-diagram">
      <figcaption>
        <span>
          {drawn.state === "drawn" ? `mermaid · ${drawn.kind}` : "mermaid"}
        </span>
        <span>
          <CopyButton
            label="Copy source"
            text={drawn.state === "drawn" ? drawn.source : source}
          />
          {drawn.state === "drawn" && (
            <CopyButton label="Copy SVG" text={drawn.svg} />
          )}
        </span>
      </figcaption>
      {drawn.state === "drawn" ? (
        <img
          src={drawn.url}
          width={drawn.width}
          alt={`${drawn.kind} diagram`}
          data-words={drawnWords(drawn.svg)}
          draggable={false}
        />
      ) : (
        <>
          {drawn.state === "failed" && (
            <p role="alert">Could not draw this diagram. {drawn.message}</p>
          )}
          <pre tabIndex={0} aria-busy={drawn.state === "loading"}>
            <code>{source}</code>
          </pre>
        </>
      )}
    </figure>
  );
  if (drawn.state !== "drawn" || !drawn.rest.trim()) return figure;
  return (
    <>
      {figure}
      <pre className="md-plain">{drawn.rest}</pre>
    </>
  );
}
