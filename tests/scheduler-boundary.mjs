import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
const { packages } = JSON.parse(
  execFileSync(
    "cargo",
    ["metadata", "--locked", "--offline", "--format-version", "1", "--no-deps"],
    { encoding: "utf8", windowsHide: true },
  ),
);
const scheduler = packages.find((p) => p.name === "canopy-scheduler");
assert(scheduler, "Missing scheduler crate");
const allowed = new Set(["anyhow", "rusqlite", "serde", "serde_json"]);
for (const dependency of scheduler.dependencies) {
  assert(
    allowed.has(dependency.name) &&
      !dependency.path &&
      !dependency.rename &&
      dependency.source ===
        "registry+https://github.com/rust-lang/crates.io-index",
    "Unexpected scheduler dependency " +
      dependency.name +
      ". Put code that needs it in orchestration/ or src/.",
  );
}
console.log("Scheduler dependency boundary passed");
