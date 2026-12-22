import { Terminal } from "@xterm/xterm";
import { expect, test } from "vitest";
import { resetTerminal } from "./terminal-reset";

function write(term: Terminal, data: string) {
  return new Promise<void>((done) =>
    term.write(new TextEncoder().encode(data), done),
  );
}

test("a reset cancels pending title and device handlers before replay", async () => {
  for (const partial of [
    "\x1b]2;STALE",
    "\x1bP$qm",
    "\x1b]52;c;PRIVATE",
    "\x1b[2;",
  ]) {
    const term = new Terminal({ cols: 32, rows: 4 });
    const events: string[] = [];
    term.onTitleChange((title) => events.push(title));
    term.onData((data) => events.push(data));
    try {
      await write(term, partial);
      resetTerminal(term);
      await write(term, "history\x1b[0m\r\nnew");
      expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe(
        "history",
      );
      expect(term.buffer.active.getLine(1)?.translateToString(true)).toBe(
        "new",
      );
      expect(events).toEqual([]);
      await write(term, "\x1b]2;fresh\x07");
      expect(events).toEqual(["fresh"]);
    } finally {
      term.dispose();
    }
  }
});

test("resumed control strings absorb tails without executing them", async () => {
  for (const [resume, tail] of [
    ["\x1b]x", "2;PRIVATE\x07"],
    ["\x1bP0?", "$qm\x1b\\"],
    ["\x1bP0?", "ÜPRIVATE\x07MORE\x1b\\"],
    ["\x1b]x", "2;PRIVATE\x18"],
  ]) {
    const term = new Terminal({ cols: 32, rows: 4 });
    const events: string[] = [];
    term.onData((data) => events.push(data));
    term.onTitleChange((title) => events.push(title));
    try {
      resetTerminal(term);
      await write(term, "A" + resume);
      await write(term, tail + "B");
      expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe("AB");
      expect(events).toEqual([]);
    } finally {
      term.dispose();
    }
  }
});
