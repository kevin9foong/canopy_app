import { probeWebView } from "./webview-probe.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// Never log window titles, profile paths, target URLs or exception text.
function inspectWindow(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return "unknown";
  const { status } = spawnSync(
    join(
      process.env.SystemRoot,
      "System32/WindowsPowerShell/v1.0/powershell.exe",
    ),
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `$p = Get-Process -Id ${pid} -ErrorAction Stop
       if ($p.MainWindowTitle -eq 'Canopy could not start') {exit 10}
       if ($p.MainWindowHandle -eq 0) {exit 11}
       exit 12`,
    ],
    { windowsHide: true, timeout: 3000, stdio: "ignore" },
  );
  return (
    { 10: "startup-error", 11: "none", 12: "present" }[status] ?? "unknown"
  );
}

export async function waitForWebView({
  owner,
  webview,
  port,
  profile,
  reopen = false,
  pid,
  alive,
  exists = existsSync,
  now = Date.now,
  pause = delay,
  request = fetch,
  inspect = inspectWindow,
}) {
  const deadline = now() + 20000;
  let cdp = "untried";
  let httpSeen = false;
  const counts = {};
  function fail(reason) {
    const dir = dirname(owner);
    const stages = {
      owner: exists(owner),
      webview: exists(webview),
      workspace: exists(join(dir, "workspace.json")),
      cdp,
      httpSeen,
      window: inspect(pid),
      ...(profile && {
        profile: profile === "left" ? "left" : "right",
        reopen,
        counts,
        startupError: exists(join(dir, "startup-error.txt")),
        open: exists(join(dir, "open")),
        destroyed: exists(join(dir, "destroyed")),
      }),
    };
    assert.fail(
      (profile ? "Concurrent" : "Release") +
        " WebView2 " +
        reason +
        " " +
        JSON.stringify(stages),
    );
  }
  while (true) {
    if (!alive()) fail("exited during startup");
    if (now() >= deadline) fail("unavailable");
    if (exists(owner)) {
      const budget = Math.max(
        0,
        Math.min(profile ? 1500 : 1200, deadline - now()),
      );
      const state = await probeWebView(
        port,
        async (...args) => {
          const response = await request(...args);
          httpSeen = true;
          return response;
        },
        budget,
      );
      counts[state] = (counts[state] ?? 0) + 1;
      if (state === "ready" && now() < deadline) return;
      cdp = state === "ready" ? "timeout" : state;
    }
    const remaining = deadline - now();
    if (remaining > 0) await pause(Math.min(100, remaining));
  }
}
