import { afterEach, expect, test, vi } from "vitest";
import type { Client } from "./client";
import { sendInput, watchInput } from "./input";
import { inputWake, pump } from "./pump";

afterEach(() => {
  vi.useRealTimers();
});

// Drain the read and draw continuations without running even a zero-delay timer.
async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

async function stall(stage: "read" | "draw") {
  vi.useFakeTimers();
  const input = inputWake();
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reads: (number | null)[] = [];
  const drawn: number[] = [];
  const output: number[] = [];
  const client: Client = async (request) => {
    if (request.kind === "input") {
      output.push(...new TextEncoder().encode(request.data));
      return { kind: "ok" };
    }
    if (request.kind !== "read") throw Error();
    const { after } = request;
    reads.push(after);
    // Freeze the reply before input can change the backing output.
    const seq = 7 + output.length;
    const bytes = output.slice((after ?? 7) - 7);
    if (stage === "read" && reads.length === 6) await blocked;
    return {
      kind: "frame",
      rows: 5,
      cols: 10,
      reset: after === null,
      seq,
      bytes,
    };
  };
  const wait = vi.fn((_after: number) => new Promise<boolean>(() => {}));
  client.waitOutput = wait;
  const unwatch = watchInput(client, input.wake);
  const done = pump(
    client,
    async ({ bytes }) => {
      if (stage === "draw" && bytes.length) await blocked;
      drawn.push(...bytes);
    },
    () => true,
    input.sleep,
    input,
  );
  await vi.advanceTimersByTimeAsync(150);
  expect(wait.mock.calls).toEqual([[7]]);
  if (stage === "draw") await sendInput(client, "A");
  else input.wake();
  await flush();
  expect(reads).toEqual([null, 7, 7, 7, 7, 7]);
  await sendInput(client, "B");
  await sendInput(client, "C");
  await vi.advanceTimersByTimeAsync(60);
  expect(reads).toHaveLength(6);
  expect(drawn).toEqual([]);
  return {
    release,
    reads,
    drawn,
    wait,
    done,
    dispose() {
      unwatch();
      input.dispose();
    },
  };
}

test.each(["read", "draw"] as const)(
  "acknowledgements during a stalled %s trigger one immediate ordered reread",
  async (stage) => {
    const p = await stall(stage);
    p.release();
    await flush();
    expect(p.reads.slice(6)).toEqual([stage === "draw" ? 8 : 7]);
    expect(p.drawn).toEqual(stage === "draw" ? [65, 66, 67] : [66, 67]);
    expect(p.wait).toHaveBeenCalledOnce();
    p.dispose();
    await p.done;
  },
);

test.each(["read", "draw"] as const)(
  "disposal during a stalled %s drops pending wakes",
  async (stage) => {
    const p = await stall(stage);
    p.dispose();
    p.release();
    await p.done;
    expect(p.reads).toHaveLength(6);
    expect(p.wait).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  },
);
