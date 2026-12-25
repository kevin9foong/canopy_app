import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { configure, npmCommand } from "./tools/toolchain.mjs";

const mac = process.platform === "darwin";
if (!mac && process.platform !== "win32")
  throw Error("Native verification requires Windows or macOS");
const platform = mac ? "macos" : "windows";
if (process.argv[2] && process.argv[2] !== platform)
  throw Error(
    "Native check requires a matching host, current host is " + platform,
  );
console.log("Native verification", platform);
configure();
if (process.env.UPDATE_BINDINGS !== undefined)
  throw Error(
    "Unset UPDATE_BINDINGS before verification. Regenerate separately.",
  );
process.env.CARGO_NET_OFFLINE = "true";
function run(bin, ...args) {
  console.log(">", bin, ...args);
  execFileSync(bin, args, {
    stdio: "inherit",
    windowsHide: true,
    timeout: 900000,
  });
}
const node = (...args) => run(process.execPath, ...args);
if (!existsSync("node_modules/vite")) {
  run(...npmCommand(), "ci", "--offline", "--no-audit", "--no-fund");
}
run("cargo", "fmt", "--all", "--", "--check");
node("tests/quality.mjs");
node(
  "--test",
  "tests/seed-cards.node.mjs",
  "tests/timing.node.mjs",
  "tests/trace.node.mjs",
  "tests/startup.node.mjs",
  "tests/webview-probe.node.mjs",
  "tests/powershell.node.mjs",
  "tests/fresh-identity.node.mjs",
  "tests/toolchain.node.mjs",
  "tests/profile.node.mjs",
);
node("tests/ipc-check.mjs");
node("tests/scheduler-boundary.mjs");
node("node_modules/typescript/bin/tsc", "--noEmit");
node("node_modules/vitest/vitest.mjs", "run");
node("node_modules/vite/bin/vite.js", "build");
node("tests/browser-check.mjs");
run(
  "cargo",
  "clippy",
  "--workspace",
  "--locked",
  "--all-targets",
  "--",
  "-D",
  "warnings",
);
run("cargo", "test", "--workspace", "--locked");
node("tools/soak.mjs", "--smoke");
if (!mac && process.env.CANOPY_CODEX_EXE) {
  node("tests/provider-schema.mjs");
  node("tests/provider-server.mjs");
  run(
    "cargo",
    "test",
    "--locked",
    "--test",
    "server_handoff",
    "--",
    "--ignored",
    "--test-threads=1",
    "--nocapture",
  );
} else {
  console.log(
    "Installed Codex probes unrun. Set CANOPY_CODEX_EXE to enable them.",
  );
}
run("cargo", "build", "--locked");
run("cargo", "build", "--release", "--locked");
if (mac) {
  node("tests/mac-desktop.mjs");
} else {
  for (const profile of ["debug", "release"]) {
    node(
      "tools/windows-manifest.mjs",
      join(process.env.CARGO_TARGET_DIR || "target", profile, "canopy.exe"),
    );
  }
  node("tests/production.mjs");
  node("tests/profile-check.mjs");
  node("dev.mjs", "scenario", "concurrent");
  node("tests/multiplex.mjs");
  node("tests/splits.mjs");
  node("tests/moves.mjs");
  node("tests/projects.mjs");
  node("tests/restart.mjs");
  node("tests/activity.mjs");
  node("tests/board.mjs");
  node("tests/queue.mjs");
  node("tests/run.mjs");
  node("tests/night.mjs");
  node("tests/recover.mjs");
  node("tests/palette.mjs");
  node("tests/desktop.mjs");
}
