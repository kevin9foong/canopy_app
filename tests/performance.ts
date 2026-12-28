import type { Browser } from "playwright-core";
import { createProfile } from "../tools/profile.ts";
import { configure } from "../tools/toolchain.ts";
import { workload } from "./workload.ts";
import { metrics } from "./metrics.ts";
import { assertTiming, installTiming } from "./timing.ts";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { once } from "node:events";
import { cpus, totalmem, release } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { quitCanopy } from "./quit.ts";

configure();
assert.equal(process.platform, "win32");
const exe = resolve(
  process.env.CARGO_TARGET_DIR || "target",
  "release",
  "canopy.exe",
);
const binary = createHash("sha256").update(readFileSync(exe)).digest("hex");
mkdirSync(".tools/runs", { recursive: true });
const dir = process.env.CANOPY_EVIDENCE_DIR || mkdtempSync(".tools/runs/perf-");
console.log("Release benchmark", dir);
const profile = await createProfile(dir, "release");
const { env, cwd, port } = profile;
env.PROMPT = "CNP$G";
const sources = Object.fromEntries(
  [
    "tests/performance.ts",
    "tests/dense.ts",
    "tests/metrics.ts",
    "tests/timing.ts",
    "tests/workload.ts",
    "tests/seed-cards.ts",
    "tools/profile.ts",
    "tools/toolchain.ts",
  ].map((file) => [
    file,
    createHash("sha256").update(readFileSync(file)).digest("hex"),
  ]),
);
type Measurements = Awaited<ReturnType<typeof metrics>>;
const report: Record<string, unknown> & {
  host: Record<string, unknown>;
  resources: unknown[];
  startupMs?: number;
  raw?: Measurements;
  workload?: Awaited<ReturnType<typeof workload>>;
  p95?: Record<string, number>;
  meets?: Record<string, boolean>;
} = {
  version: 1,
  sources,
  command: process.argv.includes("--timing")
    ? "node tests/performance.ts --timing"
    : "node dev.ts benchmark load",
  keyBoundary: "trusted keydown dispatch to DOM echo mutation",
  frameBoundary: "requestAnimationFrame timestamp differences",
  binary,
  utc: new Date().toISOString(),
  host: {
    cpu: cpus()[0].model,
    logical: cpus().length,
    ram: totalmem(),
    os: release(),
    arch: process.arch,
    node: process.version,
  },
  resources: [],
};
function save() {
  writeFileSync(
    join(dir, "performance.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
}
const started = performance.now();
const proc = spawn(exe, ["--shell", "cmd.exe", "--cwd", cwd], {
  env,
  cwd,
  windowsHide: true,
  stdio: "ignore",
});
const exited = once(proc, "exit");
let browser!: Browser;
async function until<T>(label: string, check: () => T | Promise<T>) {
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    assert.equal(proc.exitCode, null, "App exited");
    const result = await check();
    if (result) return result as Exclude<typeof result, false | "">;
    await delay(30);
  }
  throw Error("Timeout waiting for " + label);
}
function sample(stage: string) {
  assert(Number.isInteger(proc.pid));
  const ps = String.raw`
$ErrorActionPreference="Stop"
$all=Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,KernelModeTime,UserModeTime,WorkingSetSize,PrivatePageCount
$owned=@([uint32]${proc.pid})
do {
$next=@($all | Where-Object {$owned -contains $_.ParentProcessId -and $owned -notcontains $_.ProcessId} | ForEach-Object {$_.ProcessId})
$owned+=$next
}while($next.Count)
$all | Where-Object {$owned -contains $_.ProcessId} | ForEach-Object {
[PSCustomObject]@{pid=$_.ProcessId;cpuMs=($_.KernelModeTime+$_.UserModeTime)/10000;rss=[long]$_.WorkingSetSize;privateBytes=[long]$_.PrivatePageCount}
} | ConvertTo-Json -Compress
`;
  const rows = [
    JSON.parse(
      execFileSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", ps],
        { encoding: "utf8", windowsHide: true, timeout: 20000 },
      ),
    ),
  ].flat();
  assert(rows.some((row) => row.pid === proc.pid && row.rss > 0));
  const entry = {
    stage,
    ms: performance.now() - started,
    rows,
    privateBytes: rows.reduce((v, r) => v + r.privateBytes, 0),
  };
  report.resources.push(entry);
  save();
  return entry;
}
function p95(values: number[]) {
  assert(
    values.length && values.every((n: number) => Number.isFinite(n) && n >= 0),
  );
  return [...values].sort((a, b) => a - b)[Math.ceil(0.95 * values.length) - 1];
}
try {
  await once(proc, "spawn");
  const url = "http://127.0.0.1:" + port;
  await until("WebView", () =>
    fetch(url + "/json/list", { signal: AbortSignal.timeout(600) })
      .then((r) => r.json())
      .then((list) =>
        list.some((t: { url: string }) => t.url.includes("tauri.localhost")),
      )
      .catch(() => false),
  );
  browser = await chromium.connectOverCDP(url, { timeout: 8000 });
  const page = await until("page", () =>
    browser
      .contexts()
      .flatMap((c) => c.pages())
      .find((p) => p.url().includes("tauri.localhost")),
  );
  page.setDefaultTimeout(15000);
  await page.waitForFunction(
    () =>
      document.activeElement?.classList.contains("xterm-helper-textarea") &&
      document
        .querySelector(".xterm-cursor")
        ?.parentElement?.textContent.trimEnd() === "CNP>",
  );
  report.startupMs = performance.now() - started;
  report.host.webview = browser.version();
  report.host.viewport = await page.evaluate(() => [
    innerWidth,
    innerHeight,
    devicePixelRatio,
  ]);
  report.pid = proc.pid;
  console.log("Cold profile to prompt", report.startupMs);
  await delay(1000);
  const a = sample("idle-start");
  await delay(5000);
  const b = sample("idle-end");
  report.idleCorePercent =
    (100 *
      b.rows.reduce(
        (v, r) =>
          v + r.cpuMs - (a.rows.find((s) => s.pid === r.pid)?.cpuMs ?? r.cpuMs),
        0,
      )) /
    (b.ms - a.ms);
  const info = await workload({ page, cwd, until });
  report.workload = info;
  console.log("Workload ready");
  const c = sample("load-start");
  if (process.argv.includes("--timing")) {
    report.diagnostic = true;
    report.status = "incomplete";
    await page.evaluate(installTiming as () => void);
  }
  try {
    report.raw = await metrics({ page, cwd, until, info });
  } catch (error) {
    if (report.diagnostic)
      report.partialTiming = await page
        .evaluate(() => window.bench92?.timing)
        .catch(() => undefined);
    throw error;
  }
  const d = sample("load-end");
  report.growthPrivateBytes = d.privateBytes - c.privateBytes;
  report.p95 = Object.fromEntries(
    ["keyMs", "switchMs", "frameMs", "boardFrameMs", "noisyFrameMs"].map(
      (name) => [
        name,
        p95(
          report.raw![
            name as
              "keyMs" | "switchMs" | "frameMs" | "boardFrameMs" | "noisyFrameMs"
          ],
        ),
      ],
    ),
  );
  report.frames = Object.fromEntries(
    ["frameMs", "boardFrameMs", "noisyFrameMs"].map((k) => {
      const values =
        report.raw![k as "frameMs" | "boardFrameMs" | "noisyFrameMs"];
      return [
        k,
        {
          count: values.length,
          meanMs:
            values.reduce((sum: number, v: number) => sum + v, 0) /
            values.length,
          over25ms: values.filter((v: number) => v > 25).length,
          maxMs: Math.max(...values),
        },
      ];
    }),
  );
  report.meets = {
    startup: report.startupMs < 2000,
    key: report.p95.keyMs < 30,
    switch: report.p95.switchMs < 100,
    frame: report.p95.frameMs <= 1000 / 60,
    board: report.p95.boardFrameMs <= 1000 / 60,
    noisy: report.p95.noisyFrameMs <= 1000 / 60,
  };
  console.log(report.p95, report.meets);
  save();
  const { dense } = await import("./dense.ts");
  await dense(page);
  report.dense = true;
  await quitCanopy(page);
  await untilExit();
  report.cleanExit = true;
  const status = Object.values(report.meets).every(Boolean)
    ? "within-targets"
    : "outside-targets";
  if (status === "outside-targets") process.exitCode = 2;
  if (report.diagnostic) assertTiming(report.raw, report.workload);
  report.status = report.diagnostic ? "diagnostic" : status;
} finally {
  save();
  if (proc.pid && proc.exitCode === null && proc.signalCode === null)
    proc.kill();
  if (proc.pid) await exited;
  await browser?.close().catch(() => {});
  await profile.dispose();
}
async function untilExit() {
  let timer: NodeJS.Timeout | undefined;
  try {
    assert.equal(
      (
        await Promise.race([
          exited,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(Error("Quit timeout")), 20000);
          }),
        ])
      )[0],
      0,
    );
  } finally {
    clearTimeout(timer);
  }
}
