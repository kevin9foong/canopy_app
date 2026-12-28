import type { InstallReport, Installed } from "../tests/harness.ts";
import type { Browser } from "playwright-core";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { chromium } from "playwright-core";
import {
  mkdirSync,
  existsSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { createConnection } from "node:net";
import { release } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createProfile } from "../tools/profile.ts";

assert.equal(process.platform, "win32");
assert.equal(process.arch, "x64");
const [installer, destination, expected, scenario] = process.argv.slice(2);
assert(
  process.argv.length === 6 &&
    ["terminal", "tui", "cwd", "managed", "input"].includes(scenario),
  "Expected candidate setup, fresh output path, setup SHA256 and terminal|tui|cwd|managed|input",
);
assert.match(expected, /^[0-9a-f]{64}$/i);
const setup = resolve(installer);
const output = resolve(destination);
const sha256 = (path: string | URL) =>
  createHash("sha256").update(readFileSync(path)).digest("hex");
const manifest = JSON.parse(
  readFileSync(join(dirname(setup), "package.json"), "utf8"),
);
const version = /^version\s*=\s*"(\d+\.\d+\.\d+-rc\.\d+)"/m.exec(
  readFileSync("Cargo.toml", "utf8"),
)?.[1];
assert(version);
assert.equal(manifest.version, version);
assert.equal(manifest.host, process.platform);
assert.equal(manifest.arch, process.arch);
assert.equal(manifest.archive, `Canopy-${version}-windows-x64-setup.exe`);
assert.equal(basename(setup), manifest.archive);
assert.equal(manifest.sha256, expected.toLowerCase());
assert.equal(sha256(setup), manifest.sha256);
const source = join(dirname(setup), "source.sha256");
assert.equal(sha256(source), manifest.source);
for (const line of readFileSync(source, "utf8").trimEnd().split(/\r?\n/)) {
  const [, hash, file] = /^([0-9a-f]{64})  (.+)$/.exec(line)!;
  assert(
    /^[a-zA-Z0-9_./-]+$/.test(file) &&
      !file.includes("..") &&
      !file.startsWith("/"),
  );
  assert.equal(sha256(file), hash, file);
}
// Input probes may run as supplementary evidence against a frozen build.
// Verify every build source above, and record the actual harness separately.
const input = scenario === "input";
const driver = input ? "terminal" : scenario;
const terminal =
  driver === "cwd" ? checkCwd : (await import(`./${driver}.ts`)).terminal;
const harnessHash = (path: string) => sha256(new URL(path, import.meta.url));
if (!input)
  assert.equal(
    harnessHash("./candidate.ts"),
    sha256("acceptance/candidate.ts"),
  );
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
    installed: harnessHash("./candidate.ts"),
    [driver]: harnessHash(
      driver === "cwd" ? "./candidate.ts" : `./${driver}.ts`,
    ),
    profile: harnessHash("../tools/profile.ts"),
    ...(input && {
      find: harnessHash("./find.ts"),
      paste: harnessHash("./paste.ts"),
      probe: sha256("tests/probe.cjs"),
      window: sha256("tests/window.ps1"),
    }),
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
    report.terminal = await terminal({ exe, cwd, env, port, output, input });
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
console.log(
  `Installed Windows candidate ${scenario} checks and cleanup passed`,
);

async function checkCwd({ exe, cwd, env, port, output }: Installed) {
  const url = "http://127.0.0.1:" + port;
  const isApp = (location: string) =>
    /^https?:\/\/tauri\.localhost\//.test(location);
  const title = "Review parent directory";
  const instruction = "echo started>unexpected.log";
  const child = join(cwd, "child");
  mkdirSync(child);
  // Keep the parent component literal. path.join would normalize it away.
  const directory = child + "\\..";
  const marker = join(cwd, "unexpected.log");
  const screenshots: string[] = [];
  let id;
  async function until<T>(label: string, check: () => T | Promise<T>) {
    const deadline = Date.now() + 20000;
    while (!(await check())) {
      assert(Date.now() < deadline, label + " timed out");
      await delay(100);
    }
  }
  async function launch(restored: boolean) {
    const app = spawn(exe, ["--shell", "cmd.exe", "--cwd", cwd], {
      cwd,
      env,
      windowsHide: true,
      stdio: "ignore",
    });
    await once(app, "spawn");
    let browser!: Browser;
    try {
      await until("Installed board WebView", async () => {
        assert.equal(app.exitCode, null);
        return fetch(url + "/json/list", { signal: AbortSignal.timeout(1200) })
          .then((r) => r.json())
          .then((targets) => targets.some((t: { url: string }) => isApp(t.url)))
          .catch(() => false);
      });
      await delay(650);
      browser = await chromium.connectOverCDP(url, { timeout: 10000 });
      const page = browser
        .contexts()
        .flatMap((c) => c.pages())
        .find((p) => isApp(p.url()))!;
      assert(page);
      page.setDefaultTimeout(12000);
      await page.bringToFront();
      if (restored) {
        await page.locator('[data-state="Session ended"]').waitFor();
        await page
          .getByRole("button", { name: "New terminal", exact: true })
          .click();
      }
      await page
        .locator(".xterm-helper-textarea:focus")
        .waitFor({ state: "attached" });
      await page.keyboard.type(".\\node.exe p.cjs");
      await page.keyboard.press("Enter");
      const grid = page.locator(".xterm-rows:visible");
      const probe = /PID=(\d+)\s*TOKEN=undefined\s*SIZE=/;
      await grid.filter({ hasText: probe }).waitFor();
      const shellPid = Number(probe.exec((await grid.textContent())!)![1]);
      assert(shellPid > 0 && !gone(shellPid));
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      const tasks = page.getByRole("dialog", { name: "Tasks", exact: true });
      const panel = (name: string) =>
        tasks.getByRole("complementary", { name, exact: true });
      const card = tasks.locator("[data-task]").filter({ hasText: title });
      await page.keyboard.press("Control+Shift+b");
      if (!restored) {
        await button("New task").click();
        const form = panel("New task");
        await form.getByLabel("Which command should run?").fill(instruction);
        await form.getByLabel("Folder").fill(directory);
        await form.getByLabel("Name", { exact: true }).fill(title);
        await button("Save task").click();
        id = Number(await card.getAttribute("data-task"));
        assert(id > 0);
      } else await card.locator(".step-card").click();
      await panel(title).getByText(instruction, { exact: true }).waitFor();
      const folder = panel(title).getByText(directory, { exact: true });
      await folder.waitFor();
      await button("Run 1 task").click();
      await tasks
        .getByRole("alert")
        .filter({ hasText: "Choose a folder that exists" })
        .waitFor();
      assert.equal(await card.getAttribute("data-status"), "idle");
      const screenshot = restored ? "cwd-restored.png" : "cwd-rejected.png";
      await tasks.screenshot({
        mask: [folder],
        maskColor: "#32363d",
        path: join(output, screenshot),
      });
      screenshots.push(screenshot);
      await button("Terminal").click();
      await button("Quit").click();
      await until(
        "Quit and shell cleanup",
        async () =>
          app.exitCode !== null && gone(shellPid) && (await portClosed(port)),
      );
      assert.equal(app.exitCode, 0);
      assert(!existsSync(marker));
      return { runtimePid: app.pid, shellPid };
    } finally {
      if (app.exitCode === null && app.signalCode === null) {
        const exited = once(app, "exit");
        app.kill();
        await exited;
      }
      await browser?.close().catch(() => {});
    }
  }
  const first = await launch(false);
  const second = await launch(true);
  return {
    ...second,
    first,
    id,
    revision: 1,
    rejectedBeforeDispatch: true,
    attempts: 0,
    taskRestored: true,
    screenshots,
  };
}
