import { useContext, useEffect, useRef, useState } from "react";
import { isLightPalette } from "./palette";
import { CopyButton } from "./copy-button";
import { Enlarge } from "./picture-viewer";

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

// A Mermaid diagram. The library loads on first use. The drawing is shown as
// an image, so nothing inside it can run or reach into the page.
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
      const { default: mermaid } = await import("mermaid");
      const render = (text: string) =>
        mermaid.render("canopy-diagram-" + ++count, text, {
          config: { theme: isLightPalette() ? "default" : "dark" },
        });
      try {
        return { result: await render(source), source, rest: "" };
      } catch (error) {
        const line = (error as { line?: unknown }).line;
        if (!bare || typeof line !== "number" || line < 3) throw error;
        const lines = source.split("\n");
        const head = lines
          .slice(0, line - 1)
          .join("\n")
          .trimEnd();
        const result = await render(head).catch(() => Promise.reject(error));
        return { result, source: head, rest: lines.slice(line - 1).join("\n") };
      }
    };
    void draw().then(
      ({ result, source, rest }) => {
        if (stale) return;
        url = URL.createObjectURL(
          new Blob([result.svg], { type: "image/svg+xml" }),
        );
        setDrawn({
          state: "drawn",
          url,
          svg: result.svg,
          width: result.width,
          kind: result.diagramType.replace(/-v\d+$/, ""),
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
  const enlarge = useContext(Enlarge);
  const picture = useRef<HTMLImageElement>(null);
  const open =
    enlarge &&
    drawn.state === "drawn" &&
    (() => enlarge(picture.current!, `${drawn.kind} diagram`));
  const figure = (
    <figure className="md-code md-diagram">
      <figcaption>
        <span>
          {drawn.state === "drawn" ? `mermaid · ${drawn.kind}` : "mermaid"}
        </span>
        <span>
          {open && (
            <button type="button" className="copy-button" onClick={open}>
              Enlarge
            </button>
          )}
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
          ref={picture}
          className={open ? "enlargeable" : undefined}
          onClick={open || undefined}
          src={drawn.url}
          width={drawn.width}
          alt={`${drawn.kind} diagram`}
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
