import { configure } from "./toolchain.mjs";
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
const hash = (file) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");
function identity() {
  const files = ["Cargo.toml", "Cargo.lock", "tools/soak.mjs"];
  for (const dir of ["scheduler", "orchestration"])
    for (const entry of readdirSync(dir, { recursive: true })) {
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
const file = (name) => join(dir, name);
copyFileSync(
  join(process.env.CARGO_TARGET_DIR || "target", "release", "examples", exe),
  file(exe),
);
const save = (name, obj) =>
  writeFileSync(file(name), JSON.stringify(obj, null, 2) + "\n");
const append = (name, obj) =>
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
let count = 0,
  peakBytes = 0,
  failures = 0,
  cycles = 0,
  result;
function sample() {
  try {
    const id = String(child.pid);
    assert(/^\d+$/.test(id));
    const options = { encoding: "utf8", windowsHide: true, timeout: 10000 };
    const raw = windows
      ? execFileSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "$p=Get-Process -Id " +
              id +
              " -ErrorAction Stop; Write-Output $p.WorkingSet64; Write-Output $p.TotalProcessorTime.Ticks",
          ],
          options,
        )
      : execFileSync("ps", ["-o", "rss=,time=", "-p", id], options);
    const [rss, time] = raw.trim().split(/\s+/);
    const bytes = Number(rss) * (windows ? 1 : 1024);
    const cpuSeconds = windows
      ? Number(time) / 1e7
      : time.split(":").reduce((v, n) => v * 60 + Number(n), 0);
    assert(bytes > 0 && Number.isFinite(cpuSeconds));
    append("resources.jsonl", {
      utc: new Date().toISOString(),
      bytes,
      cpuSeconds,
    });
    count++;
    peakBytes = Math.max(peakBytes, bytes);
  } catch {
    failures++;
  }
}
const samplingStart = performance.now();
const timer = overnight
  ? setInterval(() => {
      if (performance.now() - samplingStart < 43195000) sample();
    }, 55000)
  : null;
if (overnight) sample();
try {
  for await (const line of createInterface({ input: child.stdout })) {
    const row = JSON.parse(line);
    append("cycles.jsonl", row);
    assert(!result);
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
  if (overnight)
    assert(
      cycles >= 720 &&
        result.elapsedMs >= 43200000 &&
        result.wallMs >= 43200000 &&
        count >= 720 &&
        failures === 0,
    );
  else assert.equal(cycles, 3);
  const summary = {
    result,
    finished: new Date().toISOString(),
    count,
    peakBytes,
    failures,
    status: overnight ? "passed" : "rehearsal",
  };
  save("result.json", summary);
  console.log(summary);
} catch (error) {
  if (child.exitCode === null) child.kill();
  save("result.json", { result, count, peakBytes, failures, status: "failed" });
  throw error;
} finally {
  clearInterval(timer);
}
