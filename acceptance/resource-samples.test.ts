import assert from "node:assert/strict";
import { test } from "vitest";
import { createSamples } from "../tools/resource-samples.ts";

const utc = (minute: number) =>
  new Date(Date.UTC(2025, 0, 1, 0, minute)).toISOString();
const resource = <B extends number | string, T extends number | string>(
  bytes: B,
  cpuTicks: T,
) => ({ kind: "resource", bytes, cpuTicks });

function fixture() {
  const writes: unknown[] = [];
  let minute = 0;
  const stats = createSamples(
    (file: string, row) => writes.push([file, row]),
    () => utc(minute),
  );
  function record(row: unknown) {
    stats.record(row as Parameters<typeof stats.record>[0]);
    minute++;
  }
  return { writes, stats, record };
}

test("resource rows preserve zero, fractional seconds and idle CPU", () => {
  const { writes, stats, record } = fixture();
  record(resource(100, 0));
  record(resource(300, 12500000));
  record(resource(200, 12500000));
  assert.deepEqual(writes, [
    ["resources.jsonl", { utc: utc(0), bytes: 100, cpuSeconds: 0 }],
    ["resources.jsonl", { utc: utc(1), bytes: 300, cpuSeconds: 1.25 }],
    ["resources.jsonl", { utc: utc(2), bytes: 200, cpuSeconds: 1.25 }],
  ]);
  assert.deepEqual(stats.summary(), {
    count: 3,
    peakBytes: 300,
    failures: 0,
    sampleErrors: [],
  });
});

test("781 synthetic successes leave all five intervening sampler failures visible", () => {
  const { writes, stats, record } = fixture();
  const errors = [
    [1, "memory", 5],
    [50, "cpu", 0],
    [100, "memory", 0xffffffff],
    [400, "cpu", 6],
    [784, "memory", 87],
  ];
  for (let i = 0; i < 786; i++) {
    const error = errors.find(([minute]) => minute === i);
    if (error) {
      record({
        kind: "resourceError",
        stage: error[1],
        code: error[2],
        message: "private",
      });
    } else {
      record(resource(1000 + i, i));
    }
  }
  assert.equal(writes.length, 781);
  assert.deepEqual(stats.summary(), {
    count: 781,
    peakBytes: 1785,
    failures: 5,
    sampleErrors: errors.map(([minute, stage, code]) => ({
      utc: utc(minute as number),
      stage,
      code,
    })),
  });
});

test("malformed rows and CPU regression cannot change the count or peak", () => {
  const { writes, stats, record } = fixture();
  record(resource(10, 100));
  const invalid = [
    null,
    "private",
    {},
    { kind: "private", bytes: 100, cpuTicks: 100 },
    { kind: "resourceError", stage: "private", code: 5 },
    ...[0, -1, 1.5, "20", 2 ** 53].map((bytes) => resource(bytes, 120)),
    ...[-1, 1.5, "120", 99].map((ticks) => resource(100, ticks)),
  ];
  invalid.forEach(record);
  record(resource(20, 101));
  assert.equal(writes.length, 2);
  assert.deepEqual(stats.summary(), {
    count: 2,
    peakBytes: 20,
    failures: invalid.length,
    sampleErrors: invalid.map((_, i) => ({
      utc: utc(i + 1),
      stage: "parse",
      code: null,
    })),
  });
});

test("native error diagnostics retain only unsigned 32-bit codes", () => {
  const { writes, stats, record } = fixture();
  const invalid = [-1, 2 ** 32, 1.5, "private", null];
  for (const code of invalid)
    record({ kind: "resourceError", stage: "cpu", code });
  assert.deepEqual(writes, []);
  assert.deepEqual(stats.summary(), {
    count: 0,
    peakBytes: 0,
    failures: invalid.length,
    sampleErrors: invalid.map((_, i) => ({
      utc: utc(i),
      stage: "cpu",
      code: null,
    })),
  });
});

test("failed append leaves a sanitized failure and no credited sample", () => {
  let fail = true;
  const stats = createSamples(
    () => {
      if (fail) throw new Error("private path");
    },
    () => utc(0),
  );
  stats.record(resource(500, 100));
  fail = false;
  stats.record(resource(10, 200));
  assert.deepEqual(stats.summary(), {
    count: 1,
    peakBytes: 10,
    failures: 1,
    sampleErrors: [{ utc: utc(0), stage: "write", code: null }],
  });
});

test("coverage uses native sample times, including the first and final gaps", () => {
  const start = Date.parse(utc(0));
  function covers(times: number[]) {
    const stats = createSamples(
      () => {},
      () => utc(0),
    );
    for (const offset of times)
      stats.record({ ...resource(1, 0), utcMs: start + offset });
    return stats.covers(utc(0), utc(6));
  }
  assert.equal(covers([120000, 240000]), true);
  for (const offsets of [
    [],
    [120001, 240000],
    [120000, 240001],
    [120000, 239999],
    [0, 120000, 120000, 240000],
    [0, 120000, 110000, 230000, 350000],
    [-1, 119999, 239999, 359999],
    [120000, 240000, 360001],
  ]) {
    assert.equal(covers(offsets), false);
  }
});
