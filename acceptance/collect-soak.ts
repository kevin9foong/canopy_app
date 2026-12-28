import { createHash } from "node:crypto";
import {
  existsSync,
  statSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  renameSync,
  mkdtempSync,
} from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { audit } from "./soak-audit.ts";

// Collect a single already-running test. Only a reviewed run can close 8.3.
const [run, mode] = process.argv.slice(2);
assert(/^soak-[a-zA-Z0-9_-]{6}$/.test(run));
assert(!mode || mode === "--follow");
const dir = join(".tools", "runs", run);
const source = (file: string) => join(dir, file);
const dest = join("evidence", "8.3", "overnight", run);
const config = JSON.parse(readFileSync(source("config.json"), "utf8"));
assert.equal(config.mode, "--overnight");
const deadline = Date.parse(config.started) + 13 * 3600000;
const finished = () => existsSync(source("result.json"));
if (mode === "--follow") {
  console.log("Collecting", run, "when its runner writes a final result");
  while (!finished() && Date.now() < deadline) {
    await delay(30000);
    if (
      !finished() &&
      Date.now() - statSync(source("cycles.jsonl")).mtimeMs > 300000
    )
      break;
  }
}
assert(finished(), "No final result. Gate remains open.");
const files = ["config.json", "cycles.jsonl", "resources.jsonl", "result.json"];
const data = files.map((file) => readFileSync(source(file)));
const summary = await audit(dir);
assert(summary);
assert(!existsSync(dest), "Preserve existing archived result");
const parent = join("evidence", "8.3", "overnight");
mkdirSync(parent, { recursive: true });
const staged = mkdtempSync(join(parent, ".pending-"));
const digests: string[] = [];
function add(file: string, bytes: string | Buffer) {
  writeFileSync(join(staged, file), bytes, { flag: "wx" });
  digests.push(createHash("sha256").update(bytes).digest("hex") + "  " + file);
}
for (const [i, file] of files.entries()) {
  assert(
    data[i].equals(readFileSync(source(file))),
    "Run changed during audit",
  );
  add(file, data[i]);
}
add("audit.json", JSON.stringify({ run, summary }, null, 2) + "\n");
writeFileSync(join(staged, "SHA256SUMS"), digests.join("\n") + "\n", {
  flag: "wx",
});
renameSync(staged, dest);
console.log("Archived for review", dest, summary);
