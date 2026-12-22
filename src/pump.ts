import type { Client } from "./client";
import type { ReplyV1 } from "./api";
type Frame = Extract<ReplyV1, { kind: "frame" }>;

// One per pump. Input can arrive during a read or draw, and ConPTY may
// still be preparing the echo when the first read after input returns.
export function inputWake() {
  let rapidUntil = 0;
  let disposed = false;
  let resume: (() => void) | undefined;

  return {
    wake() {
      if (disposed) return;
      rapidUntil = performance.now() + 45;
      resume?.();
    },
    sleep(ms: number) {
      if (disposed) return Promise.resolve();
      const delay = performance.now() < rapidUntil ? Math.min(ms, 2) : ms;
      return new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          resume = undefined;
          resolve();
        };
        const timer = setTimeout(finish, delay);
        resume = finish;
      });
    },
    dispose() {
      disposed = true;
      resume?.();
    },
  };
}

export async function pump(
  client: Client,
  draw: (frame: Frame) => Promise<void>,
  active: () => boolean,
  sleep: (ms: number) => Promise<void> = (ms) =>
    new Promise((resolve) => setTimeout(resolve, ms)),
) {
  let after: number | null = null;
  let quiet = 0;
  while (active()) {
    const reply: ReplyV1 = await client({ kind: "read", after });
    if (!active() || reply.kind === "ended") return;
    if (reply.kind !== "frame") throw Error("Unexpected terminal response");
    if (reply.reset || reply.bytes.length) await draw(reply);
    quiet =
      !reply.reset && !reply.bytes.length && reply.seq === after
        ? quiet + 1
        : 0;
    after = reply.seq;
    // A notification never consumes output. Read again under current ownership.
    if (quiet >= 4 && client.waitOutput && (await client.waitOutput(after)))
      continue;
    await sleep(reply.bytes.length ? 0 : 25);
  }
}
