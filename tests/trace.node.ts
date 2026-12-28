import assert from "node:assert/strict";
import test from "node:test";
import { assertTiming } from "./timing.ts";

const noisyIds = [17, 9, 42, 6];
const cleanIds = Array.from({ length: 16 }, (_, i) => 100 + i);
const workload = { noisyIds, cleanIds, cardCount: 1000 };
const active = noisyIds[0];

function fixture() {
  const timing: import("./timing.ts").TimingSample[] = [];
  function key(id: number) {
    const ms = 10 + timing.length;
    timing.push({
      id,
      kind: "key",
      ms,
      inputStart: 2,
      inputAck: 4,
      firstOutput: 3,
      echoFrame: 6,
      readCount: 2,
      resetCount: 0,
    });
    return ms;
  }
  const keyMs = Array.from({ length: 40 }, () => key(active));
  const switchMs = [];
  for (let lap = 0; lap < 2; lap++) {
    for (const id of [...cleanIds, active]) {
      const ms = 10 + timing.length;
      timing.push({
        id,
        kind: "switch",
        ms,
        inputStart: null,
        inputAck: null,
        firstOutput: 5,
        switchStart: 2,
        switchAck: 4,
        firstReset: 5,
        readCount: 1,
        resetCount: 1,
      });
      switchMs.push(ms);
    }
  }
  const echoMs = noisyIds.map(key);
  return { timing, keyMs, switchMs, output: { noisyIds, echoMs } };
}

test("acknowledgements may follow frames and timestamps may tie at either boundary", () => {
  const raw = fixture();
  const [key] = raw.timing;
  key.inputAck = key.ms;
  raw.timing[40].switchAck = raw.switchMs[0];
  const last = raw.timing.at(-1);
  last!.inputStart = last!.inputAck = 0;
  last!.echoFrame = last!.ms!;
  assertTiming(raw, workload);
});

test("trace length must match the full sequence of samples", () => {
  const raw = fixture();
  const last = raw.timing.pop();
  assert.throws(() => assertTiming(raw, workload));
  raw.timing.push(last!, last!);
  assert.throws(() => assertTiming(raw, workload));
  for (const phase of ["keyMs", "switchMs", "echoMs"]) {
    const sample = fixture();
    (
      sample[phase as "keyMs" | "switchMs"] ?? sample.output[phase as "echoMs"]
    ).push(10);
    assert.throws(() => assertTiming(sample, workload), phase);
  }
});

test("matching durations still require a finite completion time", () => {
  const raw = fixture();
  raw.keyMs[0] = raw.timing[0].ms = Infinity;
  assert.throws(() => assertTiming(raw, workload));
});

for (const [phase, index, start, ack, event] of [
  ["key", 19, "inputStart", "inputAck", "echoFrame"],
  ["switch", 62, "switchStart", "switchAck", "firstReset"],
  ["final echo", 77, "inputStart", "inputAck", "echoFrame"],
] as const) {
  function reject(field: string, value: unknown) {
    const raw = fixture();
    (raw.timing[index] as Record<string, unknown>)[field] = value;
    assert.throws(() => assertTiming(raw, workload), `${field} = ${value}`);
  }

  test(`one mismatched ${phase} row invalidates the trace`, () => {
    reject("id", noisyIds[1]);
    reject("kind", phase === "switch" ? "key" : "switch");
    reject("ms", 11 + index);
  });

  test(`each ${phase} timestamp must be present, finite and in range`, () => {
    for (const field of [start, ack, event, "ms"]) {
      for (const value of [null, undefined, NaN, Infinity, -1])
        reject(field, value);
    }
    for (const field of [ack, event]) {
      reject(field, 1);
      reject(field, 11 + index);
    }
  });

  test(`each ${phase} needs supporting reads and switches need a reset`, () => {
    for (const value of [undefined, 0, -1, 1.5]) {
      reject("readCount", value);
      if (phase === "switch") reject("resetCount", value);
    }
  });
}
