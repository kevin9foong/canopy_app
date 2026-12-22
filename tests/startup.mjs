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

export async function waitForRelease({
  owner,
  webview,
  url,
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
  while (true) {
    assert(alive(), "Release app exited during startup");
    if (now() >= deadline) {
      const stages = {
        owner: exists(owner),
        webview: exists(webview),
        workspace: exists(join(dirname(owner), "workspace.json")),
        cdp,
        httpSeen,
        window: inspect(pid),
      };
      assert.fail("Release WebView2 unavailable " + JSON.stringify(stages));
    }
    if (exists(owner)) {
      const signal = AbortSignal.timeout(
        Math.max(0, Math.min(1200, deadline - now())),
      );
      try {
        const response = await request(url + "/json/list", { signal });
        httpSeen = true;
        if (!response.ok) {
          cdp = "http-error";
          await response.body?.cancel();
        } else {
          const list = await response.json();
          if (
            !Array.isArray(list) ||
            !list.every((target) => typeof target?.url === "string")
          )
            cdp = "invalid-list";
          else if (
            now() < deadline &&
            list.some((target) => target.url.includes("tauri.localhost"))
          )
            return;
          else cdp = now() >= deadline ? "timeout" : "no-app";
        }
      } catch (error) {
        const code = error?.cause?.code ?? error?.code;
        if (
          signal.aborted ||
          error?.name === "TimeoutError" ||
          code === "ETIMEDOUT" ||
          code === "UND_ERR_CONNECT_TIMEOUT"
        )
          cdp = "timeout";
        else if (code === "ECONNREFUSED") cdp = "refused";
        else if (error instanceof SyntaxError) cdp = "invalid-json";
        else cdp = "unreachable";
      }
    }
    const remaining = deadline - now();
    if (remaining > 0) await pause(Math.min(100, remaining));
  }
}
