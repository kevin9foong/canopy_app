import { configure } from "./toolchain.ts";
import { macPackage } from "./mac-package.ts";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  readFileSync,
  writeFileSync,
  statSync,
  readdirSync,
  mkdirSync,
  mkdtempSync,
} from "node:fs";
import { resolve, join, basename, dirname } from "node:path";
import { release } from "node:os";
import assert from "node:assert/strict";

configure();
const windows = process.platform === "win32";
assert(
  windows || process.platform === "darwin",
  "Build on a native Windows or macOS host",
);
const version = readFileSync("Cargo.toml", "utf8").match(
  /^version\s*=\s*"(\d+\.\d+\.\d+(?:-[.a-zA-Z0-9]+)?)"/m,
)?.[1];
assert(version, "Missing package version");
const sha = (data: string | Buffer) =>
  createHash("sha256").update(data).digest("hex");
const hash = (path: string) => sha(readFileSync(path));
function identity() {
  const paths = [
    "Cargo.toml",
    "Cargo.lock",
    "build.rs",
    "tauri.conf.json",
    "index.html",
    "tsconfig.json",
    "tsconfig.node.json",
    "vitest.config.ts",
    "package.json",
    "package-lock.json",
    "dev.ts",
    "verify.ts",
  ];
  for (const dir of [
    "src",
    "scheduler",
    "orchestration",
    "icons",
    "tests",
    "acceptance",
    "tools",
  ]) {
    for (const file of readdirSync(dir, {
      recursive: true,
      encoding: "utf8",
    })) {
      const path = join(dir, file);
      if (statSync(path).isFile()) paths.push(path.replaceAll("\\", "/"));
    }
  }
  return paths
    .sort()
    .map((file) => hash(file) + "  " + file + "\n")
    .join("");
}
function run(cmd: string, ...args: string[]) {
  execFileSync(cmd, args, { stdio: "inherit", windowsHide: true });
}
const source = identity();

mkdirSync(".tools/packages", { recursive: true });
const out = mkdtempSync(resolve(".tools/packages", version + "-"));
console.log("Local candidate", out);
run(process.execPath, "node_modules/typescript/bin/tsc", "--noEmit");
run(process.execPath, "node_modules/vite/bin/vite.js", "build");
const build = execFileSync(
  "cargo",
  [
    "build",
    "--offline",
    "--locked",
    "--release",
    "--bin",
    "canopy",
    "--message-format=json-render-diagnostics",
  ],
  {
    windowsHide: true,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    maxBuffer: 32 * 1024 * 1024,
  },
);
const outputs = build
  .trim()
  .split("\n")
  .map((s) => JSON.parse(s))
  .filter(
    (item) =>
      item.reason === "compiler-artifact" &&
      item.target.name === "canopy" &&
      item.target.kind.includes("bin") &&
      item.executable,
  );
assert.equal(outputs.length, 1);
const exe = outputs[0].executable;
const target = dirname(exe);
assert.equal(basename(exe), windows ? "canopy.exe" : "canopy");
const host = execFileSync("rustc", ["-Vv"], {
  encoding: "utf8",
  windowsHide: true,
}).match(/^host: (.+)$/m)?.[1];
assert(
  host &&
    (!process.env.CARGO_BUILD_TARGET ||
      host === process.env.CARGO_BUILD_TARGET),
  "Require native Rust target",
);
const payload = { [basename(exe)]: hash(exe) };
let archive, signing, signedExecutable;
if (windows) {
  run(process.execPath, "tools/windows-manifest.ts", exe);
  payload["WebView2Loader.dll"] = hash(join(target, "WebView2Loader.dll"));
  archive = join(
    out,
    "Canopy-" + version + "-windows-" + process.arch + "-setup.exe",
  );
  process.env.CANOPY_PAYLOAD = target;
  process.env.CANOPY_VERSION = version;
  run(
    "rustc",
    "--edition=2021",
    "-Dwarnings",
    "-C",
    "opt-level=s",
    "-C",
    "strip=symbols",
    "tools/setup.rs",
    "-o",
    archive,
  );
  signing = execFileSync(
    "pwsh.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "(Get-AuthenticodeSignature -LiteralPath $env:CANOPY_SETUP_FILE).Status.ToString()",
    ],
    {
      windowsHide: true,
      encoding: "utf8",
      env: { ...process.env, CANOPY_SETUP_FILE: archive },
    },
  ).trim();
} else {
  ({ archive, signedExecutable } = await macPackage({ exe, out, version }));
  signing = "ad hoc, no Developer ID or notarization";
}
assert.equal(sha(identity()), sha(source), "Source changed while packaging");
for (const [file, digest] of Object.entries(payload))
  assert.equal(hash(join(target, file)), digest);
writeFileSync(join(out, "source.sha256"), source);
const summary = {
  version,
  host: process.platform,
  arch: process.arch,
  release: release(),
  node: process.version,
  rust: execFileSync("rustc", ["-Vv"], {
    windowsHide: true,
    encoding: "utf8",
  }).trim(),
  created: new Date().toISOString(),
  source: sha(source),
  payload,
  signedExecutable,
  archive: basename(archive),
  sha256: hash(archive),
  signing,
};
writeFileSync(
  join(out, "package.json"),
  JSON.stringify(summary, null, 2) + "\n",
);
writeFileSync(
  join(out, "SHA256SUMS"),
  [summary.archive, "source.sha256", "package.json"]
    .map((p) => hash(join(out, p)) + "  " + p + "\n")
    .join(""),
);
console.log(summary);
