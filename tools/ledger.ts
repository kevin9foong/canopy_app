// Rebuild the milestone index from reviewed run records. Never infer approval
// from the presence of an image or an exit code alone.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

const tests = {
  "01a": ["desktop.ts"],
  "1B.1": ["desktop.ts"],
  "1B.2": ["desktop.ts"],
  "1B.3": ["interactions.ts", "fullscreen.cjs"],
  "1C.1": ["provider-probe.ts", "provider-missing.ts"],
  "1C.2": ["protocol.rs", "provider-schema.ts", "provider-server.ts"],
  "1C.3": ["handoff.rs", "server_handoff.rs"],
  2.1: ["concurrent.ts", "profile-check.ts"],
  2.2: ["browser-check.ts", "ipc-check.ts", "production.ts"],
  2.3: ["mac-desktop.ts", "mac-window.swift"],
  3.1: ["multiplex.ts"],
  3.2: ["splits.ts"],
  3.3: ["moves.ts"],
  4.1: ["projects.ts"],
  4.2: ["restart.ts"],
  4.3: ["activity.ts"],
  5.1: ["scheduler/tests/authorization.rs", "scheduler-boundary.ts"],
  5.2: ["scheduler/tests/graphs.rs", "scheduler/tests/intervals.rs"],
  5.3: ["scheduler/tests/leases.rs", "scheduler/tests/replay.rs"],
  6.1: ["orchestration/tests/dispatch.rs", "server_handoff.rs"],
  6.2: ["orchestration/tests/completion.rs", "protocol.rs"],
  6.3: [
    "orchestration/tests/five.rs",
    "orchestration/tests/workspace.rs",
    "scheduler/tests/stale.rs",
  ],
  7.1: ["tasks.ts"],
  7.2: ["tasks.ts", "scheduler/tests/queue.rs"],
  7.3: ["tasks.ts"],
  8.1: ["tasks.ts", "scheduler/tests/limits.rs"],
  8.2: ["tasks.ts", "scheduler/tests/crash.rs"],
  8.3: ["tasks.ts", "tools/soak.ts", "orchestration/examples/soak.rs"],
  9.1: ["parity.ts", "interactions.ts"],
  9.2: ["performance.ts", "metrics.ts", "workload.ts"],
  9.3: ["dense.ts", "palette.ts", "performance.ts"],
  10.1: ["tools/package.ts", "install.ts"],
  10.2: ["candidate.ts", "overnight.ts", "quality.ts", "production.ts"],
  10.3: ["tools/ledger.ts", "quality.ts"],
};
const read = (file: string) => readFileSync(file, "utf8");
const json = (file: string) => JSON.parse(read(file));
const hash = (file: string) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");
const spec = json("evidence/review.json");
assert.deepEqual(Object.keys(tests).sort(), Object.keys(spec.items).sort());
const rows = Object.entries(tests).map(([item, paths]) => {
  const base = "evidence/" + item + "/";
  const proof = base + "README.md";
  const record = spec.items[item];
  const manifest = base + "manifest.json";
  const scenarios = paths.map((p) => (p.includes("/") ? p : "tests/" + p));
  for (const path of scenarios) assert(existsSync(path), path);
  assert(existsSync(proof), proof);
  const result = {
    item,
    scenarios,
    proof,
    reportHash: hash(proof),
    macOS: "unrun",
    ...record,
  };
  assert(
    ["passed", "partial", "failed", "blocked", "unrun"].includes(
      record.windows,
    ),
  );
  if (existsSync(manifest)) {
    const run = json(manifest);
    result.run = run.run;
    result.artifacts = run.files.length;
    for (const entry of run.files) {
      assert(!entry.file.includes(".."));
      const file = base + entry.file.replaceAll("\\", "/");
      assert.equal(hash(file), entry.sha256, file);
    }
  }
  if (existsSync(base + "source.sha256"))
    result.source = hash(base + "source.sha256");
  return result;
});
const ledger = {
  scope: "Milestone history, with release checks recorded separately",
  ...spec,
  items: rows,
};
writeFileSync(
  "evidence/acceptance.json",
  JSON.stringify(ledger, null, 2) + "\n",
);
const table = rows
  .map(
    (r) =>
      "| [" +
      r.item +
      "](" +
      r.item +
      "/README.md) | " +
      r.windows +
      " | " +
      r.macOS +
      " | " +
      r.scope +
      " |",
  )
  .join("\n");
writeFileSync(
  "evidence/INDEX.md",
  [
    "# Canopy verification index",
    "",
    spec.decision,
    "",
    "[Machine-readable ledger](acceptance.json) · [Review inputs](review.json) · [Compatibility](../PARITY.md)",
    "",
    "Earlier rows cover the named milestone build. See 10.1 and 10.2 for the installable artifact. Rebuild and verify the index from the repository root with `node tools/ledger.ts`.",
    "",
    "| Item | Windows | macOS | Coverage and gaps |",
    "| --- | --- | --- | --- |",
    table,
    "",
  ].join("\n"),
);
console.log(
  "Indexed",
  rows.length,
  "records and verified",
  rows.reduce((sum, r) => sum + (r.artifacts || 0), 0),
  "archived files",
);
