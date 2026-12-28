import assert from "node:assert/strict";

// Optional WebView2 diagnostics in the disposable benchmark page only.
// Observe the original promises. Never retain request or response bodies.
export function installTiming(target = window) {
  const original = target.fetch;
  let active:
    | {
        id: string | number;
        data: Record<string, number | null> & {
          readCount: number;
          resetCount: number;
        };
        pattern: string | null;
        index: number;
        elapsed: () => number;
      }
    | undefined;
  function traced(
    this: unknown,
    url: RequestInfo | URL,
    options?: RequestInit,
  ) {
    const result = original.apply(
      this,
      arguments as unknown as Parameters<typeof fetch>,
    );
    const sample = active;
    if (!sample || options?.method !== "POST") return result;
    const { data, elapsed } = sample;
    if (
      url !== "http://ipc.localhost/session_terminal" &&
      url !== "http://ipc.localhost/pane_action"
    )
      return result;
    let payload;
    try {
      payload = JSON.parse(options.body as string);
    } catch {
      return result;
    }
    if (url === "http://ipc.localhost/pane_action") {
      if (payload?.action?.kind !== "select" || payload.action.id !== sample.id)
        return result;
      data.switchStart ??= elapsed();
      result.then(
        (response) => {
          if (active === sample && response.ok !== false)
            data.switchAck ??= elapsed();
        },
        () => {},
      );
      return result;
    }
    if (payload?.id !== sample.id) return result;
    const kind = payload.request?.kind;
    if (kind === "input") data.inputStart ??= elapsed();
    if (kind === "read") data.readCount++;
    result.then(
      (response) => {
        if (active !== sample || response.ok === false) return;
        if (kind === "input") data.inputAck ??= elapsed();
        if (kind !== "read" || !Object.isExtensible(response)) return;
        const parse = response.json;
        response.json = function () {
          const pending = parse.apply(this, arguments as unknown as []);
          pending.then(
            (reply) => {
              if (active !== sample || reply?.kind !== "frame") return;
              if (reply.reset) {
                sample.index = 0;
                data.resetCount++;
                data.firstReset ??= elapsed();
              }
              if (reply.bytes?.length) {
                data.firstOutput ??= elapsed();
                if (
                  sample.pattern &&
                  data.echoFrame === undefined &&
                  data.inputStart !== null
                ) {
                  for (const byte of reply.bytes) {
                    if (byte === sample.pattern.charCodeAt(sample.index))
                      sample.index++;
                    else sample.index = byte === 69 ? 1 : 0;
                    if (sample.index === sample.pattern.length) {
                      data.echoFrame = elapsed();
                      break;
                    }
                  }
                }
              }
            },
            () => {},
          );
          return pending;
        };
      },
      () => {},
    );
    return result;
  }
  target.fetch = traced;
  const trace = {
    begin(
      id: string | number,
      start = target.performance.now(),
      count?: number,
    ) {
      const data: Record<string, number | null> & {
        readCount: number;
        resetCount: number;
      } = {
        inputStart: null,
        inputAck: null,
        firstOutput: null,
        resetCount: 0,
        readCount: 0,
      };
      active = {
        id,
        data,
        pattern: count ? "ECHO" + count : null,
        index: 0,
        elapsed: () => target.performance.now() - start,
      };
    },
    finish() {
      const data = active?.data;
      active = undefined;
      return data;
    },
    dispose() {
      active = undefined;
      if (target.fetch === traced) target.fetch = original;
      if (target.canopyTiming === trace)
        delete (target as Partial<Window>).canopyTiming;
    },
  };
  if (typeof window !== "undefined" && target === window) {
    target.canopyTiming = trace;
    return;
  }
  return trace;
}

// Validate every gesture. One good row cannot establish timing for a phase.
export type TimingSample = {
  kind: string;
  id: number;
  ms: number | null;
  readCount: number;
  resetCount: number;
  inputStart?: number | null;
  inputAck?: number | null;
  echoFrame?: number;
  switchStart?: number;
  switchAck?: number;
  firstReset?: number;
  firstOutput?: number;
};
export function assertTiming(
  raw: {
    timing?: TimingSample[];
    keyMs: number[];
    switchMs: number[];
    output: { echoMs: number[] };
  },
  { noisyIds, cleanIds }: { noisyIds: number[]; cleanIds: number[] },
) {
  assert.equal(noisyIds.length, 4);
  assert.equal(cleanIds.length, 16);
  assert.equal(new Set([...noisyIds, ...cleanIds]).size, 20);
  const active = noisyIds[0];
  const lap = [...cleanIds, active];
  let index = 0;
  function phase(kind: string, ids: number[], durations: number[]) {
    assert.equal(durations.length, ids.length);
    for (const [i, id] of ids.entries()) {
      const row = raw.timing![index++];
      const label = kind + " sample " + index;
      assert.equal(row?.kind, kind, label);
      assert.equal(row.id, id, label);
      assert.equal(row.ms, durations[i], label);
      assert(Number.isInteger(row.readCount) && row.readCount > 0, label);
      const key = kind === "key";
      assert(
        Number.isInteger(row.resetCount) && row.resetCount >= (key ? 0 : 1),
        label,
      );
      const [start, ack, event] = key
        ? [row.inputStart, row.inputAck, row.echoFrame]
        : [row.switchStart, row.switchAck, row.firstReset];
      assert([start, ack, event, row.ms].every(Number.isFinite), label);
      // The reply and output arrive independently on the same page clock.
      assert(0 <= start! && start! <= ack! && ack! <= row.ms!, label);
      assert(start! <= event! && event! <= row.ms!, label);
    }
  }
  phase("key", Array(40).fill(active), raw.keyMs);
  phase("switch", [...lap, ...lap], raw.switchMs);
  phase("key", noisyIds, raw.output.echoMs);
  assert.equal(raw.timing!.length, index);
}
