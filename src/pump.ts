import type { Client } from "./client";
import type { ReplyV1 } from "./api";
type Frame = Extract<ReplyV1, { kind: "frame" }>;

// One per pump. Input can arrive during a read or draw, and ConPTY may
// still be preparing the echo when the first read after input returns.
export function inputWake() {
  let rapidUntil = 0;
  let reread = false;
  let disposed = false;
  let resume: (() => void) | undefined;
  let pending = false;
  let parked: ((ready: boolean) => void) | undefined;

  function interrupt() {
    reread = true;
    resume?.();
    parked?.(true);
    parked = undefined;
  }

  function notified(ready: boolean) {
    pending = false;
    if (disposed) return;
    if (ready) return interrupt();
    parked?.(false);
    parked = undefined;
  }

  return {
    beginRead() {
      // This read covers all earlier wakes. Keep later ones through draw.
      reread = false;
    },
    get reread() {
      return reread;
    },
    wake() {
      if (disposed) return;
      rapidUntil = performance.now() + 45;
      interrupt();
    },
    get disposed() {
      return disposed;
    },
    park(register: () => Promise<boolean>) {
      if (disposed || reread || performance.now() < rapidUntil) return false;
      // Keep one handler on the native wait. Input detaches just the local
      // sleeper, so repeated interruptions can reuse the same registration.
      return new Promise<boolean>((resolve) => {
        parked = resolve;
        if (!pending) {
          pending = true;
          register().then(notified, () => notified(false));
        }
      });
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
      interrupt();
    },
  };
}

export async function pump(
  client: Client,
  draw: (frame: Frame) => Promise<void>,
  active: () => boolean,
  sleep: (ms: number) => Promise<void> = (ms) =>
    new Promise((resolve) => setTimeout(resolve, ms)),
  input?: ReturnType<typeof inputWake>,
  // A pane that is not in view reads nothing: its session keeps what is
  // done there as not seen. The promise ends when the pane is in view again.
  hidden?: () => Promise<void> | undefined,
) {
  let after: number | null = null;
  let quiet = 0;
  while (active() && !input?.disposed) {
    const wait = hidden?.();
    if (wait) {
      await wait;
      continue;
    }
    input?.beginRead();
    const reply: ReplyV1 = await client({ kind: "read", after });
    if (!active() || input?.disposed || reply.kind === "ended") return;
    if (reply.kind !== "frame") throw Error("Unexpected terminal response");
    if (reply.reset || reply.bytes.length) await draw(reply);
    quiet =
      !reply.reset && !reply.bytes.length && reply.seq === after
        ? quiet + 1
        : 0;
    after = reply.seq;
    // A notification never consumes output. Read again under current ownership.
    if (quiet >= 4 && client.waitOutput) {
      const waiting = input
        ? input.park(() => client.waitOutput!(reply.seq))
        : client.waitOutput(after);
      if (waiting && (await waiting)) continue;
      if (input?.disposed) return;
    }
    // Input can also arrive while a declined wait is resolving.
    if (!input?.reread) await sleep(reply.bytes.length ? 0 : 25);
  }
}
