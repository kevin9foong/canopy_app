import type { Terminal } from "@xterm/xterm";
import { expect, test } from "vitest";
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
  const buffer = { normal, alternate, active: normal };
  const markers: ReturnType<typeof marker>[] = [];
  let handler: ((data: string) => unknown) | undefined;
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
      registerOscHandler(id: number, callback: typeof handler) {
        expect(id).toBe(133);
        handler = callback;
        return {
          dispose: () => {
            handler = undefined;
          },
        };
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
    return handler?.(data);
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
    listening: () => !!handler || !!reset,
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
  expect(prompts.jump(-1)).toBe(false);
  expect(prompts.jump(1)).toBe(false);
  expect(normal.viewportY).toBe(10);
  buffer.active = normal;
  expect(prompts.jump(-1)).toBe(true);
  expect(normal.viewportY).toBe(4);
});

test("jumps use strict row order from the current viewport and consume boundaries", () => {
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
  jump(-1, 0);
  jump(1, 4);
  normal.viewportY = 6;
  jump(1, 9);
  jump(1, 12);
  jump(1, 12);
});

test("keys pass through without scrollback or a reachable prompt", () => {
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
