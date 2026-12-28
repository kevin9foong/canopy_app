import { execFileSync, spawn } from "node:child_process";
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
import { configure, doctor, npmCommand } from "./tools/toolchain.ts";
import { dev } from "./tools/dev.ts";
import { createProfile, ownShellEnvironment } from "./tools/profile.ts";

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
const write = (file: string, data: unknown) =>
  writeFileSync(file, JSON.stringify(data, null, 2) + "\n", { flag: "wx" });
function execute(bin: string, ...args: string[]) {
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
function collect(name: string) {
  if (!/^(check|scenario|benchmark)-[a-z0-9]{6}$/i.test(name ?? ""))
    throw Error("Specify a run ID printed by dev.ts");
  const entry = readdirSync(runs, { withFileTypes: true }).find(
    (e) => e.name === name && e.isDirectory(),
  );
  if (!entry) throw Error("Unknown run");
  const root = join(runs, name);
  const files: { file: string; sha256: string }[] = [];
  function visit(dir: string) {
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
  if (command === "dev" && (mac || process.platform === "win32")) return dev();
  if (
    !["bootstrap", "check", "run-isolated", "scenario", "benchmark"].includes(
      command,
    )
  )
    throw Error(
      "Use doctor, bootstrap, dev, check, run-isolated, scenario, benchmark or collect-evidence",
    );
  if (!mac && process.platform !== "win32")
    throw Error("Native checks need Windows or macOS");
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
    throw Error("Run node dev.ts bootstrap first");
  mkdirSync(runs, { recursive: true });
  const root = mkdtempSync(join(runs, command + "-"));
  console.log("Run directory", relative(process.cwd(), root));
  if (command === "benchmark" && arg === "load") {
    if (mac) throw Error("The release workload currently requires Windows");
    process.env.CANOPY_EVIDENCE_DIR = root;
    try {
      execute(process.execPath, "tests/performance.ts");
    } catch (error) {
      if ((error as { status?: number }).status !== 2) throw error;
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
      // On macOS each terminal is the person's own login shell in their
      // home folder, as in the built app. Only Canopy's state is temporary.
      const app = mac
        ? spawn(copy, [], {
            env: { ...ownShellEnvironment(), CANOPY_TEST: profile.dir },
          })
        : spawn(copy, ["--shell", "cmd.exe", "--cwd", profile.cwd], {
            cwd: profile.cwd,
            env: profile.env,
            windowsHide: true,
          });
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
  const result: {
    command: string;
    platform: string;
    scenario?: string;
    profiles?: Awaited<
      ReturnType<typeof import("./tests/concurrent.ts").concurrent>
    >;
  } = { command, platform: process.platform };
  if (command === "scenario" && scenario === "concurrent") {
    const { concurrent } = await import("./tests/concurrent.ts");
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
      execute(process.execPath, "verify.ts", mac ? "macos" : "windows");
    else if (mac && scenario === "reattach") {
      execute(process.execPath, "tests/mac-desktop.ts");
      result.scenario = scenario;
    } else if (
      [
        "multiplex",
        "splits",
        "moves",
        "projects",
        "restart",
        "activity",
        "tasks",
        "palette",
      ].includes(scenario)
    ) {
      execute(process.execPath, "tests/" + scenario + ".ts");
      result.scenario = scenario;
    } else if (scenario === "browser") {
      execute(process.execPath, "tests/browser-check.ts");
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
      execute(process.execPath, "tests/desktop.ts", "--focused", scenario);
      result.scenario = scenario;
    }
  }
  write(join(root, "result.json"), { ...result, status: "passed" });
}
main().catch((error) => {
  console.error(error.message);
  console.error("Reproduce with node dev.ts", command ?? "doctor", arg ?? "");
  process.exitCode = 1;
});
