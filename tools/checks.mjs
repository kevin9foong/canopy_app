import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { configure } from "./toolchain.mjs";

const node = (...args) => [process.execPath, ...args];

// Checks that need no desktop, browser or release build. verify.mjs runs the
// same list, so a passing fast check covers the start of the full check.
export const headless = [
  ["cargo", "fmt", "--all", "--", "--check"],
  node("tests/quality.mjs"),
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
  ),
  node("tests/ipc-check.mjs"),
  node("tests/scheduler-boundary.mjs"),
  node("node_modules/typescript/bin/tsc", "--noEmit"),
  node("node_modules/vitest/vitest.mjs", "run"),
  // Tauri embeds dist at compile time, so build it before Clippy.
  node("node_modules/vite/bin/vite.js", "build"),
  [
    "cargo",
    "clippy",
    "--workspace",
    "--locked",
    "--all-targets",
    "--",
    "-D",
    "warnings",
  ],
  ["cargo", "test", "--workspace", "--locked", "--quiet", "--no-fail-fast"],
];

export function prepare() {
  configure();
  if (process.env.UPDATE_BINDINGS !== undefined)
    throw Error(
      "Unset UPDATE_BINDINGS before verification. Regenerate separately.",
    );
  process.env.CARGO_NET_OFFLINE = "true";
}

// Run every check even after a failure, and print output only for failures.
export function fast() {
  prepare();
  if (!existsSync("node_modules/vite"))
    throw Error("Run node dev.mjs bootstrap first");
  const failed = [];
  for (const [bin, ...args] of headless) {
    // The local Cargo is not on the caller's PATH, so print a command that is.
    const prefix = bin === "cargo" ? "node dev.mjs cargo" : "node";
    const command = [prefix, ...args].join(" ");
    const start = performance.now();
    const result = spawnSync(bin, args, {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      timeout: 900000,
      windowsHide: true,
    });
    const seconds = ((performance.now() - start) / 1000).toFixed(1);
    const passed = result.status === 0;
    console.log(passed ? "pass" : "FAIL", seconds + "s", command);
    if (passed) continue;
    failed.push(command);
    console.log(result.stdout ?? "", result.stderr ?? "");
    if (result.error) console.log(result.error.message);
  }
  if (failed.length)
    throw Error("Failed checks:\n" + failed.map((c) => "  " + c).join("\n"));
  console.log("Fast checks passed. Desktop and browser scenarios unrun.");
}
