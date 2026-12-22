import { afterEach, expect, test, vi } from "vitest";
import type { Client } from "./client";
import { sendInput, watchInput } from "./input";
import { inputWake, pump } from "./pump";

afterEach(() => {
  vi.useRealTimers();
});

async function parked() {
  vi.useFakeTimers();
  const input = inputWake();
  let notify!: (ready: boolean) => void;
  const pending = new Promise<boolean>((resolve) => {
    notify = resolve;
  });
  const waitOutput = vi.fn((_after: number) => new Promise<boolean>(() => {}));
  waitOutput.mockReturnValueOnce(pending);
  const reads: (number | null)[] = [];
  const drawn: number[] = [];
  let active = true;
  let seq = 7;
  let blocked: Promise<void> | undefined;
  const client: Client = async (request) => {
    if (request.kind === "input") {
      seq = 8;
      return { kind: "ok" };
    }
    if (request.kind !== "read") throw Error();
    const { after } = request;
    reads.push(after);
    if (blocked) await blocked;
    return {
      kind: "frame",
      rows: 5,
      cols: 10,
      reset: after === null,
      seq,
      bytes: after === 7 && seq === 8 ? [65] : [],
    };
  };
  client.waitOutput = waitOutput;
  const settled = vi.fn();
  void pump(
    client,
    async ({ bytes }) => {
      drawn.push(...bytes);
    },
    () => active,
    input.sleep,
    input,
  ).then(settled);
  await vi.advanceTimersByTimeAsync(150);
  expect(reads).toEqual([null, 7, 7, 7, 7]);
  expect(waitOutput.mock.calls).toEqual([[7]]);
  return {
    input,
    client,
    notify,
    waitOutput,
    reads,
    drawn,
    settled,
    echo() {
      seq = 8;
    },
    blockRead() {
      let resume!: () => void;
      blocked = new Promise<void>((resolve) => {
        resume = resolve;
      });
      return resume;
    },
    dispose() {
      active = false;
      input.dispose();
    },
  };
}

test("acknowledged input resumes reads while the output notification stalls", async () => {
  const p = await parked();
  p.input.wake();
  await vi.advanceTimersByTimeAsync(2);
  expect(p.reads.length).toBeGreaterThan(5);
  await vi.advanceTimersByTimeAsync(39);
  p.echo();
  await vi.advanceTimersByTimeAsync(3);
  expect(p.drawn).toEqual([65]);
  expect(p.waitOutput).toHaveBeenCalledOnce();
  p.dispose();
});

test("repeated input returns to idle without registering another pending wait", async () => {
  const p = await parked();
  for (let i = 0; i < 3; i++) {
    const count = p.reads.length;
    p.input.wake();
    await vi.advanceTimersByTimeAsync(70);
    expect(p.reads.length).toBeGreaterThan(count);
    const idle = p.reads.length;
    await vi.advanceTimersByTimeAsync(30);
    expect(p.reads).toHaveLength(idle);
    expect(p.waitOutput).toHaveBeenCalledOnce();
  }
  p.dispose();
});

test("late notification cannot start a second read during an input read", async () => {
  const p = await parked();
  const resume = p.blockRead();
  p.input.wake();
  await vi.advanceTimersByTimeAsync(2);
  expect(p.reads).toHaveLength(6);
  p.notify(true);
  p.input.wake();
  await vi.advanceTimersByTimeAsync(10);
  expect(p.reads).toHaveLength(6);
  p.echo();
  resume();
  await vi.advanceTimersByTimeAsync(3);
  expect(p.drawn).toEqual([65]);
  expect(p.reads[6]).toBe(8);
  p.dispose();
});

test("disposal releases the pump before the stalled notification resolves", async () => {
  const p = await parked();
  p.dispose();
  await vi.advanceTimersByTimeAsync(0);
  expect(p.settled).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  p.notify(true);
  p.input.wake();
  await vi.advanceTimersByTimeAsync(100);
  expect(p.reads).toHaveLength(5);
});

test("a late notification after acknowledged input rechecks the latest rendered sequence", async () => {
  const p = await parked();
  const unwatch = watchInput(p.client, p.input.wake);
  await sendInput(p.client, "A");
  await vi.advanceTimersByTimeAsync(90);
  expect(p.drawn).toEqual([65]);
  expect(p.waitOutput.mock.calls).toEqual([[7]]);
  const idle = p.reads.length;
  p.notify(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(p.waitOutput.mock.calls).toEqual([[7], [8]]);
  expect(p.reads.slice(idle)).toEqual([8]);
  expect(p.drawn).toEqual([65]);
  unwatch();
  p.dispose();
});

test.each([true, false])(
  "a late native signal (%s) during rapid polling only wakes for readiness",
  async (ready) => {
    const p = await parked();
    p.input.wake();
    await vi.advanceTimersByTimeAsync(1);
    expect(p.reads).toHaveLength(6);
    p.echo();
    p.notify(ready);
    await vi.advanceTimersByTimeAsync(0);
    expect(p.drawn).toEqual(ready ? [65] : []);
    await vi.advanceTimersByTimeAsync(1);
    expect(p.drawn).toEqual([65]);
    p.dispose();
  },
);

test("input between a declined wait and its continuation skips fallback sleep", async () => {
  const p = await parked();
  p.notify(false);
  // The notification resolves the park first, then this microtask runs
  // before pump resumes from awaiting that park.
  await Promise.resolve();
  p.echo();
  p.input.wake();
  // Let the read and draw finish without running the next zero-delay poll.
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  expect(p.reads.slice(5)).toEqual([7]);
  expect(p.drawn).toEqual([65]);
  p.dispose();
});
