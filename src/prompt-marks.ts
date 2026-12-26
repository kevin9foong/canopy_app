import type { IMarker, Terminal } from "@xterm/xterm";

const limit = 1000;

export function promptMarks(term: Terminal) {
  let marks: IMarker[] = [];
  // Where the output of the last command starts (OSC 133 C), and the prompt
  // that came after it. No prompt yet: the command still runs.
  let output: IMarker | undefined;
  let ended: IMarker | undefined;

  const handler = term.parser.registerOscHandler(133, (data) => {
    const [kind] = data.split(";");
    if (kind !== "A" && kind !== "C") return false;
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

  function clear() {
    for (const mark of marks) {
      if (!mark.isDisposed) mark.dispose();
    }
    marks = [];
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
      const live = () => marks.some((mark) => !mark.isDisposed);
      const running = output && !ended;
      const prompt = term.buffer.active.type === "normal" && !running && live();
      term.clear();
      if (!prompt || live()) return;
      const mark = term.registerMarker();
      marks = mark ? [mark] : [];
    },
    jump(direction: -1 | 1): boolean {
      const buffer = term.buffer.active;
      if (buffer.type !== "normal") return false;
      const { baseY, viewportY } = buffer;
      if (baseY === 0) return false;

      // Marker lines move with xterm's buffer. Cursor movement can also
      // place a newer prompt above an older one.
      let usable = false;
      let target = direction === 1 ? baseY : -1;
      for (const mark of marks) {
        const line = mark.line;
        if (mark.isDisposed || line < 0 || line > baseY) continue;
        usable = true;
        if (direction === -1 && line < viewportY)
          target = Math.max(target, line);
        if (direction === 1 && line > viewportY)
          target = Math.min(target, line);
      }
      if (!usable) return false;
      if (target >= 0 && target !== viewportY) term.scrollToLine(target);
      return true;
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
      reset.dispose();
      clear();
    },
  };
}
