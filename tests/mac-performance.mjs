// Measures the app in its own macOS webview: keys, output and scrolling.
//   node tests/mac-performance.mjs [--runs 5] [--exe A --exe B] [--phases ...]
// Two builds take turns, so that both meet the same load. A build needs the
// probe, so make it with debug assertions for Canopy alone:
//   cargo build --release -p canopy --bin canopy \
//     --config 'profile.release.package.canopy.debug-assertions=true'
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import { once } from "node:events";
import { loadavg, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { configure } from "../tools/toolchain.mjs";

assert.equal(process.platform, "darwin", "Requires a native macOS desktop");
configure();
const { values } = parseArgs({
  options: {
    exe: { type: "string", multiple: true },
    runs: { type: "string", default: "5" },
    phases: { type: "string", default: "idle,busy,flood,scroll,screen" },
    keys: { type: "string", default: "50" },
    megabytes: { type: "string", default: "20" },
    out: { type: "string" },
  },
});
const builds = values.exe ?? [
  join(process.env.CARGO_TARGET_DIR || "target", "release", "canopy"),
];
const base = fs.mkdtempSync(join(tmpdir(), "canopy-perf-"));
const text = join(base, "text");
const stream = resolve("tests/mac-stream.cjs");
execFileSync(process.execPath, [stream, "text", text, values.megabytes]);
const ps = (...args) =>
  execFileSync("/bin/ps", args, { encoding: "utf8" }).trim().split("\n");
const webkit = () =>
  ps("-axo", "pid=,comm=")
    .filter((line) => line.includes("com.apple.WebKit."))
    .map((line) => line.trim().split(/\s+/)[0]);
const seconds = (time) =>
  time.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);

async function run(exe, index) {
  const profile = join(base, "run-" + index);
  fs.mkdirSync(profile);
  // A long prompt would fold the line that the keys fill.
  fs.writeFileSync(join(profile, ".bash_profile"), "PS1='CNP>'\n");
  const probe = join(profile, "probe.js");
  const plan = {
    keys: Number(values.keys),
    phases: values.phases.split(","),
    stream: `'${process.execPath}' '${stream}'`,
    text,
  };
  fs.writeFileSync(
    probe,
    fs
      .readFileSync("tests/mac-probe.js", "utf8")
      .replace("/*PLAN*/ {}", () => JSON.stringify(plan)),
  );
  const before = new Set(webkit());
  const app = spawn(resolve(exe), ["--shell", "/bin/bash", "--cwd", profile], {
    env: {
      CANOPY_TEST: profile,
      CANOPY_OBSERVE: "1",
      CANOPY_PROBE: probe,
      HOME: profile,
      HISTFILE: "/dev/null",
      BASH_SILENCE_DEPRECATION_WARNING: "1",
      LANG: "en_US.UTF-8",
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const pids = () => [
    String(app.pid),
    ...webkit().filter((pid) => !before.has(pid)),
  ];
  // The processor time of the app and of the processes of its webview.
  const usage = () => ({
    cpu: ps("-o", "time=", "-p", pids().join(",")).reduce(
      (sum, time) => sum + seconds(time.trim()),
      0,
    ),
    at: performance.now(),
  });
  // What the system charges those processes for. It stops them for a moment,
  // so it runs only after the last phase.
  const megabytes = () => {
    const report = execFileSync(
      "/usr/bin/footprint",
      pids().flatMap((pid) => ["-p", pid]),
      { encoding: "utf8", timeout: 30000, maxBuffer: 1 << 26 },
    );
    const units = { KB: 1 / 1024, MB: 1, GB: 1024 };
    return [...report.matchAll(/\]: .*Footprint: ([\d.]+) (KB|MB|GB)/g)].reduce(
      (sum, [, size, unit]) => sum + Number(size) * units[unit],
      0,
    );
  };
  const marks = {};
  let memory;
  let state;
  createInterface({ input: app.stdout }).on("line", (line) => {
    if (!line.startsWith("CANOPY_OBSERVATION ")) return;
    const next = JSON.parse(line.slice(19));
    if (next.phase !== state?.phase) marks[next.phase] = usage();
    state = next;
  });
  try {
    const end = Date.now() + 90000;
    while (state?.phase !== "done") {
      if (state?.phase === "covered") return;
      assert(
        app.exitCode === null && app.signalCode === null && Date.now() < end,
        `Stopped: ${app.exitCode} ${app.signalCode} ${JSON.stringify(state)}`,
      );
      await delay(100);
    }
    // WebKit gives memory back some seconds after the last drawing.
    await delay(6000);
    memory = Math.round(megabytes());
  } finally {
    app.kill("SIGKILL");
    await once(app, "exit");
  }
  assert(!state.error, state.error);
  assert(!state.hidden, "The window was not in view");
  // Processor use in each phase, in percent of one core.
  const names = Object.keys(marks);
  names.slice(0, -1).forEach((name, i) => {
    const [a, b] = [marks[name], marks[names[i + 1]]];
    const target = state.results[name.replace("-measured", "")];
    if (!target || name + "-measured" in marks) return;
    target.cpu = Math.round((1e5 * (b.cpu - a.cpu)) / (b.at - a.at));
    target.cpuSeconds = Math.round(100 * (b.cpu - a.cpu)) / 100;
  });
  state.results.memory = memory;
  return state.results;
}

const flat = (value, path = "", out = {}) => {
  for (const [key, inner] of Object.entries(value))
    if (typeof inner === "object") flat(inner, path + key + ".", out);
    else out[path + key] = Number(inner);
  return out;
};
const results = builds.map(() => []);
console.log(
  "Load",
  loadavg()
    .map((n) => n.toFixed(1))
    .join(" "),
);
try {
  let index = 0;
  for (let i = 0; i < Number(values.runs); i++)
    for (const [b, exe] of builds.entries()) {
      let result;
      for (let tries = 0; !result; tries++) {
        assert(tries < 5, "The window was not in view");
        result = await run(exe, index++);
      }
      results[b].push(result);
      console.log(exe, JSON.stringify(result));
    }
} finally {
  fs.rmSync(base, { recursive: true, force: true });
}
const table = {};
for (const [b, runs] of results.entries())
  for (const key of Object.keys(flat(runs[0]))) {
    const all = runs.map((r) => flat(r)[key]).sort((x, y) => x - y);
    (table[key] ??= {})["build " + (b + 1)] =
      `${all[all.length >> 1]} (${all[0]} to ${all.at(-1)})`;
  }
console.table(table);
if (values.out)
  fs.writeFileSync(
    values.out,
    JSON.stringify({ builds, load: loadavg(), results }, null, 2) + "\n",
  );
