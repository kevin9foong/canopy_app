import assert from "node:assert/strict";

// Optional WebView2 diagnostics in the disposable benchmark page only.
// Observe the original promises. Never retain request or response bodies.
export function installTiming(target = window) {
  const original = target.fetch;
  let active;
  function traced(url, options) {
    const result = original.apply(this, arguments);
    const sample = active;
    if (!sample || options?.method !== "POST") return result;
    const { data, elapsed } = sample;
    const command = ["session_terminal", "session_output", "pane_action"].find(
      (name) => url === "http://ipc.localhost/" + name,
    );
    if (!command) return result;
    let payload;
    try {
      payload = JSON.parse(options.body);
    } catch {
      return result;
    }
    if (command === "pane_action") {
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
    const kind = command === "session_output" ? "read" : payload.request?.kind;
    if (kind === "input") data.inputStart ??= elapsed();
    if (kind === "read") data.readCount++;
    result.then(
      (response) => {
        if (active !== sample || response.ok === false) return;
        if (kind === "input") data.inputAck ??= elapsed();
        if (kind !== "read" || !Object.isExtensible(response)) return;
        const parse = response.arrayBuffer;
        response.arrayBuffer = function () {
          const pending = parse.apply(this, arguments);
          pending.then(
            (packed) => {
              // See ReplyV1::packed in src/session.rs.
              const [kind] = new Uint8Array(packed, 0, 1);
              if (active !== sample || kind === 2) return;
              const output = new Uint8Array(packed, 9);
              if (kind === 1) {
                sample.index = 0;
                data.resetCount++;
                data.firstReset ??= elapsed();
              }
              if (output.length) {
                data.firstOutput ??= elapsed();
                if (
                  sample.pattern &&
                  data.echoFrame === undefined &&
                  data.inputStart !== null
                ) {
                  for (const byte of output) {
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
    begin(id, start = target.performance.now(), count) {
      const data = {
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
      if (target.canopyTiming === trace) delete target.canopyTiming;
    },
  };
  if (typeof window !== "undefined" && target === window) {
    target.canopyTiming = trace;
    return;
  }
  return trace;
}

// Validate every gesture. One good row cannot establish timing for a phase.
export function assertTiming(raw, { noisyIds, cleanIds }) {
  assert.equal(noisyIds.length, 4);
  assert.equal(cleanIds.length, 16);
  assert.equal(new Set([...noisyIds, ...cleanIds]).size, 20);
  const active = noisyIds[0];
  const lap = [...cleanIds, active];
  let index = 0;
  function phase(kind, ids, durations) {
    assert.equal(durations.length, ids.length);
    for (const [i, id] of ids.entries()) {
      const row = raw.timing[index++];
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
      assert(0 <= start && start <= ack && ack <= row.ms, label);
      assert(start <= event && event <= row.ms, label);
    }
  }
  phase("key", Array(40).fill(active), raw.keyMs);
  phase("switch", [...lap, ...lap], raw.switchMs);
  phase("key", noisyIds, raw.output.echoMs);
  assert.equal(raw.timing.length, index);
}
