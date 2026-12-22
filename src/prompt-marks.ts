import type { IMarker, Terminal } from "@xterm/xterm";

const limit = 1000;

export function promptMarks(term: Terminal) {
  let marks: IMarker[] = [];

  const handler = term.parser.registerOscHandler(133, (data) => {
    if (data !== "A" && !data.startsWith("A;")) return false;
    const buffer = term.buffer.active;
    if (buffer.type !== "normal") return false;

    const line = buffer.baseY + buffer.cursorY;
    marks = marks.filter((mark) => !mark.isDisposed && mark.line >= 0);
    if (!marks.some((mark) => mark.line === line)) {
      const mark = term.registerMarker();
      if (mark) marks.push(mark);
      if (marks.length > limit) marks.shift()?.dispose();
    }
    // Observe prompt starts without blocking other OSC handlers.
    return false;
  });

  function clear() {
    for (const mark of marks) {
      if (!mark.isDisposed) mark.dispose();
    }
    marks = [];
  }

  // RIS replaces xterm's normal buffer without a transport reset.
  const reset = term.parser.registerEscHandler({ final: "c" }, () => {
    clear();
    return false;
  });

  return {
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
    clear,
    dispose() {
      handler.dispose();
      reset.dispose();
      clear();
    },
  };
}
