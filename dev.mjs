import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { fast } from "./tools/checks.mjs";
import { configure, doctor, npmCommand } from "./tools/toolchain.mjs";
import { createProfile } from "./tools/profile.mjs";

process.chdir(fileURLToPath(new URL(".", import.meta.url)));
configure();
const [command, arg] = process.argv.slice(2);
const runs = resolve(".tools/runs");
const mac = process.platform === "darwin";
const exe = resolve(
  process.env.CARGO_TARGET_DIR || "target",
  "debug",
  mac ? "canopy" : "canopy.exe",
);
const write = (file, data) =>
  writeFileSync(file, JSON.stringify(data, null, 2) + "\n", { flag: "wx" });
function execute(bin, ...args) {
  execFileSync(bin, args, {
    windowsHide: true,
    stdio: "inherit",
    timeout: 1800000,
  });
}
function report() {
  const result = doctor();
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) throw Error("Resolve failed doctor checks before building");
}
function collect(name) {
  if (!/^(check|scenario|benchmark)-[a-z0-9]{6}$/i.test(name ?? ""))
    throw Error("Specify a run ID printed by dev.mjs");
  const entry = readdirSync(runs, { withFileTypes: true }).find(
    (e) => e.name === name && e.isDirectory(),
  );
  if (!entry) throw Error("Unknown run");
  const root = join(runs, name);
  const files = [];
  function visit(dir) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name);
      if (e.isDirectory()) visit(path);
      else if (
        e.isFile() &&
        /^(?:[\w-]+\.(?:png|json)|marker\.txt)$/.test(e.name)
      ) {
        files.push({
          file: relative(root, path),
          sha256: createHash("sha256").update(readFileSync(path)).digest("hex"),
        });
      }
    }
  }
  visit(root);
  if (!files.some((e) => e.file === "result.json"))
    throw Error("No completed result for this run");
  console.log(JSON.stringify({ run: name, files }, null, 2));
}
async function main() {
  if (command === "doctor") return report();
  if (command === "collect-evidence") return collect(arg);
  if (command === "cargo") {
    const result = spawnSync("cargo", process.argv.slice(3), {
      stdio: "inherit",
      windowsHide: true,
    });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
    return;
  }
  if (
    !["bootstrap", "check", "run-isolated", "scenario", "benchmark"].includes(
      command,
    )
  )
    throw Error(
      "Use doctor, bootstrap, check, cargo, run-isolated, scenario, benchmark or collect-evidence",
    );
  if (!mac && process.platform !== "win32")
    throw Error("Native checks need Windows or macOS");
  if (command === "check" && arg === "fast") return fast();
  if (command === "check" && arg && arg !== (mac ? "macos" : "windows"))
    throw Error("Native check requires the requested Windows or macOS host");
  if (command === "bootstrap") {
    report();
    const manifest = JSON.parse(readFileSync("package.json", "utf8"));
    const missing = Object.keys({
      ...manifest.dependencies,
      ...manifest.devDependencies,
    }).some((name) => !existsSync(join("node_modules", name, "package.json")));
    if (missing || arg === "--install")
      execute(...npmCommand(), "ci", "--no-audit", "--no-fund");
    execute(process.execPath, "node_modules/vite/bin/vite.js", "build");
    execute("cargo", "build", "--locked");
    return report();
  }
  if (command !== "check" && !existsSync(exe))
    throw Error("Run node dev.mjs bootstrap first");
  mkdirSync(runs, { recursive: true });
  const root = mkdtempSync(join(runs, command + "-"));
  console.log("Run directory", relative(process.cwd(), root));
  if (command === "benchmark" && arg === "load") {
    if (mac) throw Error("The release workload currently requires Windows");
    process.env.CANOPY_EVIDENCE_DIR = root;
    try {
      execute(process.execPath, "tests/performance.mjs");
    } catch (error) {
      if (error.status !== 2) throw error;
      process.exitCode = 2;
    }
    const measured = JSON.parse(
      readFileSync(join(root, "performance.json"), "utf8"),
    );
    write(join(root, "result.json"), {
      command,
      platform: process.platform,
      scenario: "load",
      status: measured.status,
    });
    return;
  }
  if (command === "run-isolated") {
    const profile = await createProfile(root, "manual", { debug: false });
    try {
      const copy = join(profile.dir, mac ? "canopy" : "canopy.exe");
      copyFileSync(exe, copy);
      const loader = "WebView2Loader.dll";
      if (existsSync(join(dirname(exe), loader)))
        copyFileSync(join(dirname(exe), loader), join(profile.dir, loader));
      const app = spawn(
        copy,
        ["--shell", mac ? "/bin/bash" : "cmd.exe", "--cwd", profile.cwd],
        {
          cwd: profile.cwd,
          env: profile.env,
          windowsHide: true,
        },
      );
      console.log(
        "Use Quit to end this temporary session. After closing its window, press Enter here to reopen.",
      );
      const input = createInterface({ input: process.stdin });
      input.on("line", () => {
        if (app.exitCode === null && existsSync(join(profile.dir, "owner")))
          writeFileSync(join(profile.dir, "open"), "");
      });
      try {
        const [code] = await once(app, "exit");
        if (code !== 0) throw Error("Isolated runtime failed");
      } finally {
        input.close();
      }
    } finally {
      await profile.dispose();
    }
    return;
  }
  const scenario =
    command === "benchmark"
      ? "latency"
      : (arg ?? (mac ? "reattach" : "concurrent"));
  if (mac && command !== "check" && !["browser", "reattach"].includes(scenario))
    throw Error("This scenario currently requires Windows");
  const result = { command, platform: process.platform };
  if (command === "scenario" && scenario === "concurrent") {
    const { concurrent } = await import("./tests/concurrent.mjs");
    result.profiles = await concurrent(root, exe);
    console.log("Concurrent profiles", JSON.stringify(result.profiles));
    if (process.env.CANOPY_EVIDENCE_DIR) {
      for (const { label, output } of result.profiles) {
        mkdirSync(join(process.env.CANOPY_EVIDENCE_DIR, label));
        copyFileSync(
          join(root, output),
          join(process.env.CANOPY_EVIDENCE_DIR, output),
        );
      }
      write(
        join(process.env.CANOPY_EVIDENCE_DIR, "concurrent.json"),
        result.profiles,
      );
    }
  } else {
    process.env.CANOPY_EVIDENCE_DIR = root;
    if (command === "check")
      execute(process.execPath, "verify.mjs", mac ? "macos" : "windows");
    else if (mac && scenario === "reattach") {
      execute(process.execPath, "tests/mac-desktop.mjs");
      result.scenario = scenario;
    } else if (
      [
        "multiplex",
        "splits",
        "moves",
        "projects",
        "restart",
        "activity",
        "board",
        "queue",
        "run",
        "night",
        "recover",
        "palette",
      ].includes(scenario)
    ) {
      execute(process.execPath, "tests/" + scenario + ".mjs");
      result.scenario = scenario;
    } else if (scenario === "browser") {
      execute(process.execPath, "tests/browser-check.mjs");
      result.scenario = scenario;
    } else {
      if (
        ![
          "latency",
          "parity",
          "alternate",
          "interactions",
          "missing",
          "codex",
        ].includes(scenario)
      )
        throw Error("Unknown scenario");
      execute(process.execPath, "tests/desktop.mjs", "--focused", scenario);
      result.scenario = scenario;
    }
  }
  write(join(root, "result.json"), { ...result, status: "passed" });
}
main().catch((error) => {
  console.error(error.message);
  console.error("Reproduce with node dev.mjs", command ?? "doctor", arg ?? "");
  process.exitCode = 1;
});
