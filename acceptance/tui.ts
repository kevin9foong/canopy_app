import type { Installed } from "../tests/harness.ts";
import type { ChildProcess } from "node:child_process";
import type { Browser, Page } from "playwright-core";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { fixture } from "./loopback.ts";
import { candidate } from "../tests/candidate.ts";

async function until<T>(label: string, fn: () => T | Promise<T>) {
  const end = Date.now() + 18000;
  while (Date.now() < end) {
    const result = await fn();
    if (result) return result as Exclude<typeof result, false | "">;
    await delay(100);
  }
  throw Error("Timeout " + label);
}
export async function terminal({ exe, cwd, env, port, output }: Installed) {
  const args = ["--shell", "cmd.exe", "--cwd", cwd];
  const options = { cwd, env, windowsHide: true, stdio: "ignore" } as const;
  const url = "http://127.0.0.1:" + port;
  const local = await fixture(cwd, process.env.CANOPY_CODEX_EXE!);
  let browser!: Browser, page!: Page, app!: ChildProcess;
  const grid = () =>
    page.locator(".xterm-rows>div").evaluateAll((rows) =>
      rows
        .map((r) => r.textContent.replaceAll("\u00a0", " ").trimEnd())
        .filter(Boolean)
        .join("\n"),
    );
  const see = (pattern: RegExp) =>
    until(String(pattern), async () => pattern.exec(await grid()));
  const capture = (name: string) =>
    page.screenshot({
      mask: [
        page
          .locator(".xterm-rows>div")
          .filter({ hasText: /AppData|canopy.isolated|Users\\/i }),
      ],
      maskColor: "#32363d",
      path: join(output, name + ".png"),
    });
  async function connect() {
    const isApp = (url: string) => /^https?:\/\/tauri\.localhost\//.test(url);
    await until("window", () =>
      fetch(url + "/json/list", { signal: AbortSignal.timeout(1200) })
        .then((r) => r.json())
        .then((t) => t.some((p: { url: string }) => isApp(p.url)))
        .catch(() => false),
    );
    await delay(650);
    browser = await chromium.connectOverCDP(url, { timeout: 10000 });
    page = browser
      .contexts()
      .flatMap((c) => c.pages())
      .find((p) => isApp(p.url()))!;
    assert(page);
    page.setDefaultTimeout(12000);
    await page.bringToFront();
  }
  const key = (k: string) => page.keyboard.press(k);
  async function submit(text: string) {
    await page
      .locator(".xterm-helper-textarea:focus")
      .waitFor({ state: "attached" });
    await page.keyboard.type(text, { delay: 45 });
    await key("Enter");
  }
  async function launch() {
    await see(/CNP>$/);
    await submit(".\\node.exe launch.cjs");
    await see(/OpenAI Codex/);
    await see(/^\s*›/m);
    await delay(450);
  }
  async function leave() {
    await delay(500);
    await key("Control+d");
    const [exit] = await see(/CNP>$|ctrl\s*\+\s*d.*(?:again|exit)/i);
    if (exit !== "CNP>") await key("Control+d");
    await see(/CNP>$/);
  }
  try {
    app = spawn(exe, args, options);
    await once(app, "spawn");
    await connect();
    const run = await candidate({
      app,
      page,
      browser,
      exe,
      cwd,
      env,
      port,
      output,
    });
    ({ page, browser } = run);
    await launch();
    const version = (await see(/OpenAI Codex \(v([\d.]+)\)/))[1];
    await submit("CANOPY_FIRST");
    await see(/Write-Output CANOPY_APPROVAL/);
    await see(/No, and tell Codex/i);
    await delay(300);
    await capture("parked");
    assert.deepEqual(local.requests, ["approval"]);
    execFileSync(
      "pwsh.exe",
      ["-NoProfile", "-File", "tests/window.ps1", String(app.pid), "close"],
      { windowsHide: true, timeout: 12000 },
    );
    await until("window detached", () => page.isClosed());
    await browser.close();
    await delay(1250);
    assert(process.kill(run.proof.shellPid, 0) && process.kill(app.pid!, 0));
    assert.deepEqual(local.requests, ["approval"]);
    execFileSync(exe, args, { ...options, timeout: 15000 });
    await connect();
    await see(/Write-Output CANOPY_APPROVAL/);
    await see(/No, and tell Codex/i);
    await capture("reopened");
    assert.deepEqual(local.requests, ["approval"]);
    await key("Escape");
    await delay(1800);
    if (local.requests.length === 1) {
      await see(
        /You canceled the request to run Write-Output CANOPY_APPROVAL/i,
      );
      await see(/Conversation interrupted/i);
      await submit("CANOPY_CONTINUE");
    }
    const token = (await see(/CANOPY_[A-F0-9]{8}\b/))[0];
    assert.equal(token, local.nonce);
    const explicit = process.env.CANOPY_EXPECT_DECLINE === "1";
    if (explicit) assert.deepEqual(local.requests, ["approval", "declined"]);
    else {
      assert.deepEqual(local.requests, ["approval", "interrupted"]);
      await see(
        /You canceled the request to run Write-Output CANOPY_APPROVAL/i,
      );
    }
    await capture(explicit ? "declined" : "cancelled");
    await leave();
    await launch();
    await submit(token);
    await see(/CANOPY_RECEIVED/);
    await capture("received");
    await leave();
    assert.deepEqual(local.requests, [
      "approval",
      explicit ? "declined" : "interrupted",
      "received",
    ]);
    await page.getByRole("button", { name: "Quit", exact: true }).click();
    await until("quit", () => app.exitCode !== null);
    assert.equal(app.exitCode, 0);
    return {
      ...run.proof,
      version,
      requests: local.requests,
      auxiliary: local.auxiliary,
      transfer: "operator keyboard",
      loopbackSha256: createHash("sha256")
        .update(readFileSync("acceptance/loopback.ts"))
        .digest("hex"),
    };
  } catch (e) {
    console.error(local.requests);
    if (page && !page.isClosed()) await capture("diagnostic").catch(() => {});
    throw e;
  } finally {
    if (app?.pid && app.exitCode === null && app.signalCode === null) {
      const exited = once(app, "exit");
      app.kill();
      await exited;
    }
    await browser?.close().catch(() => {});
    await local.close();
  }
}
