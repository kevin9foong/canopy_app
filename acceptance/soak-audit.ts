import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const requiredMs = 43_200_000;
const limit = 120_000;
const digest = (data: string | Buffer) =>
  createHash("sha256").update(data).digest("hex");
const manifests = ["Cargo.toml", "Cargo.lock"];
const version = /(name = "canopy"\r?\nversion = ")([^"]+)"/;

export function sourceHashes() {
  const files = [...manifests, "tools/soak.ts", "tools/resource-samples.ts"];
  for (const dir of ["scheduler", "orchestration"]) {
    for (const entry of readdirSync(join(root, dir), {
      recursive: true,
      encoding: "utf8",
    })) {
      const path = join(dir, entry);
      if (statSync(join(root, path)).isFile())
        files.push(path.replaceAll("\\", "/"));
    }
  }
  return Object.fromEntries(
    files.sort().map((path) => [path, digest(readFileSync(join(root, path)))]),
  );
}

function checkSource(source: Record<string, string>) {
  const current = sourceHashes();
  const changed = manifests.some((path) => current[path] !== source[path]);
  let currentVersion;
  for (const path of manifests) {
    const text = readFileSync(join(root, path), "utf8");
    const [, , value] = text.match(version)!;
    currentVersion ??= value;
    assert.equal(value, currentVersion);
    // The overnight run predates the root package's release candidate bump.
    if (changed)
      current[path] = digest(
        text.replace(version, (_, prefix) => prefix + '0.1.0"'),
      );
  }
  assert.deepEqual(source, current, "soak source hashes");
  return changed ? "0.1.0" : currentVersion;
}

function utc(value: string) {
  const ms = Date.parse(value);
  assert.equal(new Date(ms).toISOString(), value);
  return ms;
}

type Cycle = Record<string, unknown> & {
  elapsedMs: number;
  wallMs: number;
  maxGapMs: number;
};
function checkCycles(rows: Cycle[], result: Cycle) {
  let elapsed = 0,
    wall = 0,
    maxGap = 0;
  assert(rows.length >= 720, "incomplete overnight cycles");
  for (const [index, row] of rows.entries()) {
    const n = index + 1;
    const expected = {
      kind: "cycle",
      cycle: n,
      cycles: n,
      approvals: Math.ceil(n / 2),
      throttles: Math.floor(n / 2),
      dispatches: 3 * n,
      successes: 3 * n,
      independent: n,
      handoffs: n,
      reopens: 2 * n,
      replayBlocks: n,
      unselectedChecks: n,
      duplicates: 0,
      unauthorized: 0,
    };
    for (const [key, value] of Object.entries(expected))
      assert.equal(row[key], value, `cycle ${n} ${key}`);
    const { elapsedMs, wallMs, maxGapMs } = row;
    assert([elapsedMs, wallMs, maxGapMs].every(Number.isSafeInteger));
    const gap = Math.max(elapsedMs - elapsed, wallMs - wall);
    assert(
      elapsedMs - elapsed >= 60_000 && wallMs > wall && gap <= limit,
      `cycle ${n} timing`,
    );
    // Rust floors durations and timestamps independently to milliseconds.
    assert(
      maxGapMs >= maxGap &&
        maxGapMs >= (index ? gap - 1 : gap) &&
        maxGapMs <= Math.max(maxGap, gap),
      `cycle ${n} maxGapMs`,
    );
    maxGap = maxGapMs;
    elapsed = elapsedMs;
    wall = wallMs;
  }
  assert(elapsed >= requiredMs && wall >= requiredMs, "short overnight run");
  const { cycle, ...last } = rows.at(-1)!;
  for (const key of ["elapsedMs", "wallMs"] as const)
    assert(
      Number.isSafeInteger(result[key]) &&
        result[key] >= last[key] &&
        result[key] - last[key] <= limit,
      `result ${key}`,
    );
  assert.deepEqual(result, {
    ...last,
    kind: "result",
    overnight: true,
    passed: true,
    elapsedMs: result.elapsedMs,
    wallMs: result.wallMs,
  });
}

export function audit(dir: string) {
  const hashes: Record<string, string> = {};
  function read(name: string) {
    const data = readFileSync(join(dir, name));
    hashes[name] = digest(data);
    return data;
  }
  const lines = (name: string) =>
    read(name)
      .toString()
      .trimEnd()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
  const config = JSON.parse(read("config.json").toString());
  assert.equal(config.mode, "--overnight");
  assert.equal(config.platform, "win32");
  read("soak.exe");
  assert.equal(config.binary, hashes["soak.exe"], "soak binary hash");
  const rootVersion = checkSource(config.source);
  const summary = JSON.parse(read("result.json").toString());
  const { result, finished, count, peakBytes } = summary;
  assert.equal(summary.status, "passed");
  assert.equal(summary.failures, 0);
  assert.deepEqual(summary.sampleErrors, []);
  const rows = lines("cycles.jsonl");
  assert.deepEqual(rows.pop(), result, "final result mismatch");
  checkCycles(rows, result);

  const start = utc(config.started),
    end = utc(finished);
  const overhead = end - start - result.wallMs;
  assert(overhead >= 0 && overhead <= limit, "run timestamps");
  const samples = lines("resources.jsonl");
  assert.equal(samples.length, count);
  assert(count >= 720, "incomplete resource sampling");
  let previous = start,
    cpu = 0,
    peak = 0,
    maxSampleGapMs = 0;
  for (const [index, sample] of samples.entries()) {
    const time = utc(sample.utc);
    assert(time <= end && (index ? time > previous : time >= start));
    maxSampleGapMs = Math.max(maxSampleGapMs, time - previous);
    assert(Number.isSafeInteger(sample.bytes) && sample.bytes > 0);
    assert(Number.isFinite(sample.cpuSeconds) && sample.cpuSeconds >= cpu);
    previous = time;
    cpu = sample.cpuSeconds;
    peak = Math.max(peak, sample.bytes);
  }
  assert.equal(peak, peakBytes);
  maxSampleGapMs = Math.max(maxSampleGapMs, end - previous);
  assert(maxSampleGapMs <= limit, "resource sampling gap");
  return {
    result,
    count,
    peakBytes,
    started: config.started,
    finished,
    binary: config.binary,
    sourceFiles: Object.keys(config.source).length,
    rootVersion,
    maxSampleGapMs,
    tailMs: end - previous,
    first: samples[0],
    last: samples.at(-1),
    hashes,
  };
}
