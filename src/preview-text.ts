// Text read from a terminal carries padding that Markdown would misread:
// spaces to the edge of the screen and one indent on every line. An indent
// of four spaces would turn a whole reply into a code block.
export function tidy(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const kept = lines.map((line) => line.replace(/[ \t\u00a0]+$/, ""));
  while (kept.length && !kept[0]) kept.shift();
  while (kept.length && !kept[kept.length - 1]) kept.pop();
  const indent = Math.min(
    ...kept
      .filter(Boolean)
      .map((line) => line.length - line.trimStart().length),
  );
  const out: string[] = [];
  let blank = 0;
  for (const line of kept) {
    blank = line ? 0 : blank + 1;
    if (blank < 2) out.push(line.slice(Number.isFinite(indent) ? indent : 0));
  }
  return out.join("\n");
}

/** Terminal text for Preview, and where it came from. */
export type ScreenText = { text: string; origin: "Screen" | "Last command" };

/** The most lines of one command that Preview lays out as a document. */
export const outputLimit = 5000;

// The rows of a terminal screen as text. A row that wrapped at the edge of
// the screen continues the row before it. The line that holds the cursor is
// left out when no text follows it: there it is the prompt of the shell,
// and not a part of what a program printed.
export function screenText(
  rows: readonly { text: string; wrapped: boolean }[],
  cursor?: number,
): string {
  let end = rows.length;
  if (cursor !== undefined && cursor < rows.length) {
    let start = cursor;
    while (start > 0 && rows[start].wrapped) start--;
    let after = cursor + 1;
    while (rows[after]?.wrapped) after++;
    if (rows.slice(after).every((row) => !row.text.trim())) end = start;
  }
  let out = "";
  rows.slice(0, end).forEach((row, index) => {
    if (index && !row.wrapped) out += "\n";
    out += row.text;
  });
  return out;
}

// The first line of a Mermaid diagram, written the way agents write it.
const diagramStart = new RegExp(
  "^(?:" +
    [
      "(?:graph|flowchart)\\s+(?:TB|TD|BT|RL|LR)\\s*;?",
      "sequenceDiagram",
      "classDiagram(?:-v2)?",
      "stateDiagram(?:-v2)?",
      "erDiagram",
      "journey",
      "gantt",
      "pie(?:\\s+showData)?(?:\\s+title\\s.*)?",
      "mindmap",
      "timeline",
      "gitGraph(?:\\s+(?:TB|BT|LR):?)?",
      "quadrantChart",
      "requirementDiagram",
      "C4(?:Context|Container|Component|Dynamic|Deployment)",
      "(?:sankey|xychart|block|packet|architecture|radar|treemap)(?:-beta)?",
      "kanban",
    ].join("|") +
    ")$",
);

export function isDiagram(text: string): boolean {
  return diagramStart.test(text.trimStart().split("\n", 1)[0].trimEnd());
}

// Agents often print a diagram without its code fence. Put the fence back,
// so the Markdown reader sees a mermaid block and not a paragraph. The block
// runs to the first blank line that an unindented line follows. That end is
// a guess, so the fence says "bare" and the drawing may stop sooner.
export function fenceDiagrams(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let fenced = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (fenced || !diagramStart.test(line) || !lines[i + 1]?.trim()) {
      out.push(line);
      continue;
    }
    let end = i + 1;
    for (let j = i + 1; j < lines.length; j++) {
      if (/^\s*(```|~~~)/.test(lines[j])) break;
      if (lines[j].trim()) end = j;
      else if (!/^\s/.test(lines[j + 1] ?? "")) break;
    }
    out.push("```mermaid bare", ...lines.slice(i, end + 1), "```");
    i = end;
  }
  return out.join("\n");
}
