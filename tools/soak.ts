import { createSamples } from "./resource-samples.ts";
import { configure } from "./toolchain.ts";
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  readFileSync,
  writeFileSync,
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  copyFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { release, cpus } from "node:os";
import { createInterface } from "node:readline";
import { once } from "node:events";
import assert from "node:assert/strict";

const mode = process.argv[2],
  overnight = mode === "--overnight";
assert(
  process.argv.length === 3 && (overnight || mode === "--smoke"),
  "choose --overnight or --smoke",
);
configure();
const windows = process.platform === "win32";
const hash = (file: string) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");
function identity() {
  const files = [
    "Cargo.toml",
    "Cargo.lock",
    "tools/soak.ts",
    "tools/resource-samples.ts",
  ];
  for (const dir of ["scheduler", "orchestration"])
    for (const entry of readdirSync(dir, {
      recursive: true,
      encoding: "utf8",
    })) {
      const path = join(dir, entry);
      if (statSync(path).isFile()) files.push(path.replaceAll("\\", "/"));
    }
  return Object.fromEntries(files.sort().map((p) => [p, hash(p)]));
}
const source = identity();
execFileSync(
  "cargo",
  [
    "build",
    "--locked",
    "--offline",
    "--release",
    "-p",
    "canopy-orchestration",
    "--example",
    "soak",
  ],
  { windowsHide: true, stdio: "inherit" },
);
assert.deepEqual(identity(), source);
mkdirSync(".tools/runs", { recursive: true });
const dir = mkdtempSync(".tools/runs/soak-"),
  exe = windows ? "soak.exe" : "soak";
console.log("Run directory", dir);
const file = (name: string) => join(dir, name);
copyFileSync(
  join(process.env.CARGO_TARGET_DIR || "target", "release", "examples", exe),
  file(exe),
);
const save = (name: string, obj: unknown) =>
  writeFileSync(file(name), JSON.stringify(obj, null, 2) + "\n");
const append = (name: string, obj: unknown) =>
  appendFileSync(file(name), JSON.stringify(obj) + "\n");
const started = new Date().toISOString();
const child = spawn(file(exe), [mode], {
  windowsHide: true,
  stdio: ["ignore", "pipe", "inherit"],
});
const closed = once(child, "close");
save("config.json", {
  started,
  mode,
  pid: child.pid,
  platform: process.platform,
  arch: process.arch,
  release: release(),
  cpu: cpus()[0].model,
  node: process.version,
  binary: hash(file(exe)),
  source,
});
const samples = createSamples(append);
let cycles = 0,
  result;
function sampleUnix() {
  try {
    const id = String(child.pid);
    assert(/^\d+$/.test(id));
    const raw = execFileSync("ps", ["-o", "rss=,time=", "-p", id], {
      encoding: "utf8",
      timeout: 10000,
    });
    const [rss, time] = raw.trim().split(/\s+/);
    const seconds = time.split(":").reduce((v, n) => v * 60 + Number(n), 0);
    samples.record({
      kind: "resource",
      bytes: Number(rss) * 1024,
      cpuTicks: Math.round(seconds * 1e7),
    });
  } catch {
    samples.record(null);
  }
}
const timer = overnight && !windows ? setInterval(sampleUnix, 55000) : null;
if (timer) sampleUnix();
try {
  for await (const line of createInterface({ input: child.stdout })) {
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      throw Error("Invalid engine JSON");
    }
    assert(row && typeof row === "object", "Invalid engine event");
    assert(!result);
    if (windows && (row.kind === "resource" || row.kind === "resourceError")) {
      assert(
        Number.isSafeInteger(row.utcMs) &&
          row.utcMs > 0 &&
          row.utcMs <= 8640000000000000,
        "Invalid sample timestamp",
      );
      samples.record(row);
      continue;
    }
    assert(
      row.kind === "cycle" || row.kind === "result",
      "Unknown engine event",
    );
    append("cycles.jsonl", row);
    if (row.kind === "cycle") assert.equal(row.cycle, ++cycles);
    else {
      assert.equal(row.kind, "result");
      result = row;
    }
  }
  const [code] = await closed;
  assert.equal(code, 0);
  assert.equal(result.overnight, overnight);
  assert.equal(result.passed, overnight);
  assert.equal(result.cycles, cycles);
  for (const [field, n] of Object.entries({
    dispatches: 3,
    successes: 3,
    independent: 1,
    handoffs: 1,
    reopens: 2,
    replayBlocks: 1,
    unselectedChecks: 1,
    unauthorized: 0,
    duplicates: 0,
  }))
    assert.equal(result[field], cycles * n, field);
  assert(
    result.approvals + result.throttles === cycles &&
      result.approvals &&
      result.throttles,
  );
  assert(result.maxGapMs <= 120000);
  const finished = new Date().toISOString();
  const stats = samples.summary();
  assert.equal(stats.failures, 0, "Resource sampling failed");
  if (overnight)
    assert(
      cycles >= 720 &&
        result.elapsedMs >= 43200000 &&
        result.wallMs >= 43200000 &&
        stats.count >= 720 &&
        samples.covers(started, finished),
    );
  else {
    assert.equal(cycles, 3);
    if (windows) assert.equal(stats.count, 1);
  }
  const summary = {
    result,
    finished,
    ...stats,
    status: overnight ? "passed" : "rehearsal",
  };
  save("result.json", summary);
  console.log(summary);
} catch (error) {
  if (child.exitCode === null) child.kill();
  save("result.json", {
    result,
    finished: new Date().toISOString(),
    ...samples.summary(),
    status: "failed",
  });
  throw error;
} finally {
  clearInterval(timer!);
}
