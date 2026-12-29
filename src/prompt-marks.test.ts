import { Terminal } from "@xterm/xterm";
import { expect, test } from "vitest";
import claude from "../tests/fixtures/claude-inline.vt?raw";
import codex from "../tests/fixtures/codex-inline.vt?raw";
import { promptMarks } from "./prompt-marks";

function marker(line: number) {
  const listeners = new Set<() => void>();
  return {
    line,
    isDisposed: false,
    onDispose(listener: () => void) {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    dispose() {
      this.isDisposed = true;
      this.line = -1;
      listeners.forEach((listener) => listener());
      listeners.clear();
    },
  };
}

function fixture() {
  const normal = { type: "normal", baseY: 0, viewportY: 0, cursorY: 0 };
  const alternate = { ...normal, type: "alternate" };
  const buffer = {
    normal,
    alternate,
    active: normal,
    onBufferChange: () => ({ dispose() {} }),
  };
  const markers: ReturnType<typeof marker>[] = [];
  const handlers = new Map<number, (data: string) => unknown>();
  let reset: (() => boolean) | undefined;
  const term = {
    buffer,
    parser: {
      registerEscHandler(id: { final: string }, callback: typeof reset) {
        expect(id).toEqual({ final: "c" });
        reset = callback;
        return {
          dispose: () => {
            reset = undefined;
          },
        };
      },
      registerOscHandler(id: number, callback: (data: string) => unknown) {
        handlers.set(id, callback);
        return { dispose: () => handlers.delete(id) };
      },
    },
    registerMarker(offset = 0) {
      const mark = marker(buffer.active.baseY + buffer.active.cursorY + offset);
      markers.push(mark);
      return mark;
    },
    scrollToLine(line: number) {
      normal.viewportY = line;
    },
    scrollToBottom() {
      normal.viewportY = normal.baseY;
    },
  };
  const prompts = promptMarks(term as unknown as Terminal);
  function emit(row: number, data = "A") {
    buffer.active.cursorY = row - buffer.active.baseY;
    return handlers.get(133)?.(data);
  }
  function bottom(row: number) {
    normal.baseY = normal.viewportY = row;
  }
  return {
    prompts,
    emit,
    bottom,
    normal,
    buffer,
    markers,
    reset: () => reset?.(),
    listening: () => handlers.size > 0 || !!reset,
  };
}

test("only OSC 133 A and A with parameters create normal screen marks", () => {
  const { prompts, emit, bottom, normal, buffer, markers } = fixture();
  for (const data of ["", "a", "AA", " A", "A:", "B", "CC", "D;0"])
    emit(1, data);
  expect(markers).toHaveLength(0);
  emit(2);
  expect(emit(4, "A;cl=m")).toBe(false);
  emit(2, "A;");
  expect(
    markers
      .filter((m) => !m.isDisposed)
      .map((m) => m.line)
      .sort(),
  ).toEqual([2, 4]);
  bottom(10);
  buffer.active = buffer.alternate;
  expect(emit(6)).toBe(false);
  // A program that has the whole screen gets the key.
  expect(prompts.jump(-1)).toBeUndefined();
  expect(prompts.jump(1)).toBeUndefined();
  expect(normal.viewportY).toBe(10);
  buffer.active = normal;
  expect(prompts.jump(-1)).toBe(true);
  expect(normal.viewportY).toBe(4);
});

test("jumps use strict row order from the current viewport and stop at the ends", () => {
  const { prompts, emit, bottom, normal } = fixture();
  emit(9);
  emit(0);
  emit(4);
  bottom(12);
  function jump(direction: -1 | 1, target: number) {
    expect(prompts.jump(direction)).toBe(true);
    expect(normal.viewportY).toBe(target);
  }
  jump(-1, 9);
  jump(-1, 4);
  jump(-1, 0);
  expect(prompts.jump(-1)).toBe(false);
  jump(1, 4);
  normal.viewportY = 6;
  jump(1, 9);
  jump(1, 12);
  expect(prompts.jump(1)).toBe(false);
});

test("a jump finds nothing without scrollback or a reachable prompt", () => {
  const { prompts, emit, bottom, normal } = fixture();
  bottom(2);
  expect(prompts.jump(-1)).toBe(false);
  emit(5);
  expect(prompts.jump(1)).toBe(false);
  expect(prompts.jump(-1)).toBe(false);
  bottom(5);
  normal.viewportY = 1;
  expect(prompts.jump(1)).toBe(true);
  expect(normal.viewportY).toBe(5);
  prompts.clear();
  bottom(0);
  emit(0);
  expect(prompts.jump(-1)).toBe(false);
  expect(prompts.jump(1)).toBe(false);
});

test("trimmed marks disappear and surviving marks follow xterm line changes", () => {
  const { prompts, emit, bottom, normal, markers } = fixture();
  emit(2);
  emit(7);
  bottom(12);
  markers[0].dispose();
  markers[1].line -= 3;
  bottom(9);
  expect(prompts.jump(-1)).toBe(true);
  expect(normal.viewportY).toBe(4);
  markers[1].dispose();
  expect(prompts.jump(-1)).toBe(false);
  expect(prompts.jump(1)).toBe(false);
});

test("the view retains at most 1000 live prompts and releases the oldest", () => {
  const { emit, bottom, markers, normal, prompts } = fixture();
  for (let row = 0; row <= 1000; row++) {
    bottom(row);
    emit(row);
  }
  expect(markers[0].isDisposed).toBe(true);
  expect(markers.filter((m) => !m.isDisposed)).toHaveLength(1000);
  normal.viewportY = 0;
  expect(prompts.jump(1)).toBe(true);
  expect(normal.viewportY).toBe(1);
});

test("clear preserves OSC registration while disposal releases marks and handler", () => {
  const { emit, bottom, markers, prompts, listening } = fixture();
  emit(1);
  emit(2);
  bottom(8);
  prompts.clear();
  expect(markers.every((m) => m.isDisposed)).toBe(true);
  expect(prompts.jump(-1)).toBe(false);
  emit(10);
  bottom(12);
  expect(prompts.jump(-1)).toBe(true);
  prompts.dispose();
  expect(listening()).toBe(false);
  expect(markers.every((m) => m.isDisposed)).toBe(true);
  expect(prompts.jump(-1)).toBe(false);
});

test("RIS disposes old buffer markers and lets xterm reset before new prompts", () => {
  const { emit, bottom, markers, prompts, reset } = fixture();
  emit(1);
  bottom(8);
  expect(reset()).toBe(false);
  expect(markers[0].isDisposed).toBe(true);
  expect(prompts.jump(-1)).toBe(false);
  emit(9);
  bottom(14);
  expect(prompts.jump(-1)).toBe(true);
  prompts.dispose();
  expect(reset()).toBeUndefined();
});

test("the last output runs from the command's start to the next prompt", () => {
  const { prompts, emit, buffer, normal } = fixture();
  emit(0);
  expect(prompts.lastOutput()).toBeUndefined();
  // The command prints rows 1 to 3 and still runs.
  emit(1, "C");
  expect(prompts.lastOutput()).toBeUndefined();
  emit(4);
  expect(prompts.lastOutput()).toEqual({ start: 1, end: 4, cut: false });
  // An empty Enter makes a prompt, and no output.
  emit(5);
  expect(prompts.lastOutput()).toEqual({ start: 1, end: 4, cut: false });
  buffer.active = buffer.alternate;
  expect(prompts.lastOutput()).toBeUndefined();
  buffer.active = normal;
  // A command that prints nothing has no output to show.
  emit(6, "C;extra");
  emit(6);
  expect(prompts.lastOutput()).toBeUndefined();
  emit(7, "C");
  emit(9);
  expect(prompts.lastOutput()).toEqual({ start: 7, end: 9, cut: false });
  prompts.clear();
  expect(prompts.lastOutput()).toBeUndefined();
});

test("an output that pushed out its own start runs from the first line", () => {
  const { prompts, emit, markers } = fixture();
  emit(0);
  emit(1, "C");
  emit(9);
  const [prompt, output] = markers;
  // The line went away and the prompt above it did not: a new width wrapped
  // the text again, and where the output starts is not known.
  output.dispose();
  expect(prompts.lastOutput()).toBeUndefined();
  prompt.dispose();
  expect(prompts.lastOutput()).toEqual({ start: 0, end: 9, cut: true });
});

const write = (term: Terminal, data: string) =>
  new Promise<void>((done) => term.write(data, done));

const shellPrompt = "\r\n\x1b]133;A\x07% ";
const run = (command: string) => command + "\r\n\x1b]133;C\x07";

/** A real terminal of 60 columns and 16 rows, the size of the recordings. */
async function terminal(data: string) {
  const term = new Terminal({
    cols: 60,
    rows: 16,
    scrollback: 1000,
    allowProposedApi: true,
  });
  const prompts = promptMarks(term);
  await write(term, data);
  const top = () =>
    term.buffer.active
      .getLine(term.buffer.active.viewportY)!
      .translateToString(true)
      .trimEnd();
  /** Jump until there is no prompt left, and list the first row of each. */
  const walk = (direction: -1 | 1) => {
    const seen: string[] = [];
    while (seen.length < 20 && prompts.jump(direction)) seen.push(top());
    return seen;
  };
  return { term, prompts, walk, top };
}

// Claude Code and Codex, recorded with their inline display from the start to
// the end. The first prompt has one row, the second wraps, the third is a
// paste of three lines, and the last was sent while the agent worked.
const asked = [
  "Prompt number 1: one row",
  "Prompt number 2: a long line that wraps a long line that",
  "Prompt number 3: pasted",
  "Prompt number 4: typed while it worked",
];

for (const [name, data, sign] of [
  ["Claude Code", claude, "❯ "],
  ["Codex", codex, "› "],
]) {
  const rows = asked.map((text) => sign + text);
  const newest = [...rows].reverse();

  test(`${name}: latest turn`, async () => {
    const { prompts } = await terminal(data);
    const answer = name === "Codex" ? 5 : 4;
    expect(prompts.details(true).result).toMatch(
      new RegExp(
        `^Answer ${answer} starts here.*End of answer ${answer}\\.$`,
        "s",
      ),
    );
    expect(prompts.details(true).prompt).toBe(asked[3]);
  });

  test(`${name}: jumps go to the first row of each prompt`, async () => {
    const { term, prompts, walk } = await terminal(data);
    expect(walk(-1)).toEqual(newest);
    // The end of the output comes after the last prompt.
    expect(walk(1).slice(0, -1)).toEqual(rows.slice(1));
    const { viewportY, baseY } = term.buffer.active;
    expect(viewportY).toBe(baseY);
    prompts.clear();
    expect(walk(-1)).toEqual([]);
  });

  // Codex does this when the pane gets another width.
  test(`${name}: jumps find a talk that it printed again`, async () => {
    const { term, walk } = await terminal(data);
    const talk = Array.from({ length: term.buffer.active.length }, (_, row) =>
      term.buffer.active.getLine(row)!.translateToString(true),
    );
    const drop = "\x1b[r\x1b[H\x1b[2J\x1b[3J\x1b[H";
    await write(term, drop + talk.join("\r\n"));
    expect(walk(-1)).toEqual(newest);
  });

  test(`${name}: the shell around it keeps its marks`, async () => {
    // The recording starts at the top of the screen.
    const session = "\r\n".repeat(16) + "\x1b[H" + data;
    const { term, prompts, walk } = await terminal(
      shellPrompt + run("agent") + session + shellPrompt,
    );
    const row = (line: number) =>
      term.buffer.active.getLine(line)?.translateToString(true);
    const { start: first, end: last } = prompts.lastOutput()!;
    expect([row(first - 1), row(last)]).toEqual(["% agent", "% "]);
    // A line that looks like a prompt is one only while an agent talks.
    const lines = (sign + "output\r\n").repeat(30);
    await write(term, run("build") + lines + shellPrompt);
    const { start, end } = prompts.lastOutput()!;
    expect(end - start).toBe(31);
    expect(walk(-1)).toEqual(["% build", ...newest, "% agent"]);
  });
}

test("Tasks reads only the last marked command and its completed output", async () => {
  const { term, prompts } = await terminal(
    shellPrompt + run("first") + "old" + shellPrompt + run("build"),
  );
  expect(prompts.details(false)).toMatchObject({
    prompt: "% build",
    result: undefined,
  });
  await write(term, "passed" + shellPrompt + "unsent");
  expect(prompts.details(false)).toMatchObject({
    prompt: "% build",
    result: "passed",
  });
  prompts.clear();
  expect(prompts.details(false)).toEqual({});
});

test("Tasks skips the input field and keeps a reply after its prompt scrolls away", async () => {
  const { prompts } = await terminal("• All tests passed.\r\n\r\n› unsent");
  expect(prompts.details(true)).toEqual({
    result: "All tests passed.",
    prompt: undefined,
  });
});

const working = "\x1b]7501;state=working:app=agent\x07";
const long = "\r\nwork".repeat(20);
// The field of an agent, at the end of what it printed.
const typed = (text: string) => `\r\n\r\n❯ ${text}`;

test("a question in the middle of a turn adds no prompt", async () => {
  const { walk } = await terminal(
    typed("first") +
      working +
      long +
      "\x1b]7501;state=blocked:app=agent\x07\r\n  ❯ 1. Yes" +
      working +
      long +
      typed("second") +
      working +
      long,
  );
  expect(walk(-1)).toEqual(["❯ second", "❯ first"]);
});

test("the next agent has its own prompts after one that was stopped", async () => {
  const agent = (text: string) =>
    shellPrompt + run("agent") + typed(text) + working + long;
  const { walk } = await terminal(agent("first") + agent("second"));
  expect(walk(-1)).toEqual(["❯ second", "% agent", "❯ first", "% agent"]);
});

test("a cleared screen has only the prompts of the shell, one stop for each", async () => {
  const shell = (command: string) =>
    "\x1b]133;A\x07~/code\r\n❯ " + run(command) + long + "\r\n";
  const { walk } = await terminal(
    shell("agent") + typed("first") + working + long + "\r\n",
  );
  expect(walk(-1)).toEqual(["❯ first", "~/code"]);
  const cleared = await terminal(
    shell("agent") +
      typed("first") +
      working +
      long +
      "\x1b[H\x1b[2J\x1b[3J" +
      shell("one") +
      shell("two"),
  );
  expect(cleared.walk(-1)).toEqual(["~/code", "~/code"]);
});

test("an agent on the alternate screen leaves no marks behind", async () => {
  const { term, prompts } = await terminal(
    long + "\x1b[?1049h" + typed("first") + working,
  );
  expect(prompts.jump(-1)).toBeUndefined();
  await write(term, "\x1b[?1049l");
  expect(prompts.jump(-1)).toBe(false);
});

test("a full-screen agent has its own way to a prompt, until it goes", async () => {
  const says = (app: string) => `\x1b]7501;state=idle:app=${app}\x07`;
  const { term, prompts } = await terminal("\x1b[?1049h" + says("claude-code"));
  expect(prompts.jump(-1)).toBeUndefined();
  expect(prompts.ownWay(-1, true)).toContain("press Ctrl+O, then {");
  expect(prompts.ownWay(1, true)).toContain("press Ctrl+O, then }");
  expect(prompts.ownFind(true)).toContain("press Ctrl+O, then /");
  await write(term, says("codex"));
  expect(prompts.ownWay(-1, true)).toContain("fn+F3");
  expect(prompts.ownWay(-1, false)).toContain("press F3");
  expect(prompts.ownFind(true)).toContain("fn+F3");
  expect(prompts.ownFind(false)).toContain("press F3");
  // The next program that fills the screen is an editor.
  await write(term, "\x1b[?1049l\x1b[?1049h");
  expect(prompts.ownWay(-1, true)).toBeUndefined();
  expect(prompts.ownFind(true)).toBeUndefined();
  await write(term, says("codex") + says("other"));
  expect(prompts.ownWay(-1, true)).toBeUndefined();
  // In its inline display the agent leaves its talk to the terminal, where
  // Find sees all of it.
  await write(term, "\x1b[?1049l" + says("codex"));
  expect(prompts.ownFind(true)).toBeUndefined();
});

test("the prompt above the view is named while its agent runs", async () => {
  const says = "\x1b]7501;state=working:app=claude-code\x07";
  const { term, prompts } = await terminal(
    shellPrompt + run("claude") + typed("fix the login") + says + long,
  );
  expect(prompts.earlier()).toBe("fix the login");
  await write(term, typed("add a test") + says);
  // The newest prompt is in view, so the one before is above it.
  expect(prompts.earlier()).toBe("fix the login");
  await write(term, long);
  expect(prompts.earlier()).toBe("add a test");
  prompts.jump(-1);
  expect(prompts.earlier()).toBe("fix the login");
  prompts.jump(-1);
  expect(prompts.earlier()).toBeUndefined();
  term.scrollToBottom();
  await write(term, shellPrompt);
  expect(prompts.earlier()).toBeUndefined();
});

test("a terminal that is drawn again keeps the prompts of its agent", async () => {
  const says = "\x1b]7501;state=working:app=claude-code\x07";
  const { term, prompts, walk } = await terminal(typed("first") + says + long);
  prompts.redraw(() => term.reset());
  await write(term, "❯ first" + long + "\r\n❯ second" + long);
  expect(prompts.earlier()).toBe("second");
  expect(walk(-1)).toEqual(["❯ second", "❯ first"]);
  // With no agent, a row that looks like a prompt is output.
  await write(term, shellPrompt);
  prompts.redraw(() => term.reset());
  await write(term, "❯ first" + long);
  expect(walk(-1)).toEqual([]);
});

const click = "\x1b[<0;6;1M\x1b[<0;6;1m";
const wheel = "\x1b[<64;6;2M".repeat(3);
const codexScreen = (first: string) =>
  "\x1b[?1049h\x1b[?1000;1006h\x1b]7501;state=idle:app=codex\x07\x1b[H\x1b[2J" +
  first;

test("Codex with the whole screen goes to the prompt on its first row", async () => {
  const { term, prompts } = await terminal(codexScreen("› first\r\n  60"));
  const sent: string[] = [];
  const reach = () => prompts.reach((data) => sent.push(data));
  expect(prompts.earlier()).toBe("");
  expect(await reach()).toBe(true);
  expect(sent).toEqual([click]);

  // It leaves a blank row above the prompt that it went to. The wheel brings
  // the one before to the first row.
  await write(term, "\x1b[H\x1b[2J\r\n› second");
  expect(prompts.earlier()).toBe("");
  const reached = reach();
  expect(await reach()).toBe(true);
  expect(sent.splice(0)).toEqual([click, wheel]);
  await write(term, "\x1b[H\x1b[2J› first");
  expect(await reached).toBe(true);
  expect(sent.splice(0)).toEqual([click]);

  // Above the first prompt is only the name of Codex.
  await write(term, "\x1b[H\x1b[2J  OpenAI Codex\r\n\r\n› first");
  expect(prompts.earlier()).toBeUndefined();
  expect(await reach()).toBe(false);
  expect(sent).toEqual([wheel]);
});

test("only Codex gets the pointer, and only when it takes it", async () => {
  const { term, prompts } = await terminal(codexScreen("› first"));
  const none = () => {
    throw Error("sent");
  };
  await write(term, "\x1b[?1000l");
  expect(prompts.reach(none)).toBeUndefined();
  expect(prompts.earlier()).toBeUndefined();
  await write(term, "\x1b[?1000h\x1b]7501;state=idle:app=claude-code\x07");
  expect(prompts.reach(none)).toBeUndefined();
});
