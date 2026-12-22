// Negative controls on a release executable. Only the disposable WebView
// gets a loopback debugger. Never contact an already running user profile.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isCanopyPage } from "./webview-probe.mjs";
import { waitForWebView } from "./startup.mjs";
import { chromium } from "playwright-core";
import { createProfile } from "../tools/profile.mjs";
import { configure } from "../tools/toolchain.mjs";

configure();
const exe = resolve(
  process.env.CARGO_TARGET_DIR || "target",
  "release",
  "canopy.exe",
);
const binary = readFileSync(exe);
for (const marker of [
  "CANOPY_FIVE",
  "CANOPY_TEST",
  "CANOPY_ISOLATED",
  "startup-error.txt",
  "DETACHED-",
]) {
  for (const encoding of ["utf8", "utf16le"])
    assert(
      !binary.includes(Buffer.from(marker, encoding)),
      "Debug marker shipped: " + marker,
    );
}
const root = mkdtempSync(join(tmpdir(), "canopy-production-"));
const profile = await createProfile(root, "release");
const { env, dir, cwd, port } = profile;
assert.equal(env.CANOPY_MANAGED_CODEX_EXE, undefined);
assert.equal(env.CANOPY_CODEX_LOCAL_PORT, undefined);
env.CANOPY_FIVE = "1";
const owner = join(env.LOCALAPPDATA, "Canopy", "owner");
const proc = spawn(exe, ["--shell", "cmd.exe", "--cwd", cwd], {
  cwd,
  env,
  windowsHide: true,
  stdio: "ignore",
});
let browser;
const exited = once(proc, "exit");
async function verifyManagedDisabled(page) {
  const invoke = (command, action) =>
    page.evaluate(
      ({ command, action }) =>
        window.__TAURI_INTERNALS__.invoke(command, { action }),
      { command, action },
    );
  assert.equal(await invoke("managed_action", { kind: "status" }), null);
  await assert.rejects(
    invoke("managed_action", { kind: "decline", attempt: 1 }),
    /Request no longer pending/,
  );
  await assert.rejects(
    invoke("managed_action", { kind: "approve", attempt: 1 }),
    /unknown variant.*approve/i,
  );
  await assert.rejects(
    invoke("managed_action", { kind: "decline", attempt: 1, request: "extra" }),
    /unknown field.*request/i,
  );

  assert.deepEqual(await invoke("board_action", { kind: "list" }), []);
  const [{ id, revision }] = await invoke("board_action", {
    kind: "save",
    id: null,
    revision: null,
    draft: {
      title: "Unconfigured Codex",
      instruction: "Describe this workspace.",
      project: "Release",
      cwd,
      provider: "codex",
      mode: "new",
      session: "",
      dependencies: [],
      inputs: [],
      workspace: null,
      checks: [],
      retries: 0,
      timeoutSeconds: 60,
    },
  });
  const ordered = [{ id, revision }];
  const initial = await invoke("queue_action", { kind: "list" });
  assert.deepEqual(initial.ordered, []);
  const preview = await invoke("queue_action", {
    kind: "replace",
    version: initial.version,
    ordered,
  });
  assert.deepEqual(
    preview.ordered.map(({ id, revision }) => ({ id, revision })),
    ordered,
  );
  await assert.rejects(
    invoke("queue_action", {
      kind: "start",
      version: preview.version,
      ordered,
      concurrency: 1,
    }),
    /Managed Codex is not configured/,
  );
  assert.deepEqual(await invoke("queue_action", { kind: "list" }), preview);
  const details = await invoke("progress_action", { kind: "details", id });
  assert.deepEqual(details.history, []);
}

async function verify() {
  const url = "http://127.0.0.1:" + port;
  await waitForWebView({
    owner,
    webview: env.WEBVIEW2_USER_DATA_FOLDER,
    port,
    pid: proc.pid,
    alive: () => proc.exitCode === null && proc.signalCode === null,
  });
  assert(!existsSync(join(dir, "owner")), "Test profile was honored");
  await delay(650);
  browser = await chromium.connectOverCDP(url, { timeout: 8000 });
  const page = browser
    .contexts()
    .flatMap((c) => c.pages())
    .find((p) => isCanopyPage(p.url()));
  assert(page);
  page.setDefaultTimeout(10000);
  await page.bringToFront();
  await page
    .getByRole("status")
    .filter({ hasText: /^Live$/ })
    .waitFor();
  const checks = await page.evaluate(async () => {
    if ("canopyFixture" in window) throw Error("Fixture entry reachable");
    const invoke = window.__TAURI_INTERNALS__.invoke.bind(
      window.__TAURI_INTERNALS__,
    );
    const response = await invoke("terminal", {
      request: { kind: "read", after: null },
    });
    if (response.kind !== "frame" || !response.reset)
      throw Error("Production bridge unavailable");
    const progress = await invoke("progress_action", {
      action: { kind: "list" },
    });
    if (progress.fixture !== false)
      throw Error("Managed provider fixture shipped");
    let denied = false;
    try {
      await invoke("progress_action", {
        action: { kind: "approve", attempt: 1 },
      });
    } catch {
      denied = true;
    }
    if (!denied) throw Error("Simulated approval reachable");
    const rejected = [];
    for (const [command, request] of [
      ["canopy_fixture", {}],
      ["terminal", { kind: "advance", ms: 25 }],
      ["terminal", { kind: "disconnect" }],
      ["terminal", { kind: "output", text: "INJECTED" }],
    ]) {
      try {
        await invoke(command, { request });
      } catch {
        rejected.push(request.kind ?? command);
      }
    }
    return rejected;
  });
  assert.deepEqual(checks, [
    "canopy_fixture",
    "advance",
    "disconnect",
    "output",
  ]);
  // A live bridge can respond before the terminal accepts keyboard input.
  await page.waitForFunction(() =>
    Boolean(document.querySelector(".xterm-helper-textarea:focus")),
  );
  await page.keyboard.type("echo DETACHED-1-3");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() =>
    [...document.querySelectorAll(".xterm-rows>div")].some(
      (row) => row.textContent.trim() === "DETACHED-1-3",
    ),
  );
  assert(!existsSync(join(dir, "DETACHED-1-3")));
  await verifyManagedDisabled(page);
  console.log("Unconfigured Codex rejected with queue intact and no attempts");
  await page.getByRole("button", { name: "Quit" }).click();
  assert.equal((await exited)[0], 0);
  console.log(
    "Production rejected fixture profile, global, debug signal and IPC",
    checks.join(", "),
  );
}
let timer;
try {
  await once(proc, "spawn");
  await Promise.race([
    verify(),
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(Error("Release scenario timeout")),
        45000,
      );
    }),
  ]);
} finally {
  clearTimeout(timer);
  if (proc.pid && proc.exitCode === null && proc.signalCode === null)
    proc.kill();
  if (proc.pid) await exited;
  await browser?.close().catch(() => {});
  await profile.dispose();
  rmSync(root, { recursive: true, force: true });
}
