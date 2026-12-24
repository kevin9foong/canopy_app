import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { createProfile } from "../tools/profile.mjs";

const exe = resolve(
  process.env.CARGO_TARGET_DIR || "target",
  "debug",
  "canopy.exe",
);
const evidence = process.env.CANOPY_EVIDENCE_DIR || resolve("evidence");
const nonce = () => randomBytes(5).toString("hex");

function alive(pid) {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
    return false;
  }
}

async function until(label, check) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await delay(100);
  }
  throw Error("Timeout waiting for " + label);
}

async function exercise(root) {
  const profile = await createProfile(root, "restart");
  let app, browser, page;

  async function connect() {
    const url = "http://127.0.0.1:" + profile.port;
    await until("WebView2", async () => {
      assert(alive(app.pid), "runtime exited before connection");
      return fetch(url + "/json/list", { signal: AbortSignal.timeout(1500) })
        .then((response) => response.json())
        .then((targets) =>
          targets.some((t) => t.url.includes("tauri.localhost")),
        )
        .catch(() => false);
    });
    await delay(650);
    browser = await chromium.connectOverCDP(url, { timeout: 8000 });
    page = await until("page", () =>
      browser
        .contexts()
        .flatMap((context) => context.pages())
        .find((p) => p.url().includes("tauri.localhost")),
    );
    page.setDefaultTimeout(10000);
    await page.bringToFront();
  }

  const pane = (id) => page.locator(`[data-pane="${id}"]`);

  const workspace = join(profile.dir, "workspace.json");
  const button = (name) => page.getByRole("button", { name, exact: true });
  const state = () =>
    page.evaluate(() => window.__TAURI_INTERNALS__.invoke("window_state"));
  const runtimes = [],
    tokens = [];
  let pids;
  async function launch() {
    app = spawn(exe, ["--shell", "cmd.exe", "--cwd", profile.cwd], {
      cwd: dirname(exe),
      env: profile.env,
      windowsHide: true,
      stdio: "ignore",
    });
    await once(app, "spawn");
    runtimes.push(app.pid);
    pids = [];
    await connect();
  }
  async function quit() {
    await button("Quit").click();
    await until(
      "Quit cleanup",
      () => app.exitCode !== null && pids.every((pid) => !alive(pid)),
    );
    assert.equal(app.exitCode, 0);
    await browser.close();
    await until("WebView2 shutdown", () =>
      fetch("http://127.0.0.1:" + profile.port + "/json/list", {
        signal: AbortSignal.timeout(1500),
      }).then(
        () => false,
        () => true,
      ),
    );
  }
  function readWorkspace() {
    const data = fs.readFileSync(workspace, "utf8");
    for (const token of tokens)
      assert(!data.includes(token), "persisted terminal token");
    assert(
      !/CNP_TOKEN|node p\.cjs|CNP>/.test(data),
      "persisted terminal content",
    );
    const saved = JSON.parse(data);
    assert.equal(saved.version, 1);
    assert.equal(saved.windows.length, 1);
    return saved;
  }
  async function capture(name) {
    const text = (await page.locator("body").innerText())
      .replace(/\s/g, "")
      .toLowerCase();
    for (const secret of [...tokens, tmpdir(), process.env.USERPROFILE])
      assert(
        !text.includes(secret.replace(/\s/g, "").toLowerCase()),
        "private fixture data visible",
      );
    await page.screenshot({ path: join(evidence, "restart-" + name + ".png") });
  }
  async function probe(id) {
    await page.waitForFunction((id) => {
      const node = document.querySelector(
        `[data-pane="${id}"][data-focused=true]`,
      );
      return (
        node?.querySelector(".xterm-helper-textarea:focus") &&
        node
          .querySelector(".xterm-cursor")
          ?.parentElement?.textContent.trimEnd() === "CNP>"
      );
    }, id);
    const token = nonce();
    tokens.push(token);
    await page.keyboard.type("set CNP_TOKEN=" + token);
    await page.keyboard.press("Enter");
    await page.keyboard.type("node p.cjs");
    await page.keyboard.press("Enter");
    const pid = await until("probe " + id, async () => {
      const grid = (
        await pane(id).locator(".xterm-rows").textContent()
      ).replace(/\s/g, "");
      const match = new RegExp(
        "PID=(\\d+)TOKEN=" + token + "SIZE=\\d+x\\d+CNP>",
      ).exec(grid);
      return match && Number(match[1]);
    });
    assert(alive(pid) && !pids.includes(pid));
    pids.push(pid);
    return pid;
  }

  // Match Tauri's outer position and client size independently of app state.
  function native() {
    const script = `
      $ErrorActionPreference = "Stop"
      Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class CheckWindow {
 [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left,Top,Right,Bottom; }
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out Rect rect);
 [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out Rect rect);
 [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
 [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
}
"@
      $handle = (Get-Process -Id ${app.pid}).MainWindowHandle
      [void][CheckWindow]::SetThreadDpiAwarenessContext([IntPtr](-4))
      $rect = [CheckWindow+Rect]::new()
      if (![CheckWindow]::GetWindowRect($handle,[ref]$rect)) { throw "Window not found" }
      $client = [CheckWindow+Rect]::new()
      if (![CheckWindow]::GetClientRect($handle,[ref]$client)) { throw "Client area not found" }
      if ([CheckWindow]::MonitorFromWindow($handle,0) -eq [IntPtr]::Zero) { throw "Offscreen window" }
      $children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=${app.pid} AND Name='cmd.exe'" | ForEach-Object { $_.ProcessId })
      @{x=$rect.Left;y=$rect.Top;width=$client.Right;height=$client.Bottom;children=$children} | ConvertTo-Json
    `;
    const { children, ...bounds } = JSON.parse(
      execFileSync("pwsh.exe", ["-NoProfile", "-Command", script], {
        windowsHide: true,
        timeout: 15000,
        encoding: "utf8",
      }),
    );
    assert.deepEqual(
      children.sort(),
      [...pids].sort(),
      "unexpected runtime shell processes",
    );
    return bounds;
  }

  async function sidebar(order) {
    if (
      (await button("Toggle sidebar").getAttribute("aria-expanded")) === "false"
    )
      await button("Toggle sidebar").click();
    await until("sidebar order " + order, async () => {
      const labels = await page
        .getByRole("button", { name: /^Terminal \d+$/ })
        .evaluateAll((items) =>
          items.map((el) => el.getAttribute("aria-label")),
        );
      return labels.join() === order.map((id) => "Terminal " + id).join();
    });
  }
  async function split() {
    await page.locator('[data-pane="3"][data-focused=true]').waitFor();
    await page.getByRole("separator").waitFor();
    assert.equal(
      await button("Terminal 2").getAttribute("aria-current"),
      "true",
    );
    const left = await pane(2).boundingBox(),
      right = await pane(3).boundingBox();
    assert(left.x + left.width <= right.x && left.y === right.y);
    return [left, right];
  }
  // A relaunch starts a fresh shell in each saved pane. A pane whose project
  // folder is missing stays ended.
  async function restored(active, ids, missing = []) {
    const live = ids.filter((id) => !missing.includes(id));
    await page.waitForFunction(
      ([id, ended]) => {
        const node = document.querySelector(
          `[data-pane="${id}"][data-focused=true]`,
        );
        if (!node?.querySelector(".xterm-helper-textarea:focus")) return false;
        return ended
          ? !!document.querySelector('[data-state="Session ended"]')
          : node
              .querySelector(".xterm-cursor")
              ?.parentElement?.textContent.trimEnd() === "CNP>";
      },
      [active, missing.includes(active)],
    );
    const snapshot = await state();
    assert.equal(snapshot.active, active);
    assert.deepEqual(snapshot.sessions.map((s) => s.id).sort(), ids);
    assert.deepEqual(
      snapshot.sessions
        .filter((s) => s.ended)
        .map((s) => s.id)
        .sort(),
      missing,
    );
    for (const id of ids) {
      const reply = await page.evaluate(
        (id) =>
          window.__TAURI_INTERNALS__.invoke("session_terminal", {
            id,
            request: { kind: "read", after: null },
          }),
        id,
      );
      assert.equal(reply.kind, missing.includes(id) ? "ended" : "frame");
    }
    // Track the fresh shells, so native() and quit() account for each one.
    pids = await until("restored shells", () => {
      const found = execFileSync(
        "pwsh.exe",
        [
          "-NoProfile",
          "-Command",
          `$ErrorActionPreference='Stop'; Get-CimInstance Win32_Process -Filter "ParentProcessId=${app.pid} AND Name='cmd.exe'" | ForEach-Object { $_.ProcessId }`,
        ],
        { windowsHide: true, timeout: 15000, encoding: "utf8" },
      )
        .split(/\s+/)
        .filter(Boolean)
        .map(Number);
      return found.length === live.length && found;
    });
    // These are fresh shells: quit() waited for every earlier shell to exit,
    // and each of these is a child of the new runtime. Their process IDs
    // prove nothing, because Windows gives the ID of an ended process to a
    // new one.
    return snapshot;
  }

  try {
    await launch();
    await probe(1);
    await page.keyboard.press("Control+Shift+t");
    await probe(2);
    await page.keyboard.press("Control+Shift+d");
    await probe(3);
    await sidebar([1, 2]);
    await page.keyboard.press("Control+Shift+PageUp");
    await sidebar([2, 1]);
    execFileSync(
      "pwsh.exe",
      ["-NoProfile", "-File", "tests/window.ps1", app.pid, "restart"],
      {
        windowsHide: true,
        timeout: 12000,
      },
    );
    const bounds = native();
    const shells = [...pids];
    const boxes = await split();
    const { groups } = await state();
    assert.equal(groups.length, 2);
    assert.deepEqual(groups, [
      { axis: "x", ratio: groups[0].ratio, first: 2, second: 3 },
      1,
    ]);
    await quit();
    const saved = readWorkspace();
    assert.equal(saved.focused, saved.windows[0].id);
    assert.equal(saved.windows[0].active, 3);
    assert.deepEqual(saved.windows[0].groups, groups);
    assert.deepEqual(saved.windows[0].bounds, bounds);

    await launch();
    const relaunched = await restored(3, [1, 2, 3]);
    assert.deepEqual(relaunched.groups, groups);
    assert.deepEqual(native(), bounds);
    await sidebar([2, 1]);
    assert.deepEqual(await split(), boxes);
    await capture("restored");
    await button("Terminal 1").click();
    await pane(1).waitFor();
    await restored(1, [1, 2, 3]);
    await button("New terminal").click();
    const fresh = await probe(4);
    native();
    await quit();

    const offline = readWorkspace();
    offline.projects = [
      {
        id: 1,
        name: "Missing example",
        folders: [join(profile.cwd, "missing-repository")],
      },
    ];
    offline.bindings = [{ id: 4, project: 1, folder: 0 }];
    offline.windows[0].bounds = {
      x: 999999,
      y: 999999,
      width: 780,
      height: 740,
    };
    fs.writeFileSync(workspace, JSON.stringify(offline));
    await launch();
    const moved = await restored(4, [1, 2, 3, 4], [4]);
    await page
      .getByRole("alert")
      .filter({ hasText: "folder is missing" })
      .waitFor();
    await button("Open missing-repository").click();
    await page
      .getByRole("alert")
      .filter({ hasText: "missing-repository" })
      .waitFor();
    // Reading a pane clears its unread mark, so compare what a failed
    // folder launch could change.
    const lifecycle = (sessions) =>
      sessions.map(({ id, ended }) => [id, ended]);
    assert.deepEqual(
      lifecycle((await state()).sessions),
      lifecycle(moved.sessions),
    );
    await button("Terminal 4").click();
    assert.deepEqual(moved.groups, offline.windows[0].groups);
    const relocated = native();
    // Do not capture the path-specific error in the screenshot.
    await button("Terminal 1").click();
    await restored(1, [1, 2, 3, 4], [4]);
    await capture("relocated");
    await quit();
    assert.deepEqual(readWorkspace().windows[0].bounds, relocated);
    assert.deepEqual(readWorkspace().bindings, offline.bindings);

    const malformed = '{"version":1,"windows":[';
    fs.writeFileSync(workspace, malformed);
    await launch();
    await page
      .getByRole("alert")
      .filter({ hasText: /invalid/i })
      .waitFor();
    await pane(1).waitFor();
    const recovered = await state();
    assert.deepEqual(recovered.groups, [1]);
    assert.equal(recovered.active, 1);
    assert.deepEqual(recovered.sessions, [{ id: 1, ended: false }]);
    const invalid = fs
      .readdirSync(profile.dir)
      .filter((name) => name.startsWith("workspace.invalid-"));
    assert.equal(invalid.length, 1);
    assert.equal(
      fs.readFileSync(join(profile.dir, invalid[0]), "utf8"),
      malformed,
    );
    await capture("malformed");
    const scratch = await probe(1);
    native();
    // A failed final replacement must leave both the previous file and
    // the live shell intact until the user can retry.
    const prior = fs.readFileSync(workspace);
    fs.chmodSync(workspace, 0o444);
    try {
      await button("Quit").click();
      await button("Quit without saving").waitFor();
      assert(alive(app.pid) && alive(scratch));
      assert.deepEqual(fs.readFileSync(workspace), prior);
    } finally {
      fs.chmodSync(workspace, 0o600);
    }
    await quit();
    assert.deepEqual(readWorkspace().windows[0].groups, [1]);
    return {
      runtimes,
      shells,
      bounds,
      groups,
      active: relaunched.active,
      restored: relaunched.sessions,
      freshShells: true,
      fresh,
      relocated,
      quarantined: true,
      failedQuitRetried: true,
      missingFolder: true,
      scratch,
      shutdown: true,
    };
  } finally {
    if (app?.pid && app.exitCode === null && app.signalCode === null)
      app.kill();
    try {
      await browser?.close();
    } finally {
      await profile.dispose();
    }
  }
}

if (process.platform !== "win32") throw Error("Requires Windows WebView2");
fs.mkdirSync(evidence, { recursive: true });
const root = fs.mkdtempSync(join(tmpdir(), "canopy-restart-"));
try {
  const result = await exercise(root);
  fs.writeFileSync(
    join(evidence, "restart.json"),
    JSON.stringify(result, null, 2) + "\n",
  );
  console.log("Workspace restart passed", result);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
