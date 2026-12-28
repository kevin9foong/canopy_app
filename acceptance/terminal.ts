import type { Installed } from "../tests/harness.ts";
import type { Browser, Page } from "playwright-core";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";

function alive(pid: number | undefined) {
  try {
    return process.kill(pid!, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    return false;
  }
}

async function until<T>(label: string, check: () => T | Promise<T>) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result as Exclude<typeof result, false | "">;
    await delay(100);
  }
  throw Error(label + " timed out");
}

// The installer harness supplies a fresh profile with node.exe and p.cjs.
export async function terminal({
  exe,
  cwd,
  env,
  port,
  output,
  input = false,
}: Installed) {
  assert.equal(process.platform, "win32");
  assert.equal(env.PROMPT, "CNP$G");
  const args = ["--shell", "cmd.exe", "--cwd", cwd];
  const options = { cwd, env, windowsHide: true, stdio: "ignore" } as const;
  const url = "http://127.0.0.1:" + port;
  const isApp = (location: string) =>
    /^https?:\/\/tauri\.localhost\//.test(location);
  const app = spawn(exe, args, options);
  await once(app, "spawn");
  let browser!: Browser, page!: Page;
  const pane = (id: number) => page.locator(`[data-pane="${id}"]`);
  const grid = async (id: number) =>
    (await pane(id).locator(".xterm-rows").textContent())!.replace(/\s/g, "");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const screenshots: string[] = [];
  async function capture(name: string) {
    const file = "terminal-" + name + ".png";
    await page.screenshot({ path: join(output, file) });
    screenshots.push(file);
  }

  async function connect() {
    await until("Installed terminal WebView", () => {
      assert.equal(app.exitCode, null);
      return fetch(url + "/json/list", { signal: AbortSignal.timeout(1200) })
        .then((response) => response.json())
        .then((targets) => targets.some((t: { url: string }) => isApp(t.url)))
        .catch(() => false);
    });
    await delay(650);
    browser = await chromium.connectOverCDP(url, { timeout: 10000 });
    page = await until("Terminal page", () =>
      browser
        .contexts()
        .flatMap((c) => c.pages())
        .find((p) => isApp(p.url())),
    );
    page.setDefaultTimeout(12000);
    await page.bringToFront();
  }

  async function detach() {
    execFileSync(
      "pwsh.exe",
      ["-NoProfile", "-File", "tests/window.ps1", String(app.pid), "close"],
      { windowsHide: true, timeout: 12000 },
    );
    await until("WebView destruction", () => page.isClosed());
    await browser.close();
    assert([app.pid, shells[1]!.pid, shells[2]!.pid].every(alive));
  }

  async function reopen() {
    execFileSync(exe, args, { ...options, timeout: 15000 });
    await connect();
    await pane(2).waitFor();
    assert.equal(await page.locator("[data-pane]").count(), 2);
  }

  const nonce = () => randomBytes(5).toString("hex");
  const shells: ({ token: string; pid?: number } | null)[] = [
    null,
    { token: nonce() },
    { token: nonce() },
    { token: nonce() },
  ];
  async function send(text: string) {
    await page.keyboard.type(text);
    await page.keyboard.press("Enter");
  }
  async function probe(id: number) {
    const shell = shells[id];
    await page.waitForFunction((id: number) => {
      const pane = document.querySelector(
        `[data-pane="${id}"][data-focused=true]`,
      );
      return (
        pane?.querySelector(".xterm-helper-textarea:focus") &&
        pane
          .querySelector(".xterm-cursor")
          ?.parentElement?.textContent.trimEnd() === "CNP>"
      );
    }, id);
    if (!shell!.pid) await send("set CNP_TOKEN=" + shell!.token);
    const marker = nonce();
    await send("echo " + marker + "& .\\node.exe p.cjs");
    const response = new RegExp(
      marker + "PID=(\\d+)TOKEN=" + shell!.token + "SIZE=\\d+x\\d+CNP>",
    );
    const pid = await until("Fresh shell output in pane " + id, async () => {
      const text = await grid(id);
      for (const other of shells.slice(1))
        if (other !== shell) assert(!text.includes(other!.token));
      return Number(response.exec(text)?.[1]);
    });
    assert(Number.isSafeInteger(pid) && pid > 0 && alive(pid));
    assert.notEqual(pid, app.pid);
    if (shell!.pid) assert.equal(pid, shell!.pid);
    shell!.pid = pid;
    return pid;
  }

  try {
    await connect();
    const shellPid = await probe(1);
    let checks;
    if (input) {
      const { verifyFind } = await import("./find.ts");
      const { verifyPaste } = await import("./paste.ts");
      const context = { page, send, capture };
      checks = {
        find: await verifyFind(context),
        paste: await verifyPaste(context),
      };
      await probe(1);
    }
    await page.keyboard.press("Control+Shift+d");
    const killedPid = await probe(2);
    assert.notEqual(shellPid, killedPid);
    const left = await pane(1).boundingBox();
    const right = await pane(2).boundingBox();
    assert(
      left!.width > 0 && right!.width > 0 && left!.x + left!.width <= right!.x,
    );
    await detach();
    await reopen();
    for (const id of [1, 2]) {
      await until("Restored output in pane " + id, async () =>
        (await grid(id)).includes(
          "PID=" + shells[id]!.pid + "TOKEN=" + shells[id]!.token,
        ),
      );
    }
    await probe(2);
    await page.keyboard.press("Alt+ArrowLeft");
    await probe(1);
    await page.keyboard.press("Alt+ArrowRight");
    await probe(2);
    await capture("reattached");

    await detach();
    process.kill(killedPid);
    await until("External shell termination", () => !alive(killedPid));
    assert(alive(shellPid));
    await reopen();
    await pane(2).locator("main.ended").waitFor();
    await page.locator('[role="status"][data-state="Session ended"]').waitFor();
    await until("Cleared ended pane", async () => (await grid(2)) === "");
    await capture("ended");
    await pane(1).locator(".xterm-screen").click();
    await probe(1);
    await button("New terminal").click();
    const replacementPid = await probe(3);
    assert.equal(new Set([shellPid, killedPid, replacementPid]).size, 3);
    assert(alive(shellPid));
    await button("Quit").click();
    await until(
      "Quit and shell cleanup",
      () => app.exitCode !== null && !alive(shellPid) && !alive(replacementPid),
    );
    assert.equal(app.exitCode, 0);
    return {
      ...(checks && { checks }),
      runtimePid: app.pid,
      shellPid,
      killedPid,
      replacementPid,
      keyboardSplit: true,
      reattached: [shellPid, killedPid],
      endedGridEmpty: true,
      survivorResponsive: true,
      orderlyQuit: true,
      screenshots,
    };
  } finally {
    if (app.exitCode === null && app.signalCode === null) {
      const exited = once(app, "exit");
      app.kill();
      await exited;
    }
    await browser?.close().catch(() => {});
  }
}
