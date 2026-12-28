import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { audit, sourceHashes } from "./soak-audit.ts";

// Exercise the verifier only. No executable runs or release evidence is produced.
const binary = "synthetic fixture";
const source = sourceHashes();
const utc = (ms: number) => new Date(Date.UTC(2025, 0, 1) + ms).toISOString();

function totals(n: number) {
  return {
    cycles: n,
    dispatches: 3 * n,
    successes: 3 * n,
    approvals: Math.ceil(n / 2),
    throttles: Math.floor(n / 2),
    independent: n,
    handoffs: n,
    reopens: 2 * n,
    replayBlocks: n,
    unselectedChecks: n,
    duplicates: 0,
    unauthorized: 0,
    elapsedMs: n * 60000,
    wallMs: n * 60000,
    maxGapMs: 60000,
  };
}

type Run = {
  config: { source: Record<string, string>; binary: string };
  cycles: (ReturnType<typeof totals> & {
    cycle?: number;
    kind: string;
    passed?: boolean;
  })[];
  resources: { utc: string; bytes: number; cpuSeconds: number }[];
  summary: {
    finished: string;
    status: string;
    failures: number;
    result: ReturnType<typeof totals> & { passed: boolean };
    sampleErrors: unknown[];
    count: number;
  };
};
type Change = (run: Run) => void;
function fixture(t: import("vitest").TestContext, change: Change = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), "canopy-test-audit-"));
  t.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const config = {
    started: utc(0),
    mode: "--overnight",
    platform: "win32",
    arch: "x64",
    pid: 1234,
    release: "10.0.0",
    cpu: "fixture",
    node: process.version,
    binary: createHash("sha256").update(binary).digest("hex"),
    source: { ...source },
  };
  const cycles: Run["cycles"] = Array.from({ length: 720 }, (_, i) => ({
    kind: "cycle",
    cycle: i + 1,
    ...totals(i + 1),
  }));
  const resources = cycles.map((_, i) => ({
    utc: utc(i * 60000 + 1000),
    bytes: 8000000,
    cpuSeconds: i / 10,
  }));
  const summary = {
    result: { kind: "result", ...totals(720), overnight: true, passed: true },
    finished: utc(43201000),
    status: "passed",
    count: resources.length,
    peakBytes: 8000000,
    failures: 0,
    sampleErrors: [],
  };
  cycles.push({ ...summary.result });
  change({ config, cycles, resources, summary });
  const lines = (rows: unknown[]) =>
    rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
  writeFileSync(join(dir, "soak.exe"), binary);
  writeFileSync(join(dir, "config.json"), JSON.stringify(config));
  writeFileSync(join(dir, "cycles.jsonl"), lines(cycles));
  writeFileSync(join(dir, "resources.jsonl"), lines(resources));
  writeFileSync(join(dir, "result.json"), JSON.stringify(summary));
  return dir;
}

test("accepts a consistent synthetic run at both minimum counts", (t) => {
  const report = audit(fixture(t));
  assert.equal(report.result.cycles, 720);
  assert.equal(report.count, 720);
});

for (const [reason, change] of Object.entries<Change>({
  "missing terminal row": ({ cycles }) => cycles.pop(),
  "missing cycle": ({ cycles }) => cycles.splice(360, 1),
  "short wall duration": ({ summary }) => (summary.finished = utc(43199000)),
  "concealed cycle gap": ({ cycles }) => {
    cycles[200].elapsedMs += 60001;
    cycles[201].elapsedMs += 30000;
  },
  "reversed sample time": ({ resources }) => (resources[150].utc = utc(1)),
  "decreasing CPU time": ({ resources }) => (resources[150].cpuSeconds = 0),
  "short sample count": ({ resources, summary }) => {
    resources.pop();
    summary.count--;
  },
  "incorrect peak memory": ({ resources }) => resources[123].bytes++,
  "concealed sampling error": ({ summary }) =>
    summary.sampleErrors.push({ stage: "cpu", code: 5, utc: utc(10) }),
  "changed sample parser": ({ config }) => {
    config.source["tools/resource-samples.ts"] = "0".repeat(64);
  },
  "missing resource coverage beyond twelve hours": ({ cycles, summary }) => {
    for (const row of [...cycles, summary.result]) {
      row.elapsedMs = row.wallMs = row.cycles * 61000;
      row.maxGapMs = 61000;
    }
    summary.finished = utc(720 * 61000 + 1000);
  },
  "failed sampling": ({ summary }) => summary.failures++,
  "failed runner": ({ summary }) => (summary.status = "failed"),
  "failed engine": ({ cycles, summary }) => {
    cycles.at(-1)!.passed = summary.result.passed = false;
  },
  "summary disagrees with log": ({ summary }) => summary.result.dispatches++,
  "wrong binary hash": ({ config }) => (config.binary = "0".repeat(64)),
  "changed engine": ({ config }) => {
    config.source["scheduler/src/lib.rs"] = "0".repeat(64);
  },
})) {
  test(`rejects ${reason}`, (t) => {
    const dir = fixture(t, change);
    assert.throws(() => audit(dir));
  });
}

for (const field of [
  "handoffs",
  "unselectedChecks",
  "replayBlocks",
  "duplicates",
  "unauthorized",
] as const) {
  test(`rejects altered intermediate ${field} even with correct totals`, (t) => {
    const dir = fixture(t, ({ cycles }) => cycles[300][field]++);
    assert.throws(() => audit(dir));
  });
}
