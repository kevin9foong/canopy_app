import { terminalDetails } from "./terminal-details";
import type { IMarker, Terminal } from "@xterm/xterm";

const limit = 1000;

// How a row starts that has the field for a prompt of Claude Code or Codex, or
// a prompt that they printed.
const field = /^[❯›](\s|$)/;
const printed = /^[❯›]\s\S/;

// Codex keeps the prompt of the turn in view on its first row, and a click on
// it goes to that prompt. Past the prompt, the one before takes the row.
const clickFirstRow = "\x1b[<0;6;1M\x1b[<0;6;1m";
const wheelUp = "\x1b[<64;6;2M".repeat(3);
/** How long Codex gets to draw after the wheel. */
const drawTime = 400;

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

  /** A prompt that an agent printed on a row of the screen. */
  const onScreen = (row: number) =>
    printed.test(text(term.buffer.active.baseY + row));

  /** Codex has the whole screen and takes the pointer. */
  const codexScreen = () =>
    agent === "codex" &&
    term.buffer.active.type === "alternate" &&
    term.modes.mouseTrackingMode !== "none";

  let reaching = false;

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
      const cell = buffer.getNullCell();
      for (let line = Math.max(start, 0); line < end; line++) {
        const row = buffer.getLine(line)!;
        // This runs while an agent prints. Most rows end at the first cell.
        if (!/[❯›]/.test(row.getCell(0, cell)!.getChars())) continue;
        if (printed.test(row.translateToString(false, 0, 3))) rows.push(line);
      }
    }
    return rows;
  }

  // Marker lines move with xterm's buffer. Cursor movement can also place a
  // newer prompt above an older one.
  function reachable() {
    const { baseY } = term.buffer.active;
    const inBuffer = (line: number) => line >= 0 && line <= baseY;
    return {
      shell: live(marks).filter(inBuffer),
      agent: agentPrompts(baseY).filter(inBuffer),
    };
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
      const { shell, agent } = reachable();
      const lines = [...shell, ...agent];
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
    /** The prompt of the running agent that `jump(-1)` goes to, or "" when
     * the agent shows its words itself. Undefined: there is none. */
    earlier(): string | undefined {
      if (codexScreen()) return onScreen(0) || onScreen(1) ? "" : undefined;
      const { type, viewportY } = term.buffer.active;
      if (!agent || type !== "normal") return;
      const lines = reachable();
      const above = (all: number[]) =>
        Math.max(-1, ...all.filter((line) => line < viewportY));
      const line = above(lines.agent);
      if (line < 0 || line < above(lines.shell)) return;
      return text(line).slice(1).trim();
    },
    /** Go to the previous prompt in Codex when it has the whole screen, as
     * the pointer does it. Undefined: another program has the screen. */
    reach(send: (data: string) => void): Promise<boolean> | undefined {
      if (!codexScreen()) return;
      const click = () => {
        send(clickFirstRow);
        return true;
      };
      if (onScreen(0)) return Promise.resolve(click());
      // A key that repeats does not start a second one.
      if (reaching) return Promise.resolve(true);
      reaching = true;
      send(wheelUp);
      return new Promise((done) => {
        const end = (found: boolean) => {
          reaching = false;
          clearTimeout(late);
          drew.dispose();
          done(found);
        };
        const late = setTimeout(() => end(false), drawTime);
        const drew = term.onWriteParsed(() => {
          if (codexScreen() && onScreen(0)) end(click());
        });
      });
    },
    /** Draw the terminal again from the start. The marks go. The agent that
     * runs stays, and its talk can then start at the first row. */
    redraw(reset: () => void) {
      const was = agent;
      const talked = was && turns.length > 0;
      clear();
      reset();
      agent = was;
      const mark = talked && term.registerMarker();
      if (!mark) return;
      mark.dispose();
      turns.push(mark);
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
    details(isAgent: boolean) {
      const start = output?.line;
      return terminalDetails(
        term,
        isAgent,
        start === undefined
          ? undefined
          : {
              prompt: live(marks)
                .reverse()
                .find((line) => line < start),
              start,
              end: ended && !ended.isDisposed ? ended.line : undefined,
            },
      );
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
