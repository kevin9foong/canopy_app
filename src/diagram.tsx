import { useEffect, useState } from "react";
import { isLightPalette, useLightPalette } from "./palette";
import { CopyButton } from "./copy-button";
import { fenced } from "./copy-for";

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

// A Mermaid diagram. The drawing is shown as an image, so nothing inside it can
// run or reach into the page.
//
// A bare diagram had no code fence, so where it ends was a guess. A shell
// prompt often follows it directly. When such a diagram fails at a line, the
// lines before it are drawn and the others are shown as text.
export function Diagram({ source, bare }: { source: string; bare?: boolean }) {
  const [drawn, setDrawn] = useState<Drawn>({ state: "loading" });
  // A new theme draws it again. The old drawing stays until then.
  const light = useLightPalette();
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
  const problem =
    drawn.state === "failed" && `Could not draw this diagram. ${drawn.message}`;
  const figure = (
    <figure className="md-code md-diagram">
      <figcaption>
        <span>
          {drawn.state === "drawn" ? `mermaid · ${drawn.kind}` : "mermaid"}
        </span>
        <span>
          {/* The agent needs the error too, to fix the diagram. */}
          <CopyButton
            label={problem ? "Copy source and error" : "Copy source"}
            text={
              problem
                ? `${problem}\n\n${fenced(source, "mermaid")}`
                : drawn.state === "drawn"
                  ? drawn.source
                  : source
            }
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
          draggable={false}
        />
      ) : (
        <>
          {problem && (
            <p role="alert">
              {problem} Copy the source and the error, and ask the agent to fix
              it.
            </p>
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
