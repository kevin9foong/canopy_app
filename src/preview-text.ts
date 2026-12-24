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

// The rows of a terminal screen as text. A row that wrapped at the edge of
// the screen continues the row before it.
export function screenText(
  rows: readonly { text: string; wrapped: boolean }[],
): string {
  let out = "";
  rows.forEach((row, index) => {
    if (index && !row.wrapped) out += "\n";
    out += row.text;
  });
  return out;
}
