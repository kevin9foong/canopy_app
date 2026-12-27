import { afterEach, test, expect, vi } from "vitest";
import { inputWake, pump } from "./pump";
import type { Client } from "./client";

afterEach(() => {
  vi.useRealTimers();
});

test("acknowledge only rendered bytes and stop on shell exit", async () => {
  const trace: unknown[] = [];
  await pump(
    async (req) => {
      trace.push(req);
      if (req.kind !== "read") throw Error();
      return req.after === 2
        ? { kind: "ended" }
        : {
            kind: "frame",
            seq: (req.after ?? 0) + 1,
            reset: req.after === null,
            rows: 5,
            cols: 10,
            bytes: [65],
          };
    },
    async (frame) => {
      await Promise.resolve();
      trace.push(frame.reset);
    },
    () => true,
  );
  expect(trace).toEqual([
    { kind: "read", after: null },
    true,
    { kind: "read", after: 1 },
    false,
    { kind: "read", after: 2 },
  ]);
});

test("input interrupts idle sleep and speeds up polling briefly", async () => {
  vi.useFakeTimers();
  const { wake, sleep } = inputWake();
  const resumed = vi.fn();
  void sleep(25).then(resumed);
  await vi.advanceTimersByTimeAsync(10);
  expect(resumed).not.toHaveBeenCalled();
  wake();
  await vi.advanceTimersByTimeAsync(0);
  expect(resumed).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);

  await vi.advanceTimersByTimeAsync(40);
  void sleep(25).then(resumed);
  await vi.advanceTimersByTimeAsync(5);
  expect(resumed).toHaveBeenCalledTimes(2);

  await vi.advanceTimersByTimeAsync(5);
  void sleep(25).then(resumed);
  await vi.advanceTimersByTimeAsync(24);
  expect(resumed).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(resumed).toHaveBeenCalledTimes(3);
});

test("disposing an idle pump releases its pending wait", async () => {
  vi.useFakeTimers();
  const { sleep, dispose } = inputWake();
  const resumed = vi.fn();
  void sleep(25).then(resumed);
  expect(vi.getTimerCount()).toBe(1);
  dispose();
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(0);
  expect(resumed).toHaveBeenCalledOnce();
});

test("input during a draw keeps reads and deltas in order", async () => {
  vi.useFakeTimers();
  const { wake, sleep } = inputWake();
  const reads: (number | null)[] = [];
  const rendered: number[] = [];
  const done = pump(
    async (req) => {
      if (req.kind !== "read") throw Error();
      reads.push(req.after);
      const seq = reads.length;
      if (seq > 3) return { kind: "ended" };
      return {
        kind: "frame",
        seq,
        reset: seq === 1,
        rows: 5,
        cols: 10,
        bytes: seq === 1 ? [] : [seq],
      };
    },
    async (frame) => {
      if (frame.reset) await new Promise((resolve) => setTimeout(resolve, 10));
      rendered.push(...frame.bytes);
    },
    () => true,
    sleep,
  );
  await vi.advanceTimersByTimeAsync(1);
  wake();
  wake();
  await vi.advanceTimersByTimeAsync(8);
  expect(reads).toEqual([null]);
  await vi.advanceTimersByTimeAsync(6);
  expect(reads[1]).toBe(1);
  await vi.runAllTimersAsync();
  await done;
  expect(reads).toEqual([null, 1, 2, 3]);
  expect(rendered).toEqual([2, 3]);
});

function gate<T>() {
  let release!: (value: T) => void;
  const pending = new Promise<T>((resolve) => {
    release = resolve;
  });
  return { pending, release };
}

function frame(seq: number, bytes: number[] = [], reset = false) {
  return { kind: "frame" as const, rows: 5, cols: 10, seq, bytes, reset };
}

function quiet(seq: number) {
  return Array.from({ length: 4 }, () => frame(seq));
}

function scripted(frames: ReturnType<typeof frame>[]) {
  const reads: (number | null)[] = [];
  const client: Client = async (request) => {
    if (request.kind !== "read") throw Error();
    reads.push(request.after);
    return frames.shift() ?? { kind: "ended" };
  };
  const sleep = vi.fn(async (_ms: number) => {});
  return { client, reads, sleep };
}

test("wait after four unchanged reads and acknowledge output only after draw", async () => {
  const { client, reads, sleep } = scripted([
    frame(7, [], true),
    ...quiet(7),
    frame(9, [65, 66]),
    ...quiet(9),
    frame(9, [], true),
    ...quiet(9),
  ]);
  const waiting = gate<void>();
  const wake = gate<boolean>();
  const drawing = gate<void>();
  const rendered = gate<void>();
  const waitOutput = vi.fn(async (after: number) => {
    if (after === 7) {
      waiting.release();
      return wake.pending;
    }
    return true;
  });
  const drawn: number[][] = [];
  const done = pump(
    Object.assign(client, { waitOutput }),
    async ({ bytes }) => {
      if (bytes.length) {
        drawing.release();
        await rendered.pending;
      }
      drawn.push([...bytes]);
    },
    () => true,
    sleep,
  );
  await Promise.race([waiting.pending, drawing.pending, done]);
  expect(waitOutput.mock.calls).toEqual([[7]]);
  expect(reads).toEqual([null, 7, 7, 7, 7]);
  expect(sleep.mock.calls.flat()).toEqual([25, 25, 25, 25]);
  wake.release(true);
  await Promise.race([drawing.pending, done]);
  expect(reads).toEqual([null, 7, 7, 7, 7, 7]);
  expect(drawn).toEqual([[]]);
  rendered.release();
  await done;
  expect(drawn).toEqual([[], [65, 66], []]);
  expect(waitOutput.mock.calls).toEqual([[7], [9], [9]]);
  expect(reads.slice(6)).toEqual(Array(10).fill(9));
  expect(sleep.mock.calls.flat()).toEqual([
    25, 25, 25, 25, 0, 25, 25, 25, 25, 25, 25, 25,
  ]);
});

test("a timeout reads again and can wait again at the same sequence", async () => {
  const { client, sleep } = scripted([
    frame(4, [65], true),
    ...quiet(4),
    frame(4),
  ]);
  const waitOutput = vi.fn(async (_after: number) => true);
  await pump(
    Object.assign(client, { waitOutput }),
    async () => {},
    () => true,
    sleep,
  );
  expect(waitOutput.mock.calls).toEqual([[4], [4]]);
  expect(sleep.mock.calls.flat()).toEqual([0, 25, 25, 25]);
});

test.each(["missing", "declined"])(
  "keep polling when wait is %s",
  async (mode) => {
    const { client, reads, sleep } = scripted([
      frame(5, [65], true),
      ...quiet(5),
    ]);
    const waitOutput = vi.fn(async (_after: number) => false);
    if (mode === "declined") Object.assign(client, { waitOutput });
    await pump(
      client,
      async () => {},
      () => true,
      sleep,
    );
    expect(waitOutput.mock.calls).toEqual(mode === "declined" ? [[5]] : []);
    expect(sleep.mock.calls.flat()).toEqual([0, 25, 25, 25, 25]);
    expect(reads).toEqual([null, 5, 5, 5, 5, 5]);
  },
);

test("an empty frame with a new sequence breaks the idle streak", async () => {
  const { client, reads, sleep } = scripted([
    frame(2, [], true),
    frame(2),
    frame(2),
    frame(2),
    frame(6),
    ...quiet(6),
  ]);
  const waitOutput = vi.fn(async (_after: number) => true);
  await pump(
    Object.assign(client, { waitOutput }),
    async () => {},
    () => true,
    sleep,
  );
  expect(reads).toEqual([null, 2, 2, 2, 2, 6, 6, 6, 6, 6]);
  expect(waitOutput.mock.calls).toEqual([[6]]);
  expect(sleep.mock.calls.flat()).toEqual(Array(8).fill(25));
});

test("disposing during a pending wait prevents another read", async () => {
  const { client, reads, sleep } = scripted([frame(3, [], true), ...quiet(3)]);
  let active = true;
  const waiting = gate<void>();
  const wake = gate<boolean>();
  const waitOutput = () => {
    waiting.release();
    return wake.pending;
  };
  const done = pump(
    Object.assign(client, { waitOutput }),
    async () => {},
    () => active,
    sleep,
  );
  await Promise.race([waiting.pending, done]);
  active = false;
  wake.release(true);
  await done;
  expect(reads).toEqual([null, 3, 3, 3, 3]);
});
