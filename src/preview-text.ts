// Text read from a terminal carries padding that Markdown would misread:
// spaces to the edge of the screen and one indent on every line. An indent
// of four spaces would turn a whole reply into a code block.
export function tidy(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const kept = lines.map((line) => line.replace(/[ \t\u00a0]+$/, ""));
  while (kept.length && !kept[0]) kept.shift();
  while (kept.length && !kept[kept.length - 1]) kept.pop();
  const indent = sharedIndent(kept);
  return kept.map((line) => line.slice(indent)).join("\n");
}

const sharedIndent = (lines: string[]) =>
  lines.reduce(
    (least, line) => (line.trim() ? Math.min(least, line.search(/\S/)) : least),
    Infinity,
  );

// A drag that starts at the first character of a line leaves out the indent
// before it. The first line gets it back, up to the indent of the lines
// below: a column selection has no indent there.
export function selectionText(text: string, indent: number): string {
  const [first, ...rest] = text.split(/\r\n?|\n/);
  const lost = Math.min(indent, sharedIndent(rest) - sharedIndent([first]));
  return lost > 0 ? " ".repeat(lost) + text : text;
}

/** Terminal text for Preview, and where it came from. */
export type ScreenText = {
  text: string;
  origin: "Selection" | "Screen" | "Last command" | "Last reply" | "Diagram";
  /** The start of the output is not in the text. */
  cut?: boolean;
  /** What the terminal drew for a diagram, and how wide. */
  drawn?: { source: string; width: number };
  /** The columns of the terminal, for text as a program printed it. */
  cols?: number;
  /** An agent is here, and Preview shows its screen and not its last reply:
   * the reason, and the reply when there is one to offer. */
  last?: { why: keyof typeof lastWords; text?: string };
};

/** Why Preview shows the screen of an agent. */
export const lastWords = {
  looking: "This is the screen. Looking for the last reply…",
  above: "This is the screen. The last reply is further up.",
  late: "This is the screen. The last reply is ready now.",
  whole: "This is the whole screen, not only the last reply.",
  failed: "This is the screen. Could not read the last reply.",
};

/** The most lines of one command that Preview lays out as a document. */
export const outputLimit = 5000;

// The last lines of a long output. A cut inside a code block repeats the
// line that opened the block, or code and prose would change places.
export function outputEnd(text: string): { text: string; cut: boolean } {
  const lines = text.split("\n");
  const kept = lines.splice(-outputLimit);
  let fence: Fence | undefined;
  for (const line of lines) fence = nextFence(fence, line);
  if (fence) kept.unshift(fence.line);
  return { text: kept.join("\n"), cut: lines.length > 0 };
}

// An open code fence. One inside a list item ends with the item, at the first
// line that starts before the column `item`.
type Fence = { line: string; marks: string; item: number };
const fenceLine =
  /^((?:\s*(?:[-*+]|\d{1,9}[.)])\s)*\s*)(`{3,}(?!.*`)|~{3,})(.*)$/;

/** The fence that is open after a line, given the one open before it. */
function nextFence(open: Fence | undefined, line: string): Fence | undefined {
  if (open && line.trim() && line.search(/\S/) < open.item) open = undefined;
  const [, lead, marks, info] = fenceLine.exec(line) ?? [];
  if (!marks) return open;
  const indent = lead.length;
  if (!open)
    return { line, marks, item: lead.trim() || indent > 3 ? indent : 0 };
  const closes =
    !lead.trim() &&
    !info.trim() &&
    marks.startsWith(open.marks) &&
    indent < open.item + 4;
  return closes ? undefined : open;
}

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

// A line that Markdown reads as more than text: a heading, an item of a list,
// a quote or a row of a table. Its end is a line end already.
const blockLine = /^\s*(?:#{1,6}\s|[-*+]\s|\d{1,9}[.)]\s|>|\||`{3}|~{3})/;
// Text in columns: two spaces inside a line, and not after a sentence. A name
// before a colon has more, as in "Date:   Mon".
const inColumns = /[^\s.?!:] {2,}\S|: {3,}\S/;

// The first word of a line in a log: the short name of a commit, a date or a
// time, which can stand in brackets.
const stamp = /^\s*(\[?[\da-f][\da-f:.,/T+-]{4,}Z?\]?)\s/i;

/** Whether each line starts with a stamp, all of one length. Folded prose does
 * not: its lines start with any word. */
function isLog(lines: string[]) {
  const stamps = lines.map((line) => stamp.exec(line)?.[1] ?? "");
  return (
    lines.length > 1 &&
    /\d/.test(stamps.join("")) &&
    stamps.every((one) => one && one.length === stamps[0].length)
  );
}

// The row under the names of a Markdown table, which needs no bar at its ends.
const tableRow = /^[\s|:-]*-[\s|:-]*$/;

/**
 * The lines of a paragraph that a program set in columns: the first of them
 * and the one after the last. A word after a wide space starts or ends where
 * one of another line does. Two lines of prose with wide spaces in them can
 * have that once, so it takes three. A list, a heading, a Markdown table
 * and the addresses of links stay what they are.
 */
function columnsIn(part: string[]): [number, number] | undefined {
  if (part.some((line) => line.includes("|") && tableRow.test(line))) return;
  const edges = new Map<string, Set<number>>();
  part.forEach((line, at) => {
    for (const { 0: gap, 1: word, index } of line.matchAll(
      /(?<=[^\s.?!]) {2,}(\S+)/g,
    )) {
      const start = index + gap.length - word.length;
      for (const edge of ["from " + start, "to " + (start + word.length)])
        edges.set(edge, (edges.get(edge) ?? new Set()).add(at));
    }
  });
  const shared = [...edges].flatMap(([edge, lines]) => {
    if (lines.size < 2) return [];
    // The longest word of a column can have one space before it.
    const [side, column] = edge.split(" ");
    const [word, gap] = side === "from" ? [0, -1] : [-1, 0];
    part.forEach((line, at) => {
      const char = (by: number) => line[Number(column) + by] ?? " ";
      if (char(gap) === " " && char(word) !== " ") lines.add(at);
    });
    return [lines];
  });
  if (shared.reduce((sum, lines) => sum + lines.size, 0) < 3) return;
  const set = new Set(shared.flatMap((lines) => [...lines]));
  const isBlock = (at: number) =>
    blockLine.test(part[at]) || /^\s*\[[^\]]+\]:\s+\S+$/.test(part[at]);
  if ([...set].filter(isBlock).length * 2 > set.size) return;
  return part.some((_, at) => isBlock(at) && !set.has(at))
    ? [Math.min(...set), Math.max(...set) + 1]
    : [0, part.length];
}

/**
 * Text of a terminal, in which a line that ended early still ends there.
 * Markdown joins the lines of a paragraph. That is right for prose that was
 * folded to fit, and wrong for what a program printed line by line. A folded
 * line has no room for the first word of the next one: at the edge of the
 * terminal, or at the width of its paragraph. When most lines of a paragraph
 * end early, or stand in columns, a program printed them. Each line of a log
 * is one, however long it is. Two spaces at its end keep a line in Markdown.
 * Columns need their spaces too, so they become a block of code.
 */
export function keepLines(text: string, cols: number): string {
  const lines = text.split("\n");
  // An agent folds its text some columns before the edge.
  const edge = cols - 10;
  /** The length of a line with the first word of the next one. */
  const joined = (at: number) =>
    lines[at].length + 1 + /^\s*(\S*)/.exec(lines[at + 1])![1].length;
  let fence: Fence | undefined;
  for (let start = 0, next = 1; start < lines.length; start = next++) {
    const inside = fence;
    fence = nextFence(fence, lines[start]);
    if (inside || fence || !lines[start].trim()) continue;
    // The lines up to a blank line or a block of code.
    while (lines[next]?.trim() && !nextFence(undefined, lines[next])) next++;
    const part = lines.slice(start, next);
    // Four spaces make it code, and lines make it a drawing.
    if (/^ {4}/.test(part[0]) || /[\u2500-\u257f]/.test(part.join("")))
      continue;
    const ends = part
      .map((_, at) => start + at)
      .filter(
        (at) =>
          at + 1 < next &&
          !blockLine.test(lines[at + 1]) &&
          !/^#/.test(lines[at]),
      );
    const log = isLog(part);
    // A log with lines longer than the terminal is for reading, line by line.
    const columns =
      log && part.some((line) => line.length > cols)
        ? undefined
        : columnsIn(part);
    if (columns) {
      const [from, to] = columns;
      const mark = " ".repeat(sharedIndent(part.slice(from, to))) + "```";
      lines[start + from] = mark + "text columns\n" + lines[start + from];
      lines[start + to - 1] += "\n" + mark;
      continue;
    }
    if (log) {
      for (const at of ends) lines[at] += "  ";
      continue;
    }
    const widest = Math.max(...part.map((line) => line.length));
    const full = Math.max(widest * 0.8, Math.min(60, edge));
    const early = ends.filter((at) => joined(at) <= full);
    const printed =
      widest > cols ||
      early.length * 2 > ends.length ||
      part.some((line) => inColumns.test(line.trim()));
    for (const at of printed ? ends : early)
      if (joined(at) <= edge || lines[at].length > cols) lines[at] += "  ";
  }
  return lines.join("\n");
}

// The first line of a Mermaid diagram, written the way agents write it.
export const diagramStart = new RegExp(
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

// What a person calls each kind of diagram. Mermaid has only its own words.
const diagramNames: Record<string, string> = {
  graph: "Flowchart",
  flowchart: "Flowchart",
  sequenceDiagram: "Sequence diagram",
  classDiagram: "Class diagram",
  stateDiagram: "State diagram",
  erDiagram: "ER diagram",
  journey: "User journey",
  gantt: "Gantt chart",
  pie: "Pie chart",
  mindmap: "Mind map",
  timeline: "Timeline",
  gitGraph: "Git graph",
  quadrantChart: "Quadrant chart",
  requirementDiagram: "Requirement diagram",
  sankey: "Sankey diagram",
  xychart: "Chart",
  block: "Block diagram",
  packet: "Packet diagram",
  architecture: "Architecture diagram",
  radar: "Radar chart",
  treemap: "Treemap",
  kanban: "Kanban board",
};

/** The name of a diagram, from its first line. Settings and comments can
 * stand before that line. */
export function diagramName(source: string): string {
  const text = source.replace(/^\s*---\n[^]*?\n\s*---[ \t]*\n/, "");
  const word = /^(?:\s*%%.*\n)*\s*(\w+)/.exec(text)?.[1] ?? "";
  return word.startsWith("C4")
    ? "C4 diagram"
    : Object.hasOwn(diagramNames, word)
      ? diagramNames[word]
      : "Diagram";
}

// These headers are also ordinary words, such as the name of a folder.
const plainWord = /^[a-z]+$/;

// A line without an indent that can only be a part of a diagram: a link
// between two names, a statement, or a row of values.
const statement = new RegExp(
  "^(?:" +
    [
      '(?:\\w[\\w.-]*|\\[\\*\\])(?:[\\[({"].*?|\\s+".*?)?\\s*(?:<\\|?|[|}*o][|{o]?)?(?:--(?![a-z][a-z-])|-[>.)x]|==|(?<=\\s)\\.\\.(?!\\.))',
      "(?:participant|actor|subgraph|class|classDef|style|linkStyle|section|title|loop|alt|opt|par|state)\\s",
      "Note (?:over|left of|right of)\\s",
      "end\\s*$",
      "%%",
      "[^,:]+,[^,:]+,\\s*[\\d.]+\\s*$",
    ].join("|") +
    ")",
);

// The last line of the diagram that starts at a line. It runs to the first
// blank line that something else follows. That end is a guess.
function diagramEnd(lines: string[], start: number): number | undefined {
  const header = lines[start].trimEnd();
  if (!diagramStart.test(header)) return;
  if (
    plainWord.test(header) &&
    !/^\s+\S|\S[\s:,]+\S/.test(lines[start + 1] ?? "")
  )
    return;
  let end = start;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (fenceLine.test(line) || /^#{1,6}\s/.test(line)) break;
    if (!line.trim()) continue;
    if (end < i - 1 && !/^\s/.test(line) && !statement.test(line)) break;
    end = i;
  }
  return end > start ? end : undefined;
}

/** Whether a text is one diagram and nothing else. */
export function isDiagram(text: string): boolean {
  const lines = text.trim().split("\n");
  return diagramEnd(lines, 0) === lines.length - 1;
}

// Agents often print a diagram without its code fence. Put the fence back,
// so the Markdown reader sees a mermaid block and not a paragraph. Where the
// diagram ends is a guess, so the fence says "bare" and the drawing may stop
// sooner.
export function fenceDiagrams(text: string, info = "mermaid bare"): string {
  const lines = text.split(/\r\n?|\n/);
  const out: string[] = [];
  let fence: Fence | undefined;
  for (let i = 0; i < lines.length; i++) {
    fence = nextFence(fence, lines[i]);
    const end = fence ? undefined : diagramEnd(lines, i);
    if (end === undefined) {
      out.push(lines[i]);
      continue;
    }
    out.push("```" + info, ...lines.slice(i, end + 1), "```");
    i = end;
  }
  return out.join("\n");
}

// The letters and digits of a text, and where each one is in the text. An
// agent draws its reply without the marks of Markdown and breaks its lines
// to fit the screen, so only these are the same in what it wrote and in
// what the screen shows.
function letters(text: string): { text: string; at: number[] } {
  let found = "";
  const at: number[] = [];
  for (const { 0: letter, index } of text.matchAll(/[\p{L}\p{N}]/gu)) {
    const low = letter.toLowerCase();
    found += low;
    for (let unit = 0; unit < low.length; unit++) at.push(index);
  }
  return { text: found, at };
}

/** Fewer letters than this say too little to tell one reply from another. */
const probe = 40;

// A line that opens or closes a code block. The agent draws the name of
// the language of some blocks and not of others.
const fences = /^\s*(?:`{3,}|~{3,}).*$/gm;

/**
 * The most letters that an agent draws under its reply: how long the turn
 * took, its input box with a few words in it, and its hints.
 */
const under = 240;

// The mark that Claude Code and Codex draw before each thing they say or
// do. One under a reply says that the agent has gone on from it.
const goesOn = /^[ \t]*[⏺●•][ \t]+\S/m;

// A link, as its words and its address. An agent draws one of them or both.
const links = /\[([^\]\n]*)\]\(([^()\s]*)[^()\n]*\)/g;

const words = (text: string) =>
  text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const size = (words: string[]) => words.join("").length;

/** What an agent said and did, each from its mark to the next one. */
const parts = (screen: string) =>
  screen.split(new RegExp(`(?=${goesOn.source})`, "m"));

/**
 * The reply that a part of a screen shows, by its words in any order. An agent
 * folds the cells of a table side by side, which mixes their words, and it
 * draws a link its own way. Nearly all of the last words of the reply must be
 * there, with little text that is not from the reply.
 */
function replyByWords<Reply extends { text: string }>(
  replies: Reply[],
  part: string,
): Reply | undefined {
  const shown = words(part);
  const seen = new Set(shown);
  // A narrow cell also breaks a long word.
  const has = (word: string) =>
    seen.has(word) ||
    [...word].some(
      (_, at) => at && seen.has(word.slice(0, at)) && seen.has(word.slice(at)),
    );
  let found: Reply | undefined;
  let most = 0.9;
  for (const reply of replies) {
    const wrote = new Set(words(reply.text));
    if (size(shown.filter((word) => !wrote.has(word))) > under) continue;
    for (const drawn of ["$1", "$2"]) {
      const text = reply.text.replace(fences, "").replace(links, drawn);
      const last: string[] = [];
      for (const word of words(text).reverse())
        if (size(last) < 4 * probe) last.push(word);
      const share = size(last.filter(has)) / size(last);
      if (size(last) >= probe && share > most) [found, most] = [reply, share];
    }
  }
  return found;
}

/** Whether an agent drew a part of a screen. */
export const agentDrew = (screen: string) => goesOn.test(screen);

/**
 * The reply that ends a screen, of the replies that agents wrote last.
 * Stretches of letters from its end are on the screen, and under the place
 * where the reply then ends is little text and nothing more from the
 * agent. One stretch can differ, where the agent drew an address or a
 * label its own way. More that differ make it another reply, which ends
 * with the same words. A reply with more under it is an older one, or one
 * that the agent has gone on from. A short reply needs no document. When no
 * reply is there letter for letter, its words decide.
 */
export function replyOnScreen<Reply extends { text: string }>(
  replies: Reply[],
  screen: string,
): Reply | undefined {
  const shown = letters(screen);
  const ends = (wrote: string, left: number) => {
    const end = wrote.length - left;
    const at = shown.text.lastIndexOf(wrote.slice(end - probe, end));
    if (at < 0) return false;
    // The last letter of the reply on the screen, and what is under it.
    const last = Math.min(at + probe + left, shown.text.length) - 1;
    const rest = screen.slice(shown.at[last] + 1);
    return letters(rest).text.length <= under && !goesOn.test(rest);
  };
  let found: Reply | undefined;
  let most = 0;
  for (const reply of replies) {
    const wrote = letters(reply.text.replace(fences, "")).text;
    const count = Math.min(4, Math.floor(wrote.length / probe));
    const hits = Array.from({ length: count }, (_, at) => at * probe).filter(
      (left) => ends(wrote, left),
    ).length;
    // Of two replies that end the screen, the one with more of it there.
    if (hits > most && hits >= count - 1) [found, most] = [reply, hits];
  }
  return found ?? replyByWords(replies, parts(screen).at(-1)!);
}

/**
 * The names by which a link finds each heading, as GitHub makes them: "Risks
 * & costs" is "risks--costs". A heading with the text of one before it gets
 * a number.
 */
export function headingNames(headings: string[]): string[] {
  const seen = new Map<string, number>();
  return headings.map((heading) => {
    const name = heading
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
      .replaceAll(" ", "-");
    const count = seen.get(name) ?? 0;
    seen.set(name, count + 1);
    return count ? `${name}-${count}` : name;
  });
}

/**
 * The last of the replies that the output of a terminal holds, whatever is
 * under it. The end of the reply is there letter for letter, with the rest of
 * it above. As in replyOnScreen, one stretch of a long reply can differ, and
 * its words decide when no reply is there like that. When a reply of a few
 * words is the last one, or when two replies end in the same way, there is
 * none to show.
 */
export function replyAbove<Reply extends { text: string }>(
  replies: Reply[],
  output: string,
): Reply | undefined {
  const shown = letters(output);
  let found: Reply | undefined;
  let lowest = 0;
  for (const reply of replies) {
    const wrote = letters(reply.text.replace(fences, "")).text;
    const count = Math.min(4, Math.floor(wrote.length / probe));
    const tail = wrote.slice(-probe);
    const at = tail ? shown.text.lastIndexOf(tail) : -1;
    if (at < 0) continue;
    const end = at + tail.length;
    let hits = 1;
    for (let part = 1; part < count; part++) {
      const from = wrote.length - (part + 1) * probe;
      const place = at - part * probe;
      const near = shown.text.lastIndexOf(
        wrote.slice(from, from + probe),
        place,
      );
      // The agent draws a label or an address between two of them.
      if (place >= 0 && near >= 0 && place - near <= under) hits++;
    }
    if (count && hits < Math.max(Math.min(2, count), count - 1)) continue;
    // A few words can stand anywhere. The mark of the agent makes them a reply.
    const before = output.slice(0, shown.at[at]).slice(-8);
    if (!count && !/[⏺●•][^\p{L}\p{N}]*$/u.test(before)) continue;
    if (end > lowest) [found, lowest] = [count ? reply : undefined, end];
    else if (end === lowest && found?.text !== reply.text) found = undefined;
  }
  if (lowest) return found;
  for (const part of parts(output).reverse()) {
    const reply = replyByWords(replies, part);
    if (reply) return reply;
  }
}
