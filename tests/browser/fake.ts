import type { Client } from "../../src/client";
import type { RequestV1 } from "../../src/api";

export function createFixture() {
  let now = 0;
  const pending: { at: number; run: () => void }[] = [];
  function deadline(ms: number) {
    if (ms < 0 || !Number.isSafeInteger(ms) || !Number.isSafeInteger(now + ms))
      throw new RangeError("Expected a safe nonnegative millisecond delay");
    return now + ms;
  }
  function schedule(ms: number, run: () => void) {
    const at = deadline(ms);
    if (at === now) return run();
    pending.push({ at, run });
    pending.sort((a, b) => a.at - b.at);
  }
  function sleep(ms: number) {
    return new Promise<void>((resolve) => schedule(ms, resolve));
  }
  // Jump to the next observation. The pump sees all bytes due by that time.
  function advance(ms: number) {
    now = deadline(ms);
    while (pending.length && pending[0].at <= now) pending.shift()!.run();
  }

  const requests: RequestV1[] = [];
  const encoder = new TextEncoder();
  const bytes = Array.from(encoder.encode("CANOPY> "));
  let pendingReset = false;
  let rows = 24,
    cols = 80;
  let ended = false,
    disconnected = false;
  function output(text: string, delayMs = 0) {
    schedule(delayMs, () => {
      for (const byte of encoder.encode(text)) bytes.push(byte);
    });
  }
  const client: Client = async (request) => {
    requests.push({ ...request });
    if (disconnected) throw Error("Fixture disconnected");
    switch (request.kind) {
      case "read": {
        const { after } = request;
        // As in session.rs, a pane first gets the output it has not read.
        if (ended && (after === null || after === bytes.length))
          return { kind: "ended" };
        const reset = after === null || after > bytes.length || pendingReset;
        pendingReset = false;
        return {
          kind: "frame",
          rows,
          cols,
          reset,
          seq: bytes.length,
          bytes: bytes.slice(reset ? 0 : after),
        };
      }
      case "input":
        if (ended) throw Error("Session ended");
        output(request.data);
        break;
      case "resize":
        ({ rows, cols } = request);
        break;
      case "quit":
        ended = true;
        break;
      default:
        request satisfies never;
        throw Error("Unknown fixture request");
    }
    return { kind: "ok" };
  };
  const controls = {
    advance,
    output,
    reset(text: string) {
      bytes.length = 0;
      output(text);
      pendingReset = true;
    },
    end() {
      ended = true;
    },
    disconnect() {
      disconnected = true;
    },
    inspect: () => ({
      now,
      cols,
      sequence: bytes.length,
      requests: structuredClone(requests),
    }),
  };
  return { client, sleep, controls };
}
