import type { InstallReport } from "../tests/harness.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { release } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createProfile } from "../tools/profile.ts";

assert.equal(process.platform, "win32");
assert.equal(process.arch, "x64");
assert(
  process.argv.length === 4 ||
    (process.argv.length === 5 && process.argv[4] === "tui"),
  "Expected RC1 setup and fresh output path, optionally followed by tui",
);
const scenario = process.argv[4] ?? "terminal";
const setup = resolve(process.argv[2]);
const output = resolve(process.argv[3]);
const sha256 = (path: string | URL) =>
  createHash("sha256").update(readFileSync(path)).digest("hex");
const manifest = JSON.parse(readFileSync("evidence/10.1/package.json", "utf8"));
assert.equal(manifest.version, "1.0.0-rc.1");
assert.equal(basename(setup), manifest.archive);
assert.equal(
  manifest.sha256,
  "8d48ab843550a159583e05aa752b7e53ff50338f988833f1ef182438f658c9ca",
);
assert.equal(sha256(setup), manifest.sha256);
assert.equal(sha256("evidence/10.1/source.sha256"), manifest.source);
const { terminal } = await import(`./${scenario}.ts`);

function gone(pid: number) {
  assert(Number.isSafeInteger(pid) && pid > 0);
  try {
    process.kill(pid!, 0);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    return true;
  }
}

function portClosed(port: number) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(port, "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", (error) =>
      (error as NodeJS.ErrnoException).code === "ECONNREFUSED"
        ? resolve(true)
        : reject(error),
    );
  });
}

const report: InstallReport = {
  at: new Date().toISOString(),
  host: process.platform,
  release: release(),
  arch: process.arch,
  node: process.version,
  version: manifest.version,
  scenario,
  source: manifest.source,
  setupSha256: manifest.sha256,
  harness: {
    installed: sha256("acceptance/installed.ts"),
    [scenario]: sha256(`acceptance/${scenario}.ts`),
    profile: sha256("tools/profile.ts"),
  },
};
const profile = await createProfile(dirname(output), basename(output));
const { cwd, env, port } = profile;
env.PROMPT = "CNP$G";
const programs = join(env.LOCALAPPDATA!, "Programs", "Canopy");
const data = join(env.LOCALAPPDATA!, "Canopy");
const exe = join(programs, "canopy.exe");
function runSetup(action: string) {
  assert.equal(sha256(setup), manifest.sha256);
  execFileSync(setup, [action], {
    cwd,
    env,
    timeout: 30000,
    windowsHide: true,
    stdio: "ignore",
  });
}

try {
  assert(!existsSync(programs) && !existsSync(data));
  assert(await portClosed(port!));
  runSetup("install");
  try {
    assert.deepEqual(readdirSync(programs).sort(), [
      ".canopy-install",
      "WebView2Loader.dll",
      "canopy.exe",
      "version.txt",
    ]);
    assert.equal(
      readFileSync(join(programs, "version.txt"), "utf8"),
      report.version,
    );
    report.payload = {
      "canopy.exe": sha256(exe),
      "WebView2Loader.dll": sha256(join(programs, "WebView2Loader.dll")),
    };
    assert.deepEqual(report.payload, manifest.payload);
    report.terminal = await terminal({ exe, cwd, env, port, output });
    const { runtimePid, shellPid } = report.terminal!;
    const deadline = Date.now() + 15000;
    while (!gone(runtimePid) || !gone(shellPid) || !(await portClosed(port!))) {
      assert(Date.now() < deadline, "Runtime, shell or WebView still active");
      await delay(150);
    }
    report.shutdownVerified = true;
  } finally {
    runSetup("uninstall");
    assert(!existsSync(programs));
    report.uninstalled = true;
  }
} finally {
  await profile.dispose();
  assert(!existsSync(profile.dir) && !existsSync(cwd));
}
report.profileRemoved = true;
writeFileSync(
  join(output, "installed.json"),
  JSON.stringify(report, null, 2) + "\n",
  {
    flag: "wx",
  },
);
console.log("Installed Windows RC1 terminal checks and cleanup passed");
