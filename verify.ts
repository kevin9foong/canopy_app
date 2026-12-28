import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { configure, npmCommand } from "./tools/toolchain.ts";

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
function run(bin: string, ...args: string[]) {
  console.log(">", bin, ...args);
  execFileSync(bin, args, {
    stdio: "inherit",
    windowsHide: true,
    timeout: 900000,
  });
}
const node = (...args: string[]) => run(process.execPath, ...args);
if (!existsSync("node_modules/vite")) {
  run(...npmCommand(), "ci", "--offline", "--no-audit", "--no-fund");
}
run("cargo", "fmt", "--all", "--", "--check");
node("node_modules/typescript/bin/tsc", "-p", "tsconfig.node.json");
node("tests/quality.ts");
node(
  "--test",
  "tests/seed-cards.node.ts",
  "tests/timing.node.ts",
  "tests/trace.node.ts",
  "tests/startup.node.ts",
  "tests/webview-probe.node.ts",
  "tests/powershell.node.ts",
  "tests/fresh-identity.node.ts",
  "tests/toolchain.node.ts",
  "tests/profile.node.ts",
  "tests/dev.node.ts",
);
node("tests/ipc-check.ts");
node("tests/scheduler-boundary.ts");
node("node_modules/typescript/bin/tsc", "--noEmit");
node("node_modules/vitest/vitest.mjs", "run");
node("node_modules/vite/bin/vite.js", "build");
node("tests/browser-check.ts");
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
node("tools/soak.ts", "--smoke");
if (!mac && process.env.CANOPY_CODEX_EXE) {
  node("tests/provider-schema.ts");
  node("tests/provider-server.ts");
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
  node("tests/mac-desktop.ts");
} else {
  for (const profile of ["debug", "release"]) {
    node(
      "tools/windows-manifest.ts",
      join(process.env.CARGO_TARGET_DIR || "target", profile, "canopy.exe"),
    );
  }
  node("tests/production.ts");
  node("tests/profile-check.ts");
  node("dev.ts", "scenario", "concurrent");
  node("tests/multiplex.ts");
  node("tests/splits.ts");
  node("tests/moves.ts");
  node("tests/projects.ts");
  node("tests/restart.ts");
  node("tests/activity.ts");
  node("tests/tasks.ts");
  node("tests/palette.ts");
  node("tests/desktop.ts");
}
