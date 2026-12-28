import type { IMarker, Terminal } from "@xterm/xterm";

const limit = 1000;

// How a row starts that has the field for a prompt of Claude Code or Codex, or
// a prompt that they printed.
const field = /^[❯›](\s|$)/;
const printed = /^[❯›]\s\S/;

type Agent = "claude-code" | "codex";
// How a person goes to another prompt in an agent that has the whole screen.
// Canopy cannot: only the agent has the rows above that screen.
const ownWay = (agent: Agent, back: boolean, mac: boolean) =>
  agent === "claude-code"
    ? `In Claude Code, press Ctrl+O, then ${back ? "{ for the previous" : "} for the next"} prompt.`
    : `In Codex, scroll ${back ? "up" : "down"}, or press ${mac ? "fn+F3" : "F3"} to find a prompt.`;

const ownFind = {
  "claude-code": () => "In Claude Code, press Ctrl+O, then /.",
  codex: (mac: boolean) => `In Codex, press ${mac ? "fn+F3" : "F3"}.`,
};

export function promptMarks(term: Terminal) {
  let marks: IMarker[] = [];
  // Above the first prompt of an agent, and above those of its later turns.
  // They are not among the marks of the shell, which say what a command
  // printed.
  let turns: IMarker[] = [];
  // Where the output of the last command starts (OSC 133 C), and the prompt
  // that came after it. No prompt yet: the command still runs.
  let output: IMarker | undefined;
  let ended: IMarker | undefined;
  // The agent that reported last and has not gone since.
  let agent: Agent | undefined;

  const handler = term.parser.registerOscHandler(133, (data) => {
    const [kind] = data.split(";");
    if (kind !== "A" && kind !== "C") return false;
    agent = undefined;
    const buffer = term.buffer.active;
    if (buffer.type !== "normal") return false;
    if (kind === "C") {
      output?.dispose();
      output = term.registerMarker();
      ended = undefined;
      return false;
    }

    const line = buffer.baseY + buffer.cursorY;
    marks = marks.filter((mark) => !mark.isDisposed && mark.line >= 0);
    let mark = marks.find((mark) => mark.line === line);
    if (!mark) {
      mark = term.registerMarker();
      if (mark) marks.push(mark);
      if (marks.length > limit) marks.shift()?.dispose();
    }
    if (output && !ended) ended = mark;
    // Observe prompt starts without blocking other OSC handlers.
    return false;
  });

  // An agent marks no prompts, but it says when it starts to work (OSC 7501).
  const reports = term.parser.registerOscHandler(7501, (data) => {
    const name = /(?:^|:)\s*app\s*=\s*([^:]*?)\s*(?::|$)/.exec(data)?.[1];
    if (name)
      agent = name === "claude-code" || name === "codex" ? name : undefined;
    if (/(^|:)\s*state\s*=\s*working\s*(:|$)/.test(data)) markTurn();
    return false;
  });

  // The next program that fills the screen can be another one.
  const left = term.buffer.onBufferChange(({ type }) => {
    if (type === "normal") agent = undefined;
  });

  const text = (line: number) =>
    term.buffer.active.getLine(line)?.translateToString(true) ?? "";

  // The prompt is still in the field, at the cursor. The agent then prints it
  // near that place and moves the field down, with every mark on it. So mark
  // the last text above the field, which stays.
  function markTurn() {
    const { type, baseY, cursorY } = term.buffer.active;
    if (type !== "normal") return;
    const cursor = baseY + cursorY;
    let line = cursor;
    while (line > baseY && !field.test(text(line))) line--;
    if (!field.test(text(line))) return;
    // The field has a line, which can hold a name, or blank rows above it.
    while (line > 0 && /^\s*(─{3}.*)?$/.test(text(--line)));
    const mark = term.registerMarker(line - cursor);
    if (mark) turns.push(mark);
    if (turns.length > limit) turns.shift()?.dispose();
  }

  const live = (all: IMarker[]) =>
    all.filter((mark) => !mark.isDisposed).map((mark) => mark.line);

  // The rows of the prompts that agents printed. An agent talks from its first
  // turn to the next prompt of the shell. Its prompts are read there, because
  // it says nothing of one that a person sent while it worked.
  function agentPrompts(last: number) {
    const buffer = term.buffer.active;
    const shell = live(marks);
    const rows: number[] = [];
    let end = -1;
    // A mark goes, and its line is -1, when its row left the buffer, or when
    // the agent cleared the buffer to print its talk again, as Codex does for
    // a new width. The talk then starts at the first row.
    for (const start of turns.map((mark) => mark.line).sort((a, b) => a - b)) {
      if (start < end) continue;
      end = Math.min(last + 1, ...shell.filter((line) => line > start));
      for (let line = Math.max(start, 0); line < end; line++)
        if (printed.test(buffer.getLine(line)!.translateToString(false, 0, 3)))
          rows.push(line);
    }
    return rows;
  }

  function clear() {
    for (const mark of [...marks, ...turns]) mark.dispose();
    marks = [];
    turns = [];
    output?.dispose();
    output = ended = undefined;
  }

  // RIS replaces xterm's normal buffer without a transport reset.
  const reset = term.parser.registerEscHandler({ final: "c" }, () => {
    clear();
    return false;
  });

  return {
    /** Clear the terminal. It keeps the row of the cursor and drops every
     * mark, also the one of the prompt that this row is a part of. */
    clearTerminal() {
      const some = () => live(marks).length > 0;
      const running = output && !ended;
      const prompt = term.buffer.active.type === "normal" && !running && some();
      term.clear();
      if (!prompt || some()) return;
      const mark = term.registerMarker();
      marks = mark ? [mark] : [];
    },
    /** Scroll to the previous (-1) or the next prompt. After the last one
     * comes the end of the output. False: there is none. Undefined: a program
     * has the whole screen, and Canopy does not have its prompts. */
    jump(direction: -1 | 1): boolean | undefined {
      const buffer = term.buffer.active;
      if (buffer.type !== "normal") return;
      const { baseY, viewportY } = buffer;

      // Marker lines move with xterm's buffer. Cursor movement can also
      // place a newer prompt above an older one.
      const lines = [...live(marks), ...agentPrompts(baseY)].filter(
        (line) => line >= 0 && line <= baseY,
      );
      const target =
        direction === -1
          ? Math.max(...lines.filter((line) => line < viewportY))
          : lines.length > 0 && viewportY < baseY
            ? Math.min(baseY, ...lines.filter((line) => line > viewportY))
            : -Infinity;
      if (target < 0) return false;
      term.scrollToLine(target);
      return true;
    },
    /** What to do in a program that has the whole screen, where `jump` finds
     * nothing. Undefined: Canopy does not know the program. */
    ownWay(direction: -1 | 1, mac: boolean) {
      return agent && ownWay(agent, direction === -1, mac);
    },
    /** How a person finds a word in an agent that has the whole screen, where
     * Find sees only that screen. Undefined in any other program. */
    ownFind(mac: boolean) {
      return agent && term.buffer.active.type === "alternate"
        ? ownFind[agent](mac)
        : undefined;
    },
    /** The buffer lines that the last finished command printed: from the
     * first line to the line of the prompt after it, which is not a part.
     * `cut` says that the first lines left the buffer. */
    lastOutput(): { start: number; end: number; cut: boolean } | undefined {
      if (term.buffer.active.type !== "normal") return;
      if (!output || !ended || ended.isDisposed) return;
      const end = ended.line;
      // An output longer than the buffer pushed out its own first line, and
      // each prompt before it.
      const cut = output.isDisposed;
      if (cut && marks.some((mark) => !mark.isDisposed && mark.line < end))
        return;
      const start = cut ? 0 : output.line;
      return start >= 0 && start < end ? { start, end, cut } : undefined;
    },
    clear,
    dispose() {
      handler.dispose();
      reports.dispose();
      left.dispose();
      reset.dispose();
      clear();
    },
  };
}
