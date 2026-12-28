const labelsOf = (drawing: ParentNode) => [
  ...drawing.querySelectorAll<SVGTextElement>("text"),
];
/** A label that folds is in parts. */
const wordsOf = (label: Element) =>
  [...label.childNodes].map((part) => part.textContent).join(" ");

const read = (svg: string) =>
  new DOMParser().parseFromString(svg, "image/svg+xml");

/** The words that a drawing shows, each label on a line of its own. */
export const drawnWords = (svg: string) =>
  labelsOf(read(svg)).map(wordsOf).join("\n");

/** A label of a drawing, and its box in parts of the size of the drawing. */
export type DrawnLabel = {
  words: string;
  left: number;
  top: number;
  width: number;
  height: number;
};

/**
 * Where each label of a drawing is, from the top down. Only the page can
 * measure text, so the drawing is in it for that moment, out of sight. Mermaid
 * does the same to make it, and the rules of the page let nothing in it run.
 * It has its actual size there: small text takes more room for its size.
 */
export function drawnLabels(svg: string, width: number): DrawnLabel[] {
  const drawing = document.importNode(read(svg).documentElement, true);
  // Its own style names its font.
  Object.assign(drawing.style, {
    position: "fixed",
    top: "0",
    left: "0",
    width: width + "px",
    maxWidth: "none",
    visibility: "hidden",
  });
  document.body.append(drawing);
  const whole = drawing.getBoundingClientRect();
  const labels = labelsOf(drawing).map((label) => {
    const { left, top, width, height } = label.getBoundingClientRect();
    return {
      words: wordsOf(label),
      left: (left - whole.left) / whole.width,
      top: (top - whole.top) / whole.height,
      width: width / whole.width,
      height: height / whole.height,
    };
  });
  drawing.remove();
  return labels
    .filter(({ words, width }) => words.trim() && width > 0)
    .sort((a, b) => a.top - b.top || a.left - b.left);
}
