import type { ChildProcess } from "node:child_process";
import type { Browser, Page } from "playwright-core";
type Shell = { cwd: string; token: string; probes: number; pid?: number };
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { createProfile } from "../tools/profile.ts";
import { quitCanopy } from "./quit.ts";

const exe = resolve(
  process.env.CARGO_TARGET_DIR || "target",
  "debug",
  "canopy.exe",
);
const evidence = process.env.CANOPY_EVIDENCE_DIR || resolve("evidence");
const nonce = () => randomBytes(5).toString("hex");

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
  throw Error("Timeout waiting for " + label);
}

async function exercise(root: string) {
  const profile = await createProfile(root, "multiplex");
  const children: ChildProcess[] = [],
    browsers: Browser[] = [];
  let page!: Page;
  async function launch() {
    const child = spawn(exe, ["--shell", "cmd.exe", "--cwd", profile.cwd], {
      cwd: dirname(exe),
      env: profile.env,
      windowsHide: true,
      stdio: "ignore",
    });
    children.push(child);
    await once(child, "spawn");
    return child;
  }

  async function connect(app: ChildProcess) {
    const url = "http://127.0.0.1:" + profile.port;
    await until("WebView2", async () => {
      assert(alive(app.pid), "runtime exited before connection");
      return fetch(url + "/json/list", { signal: AbortSignal.timeout(1500) })
        .then((response) => response.json())
        .then((targets) =>
          targets.some((t: { url: string }) =>
            t.url.includes("tauri.localhost"),
          ),
        )
        .catch(() => false);
    });
    await delay(650);
    const browser = await chromium.connectOverCDP(url, { timeout: 8000 });
    browsers.push(browser);
    page = await until("page", () =>
      browser
        .contexts()
        .flatMap((context) => context.pages())
        .find((p) => p.url().includes("tauri.localhost")),
    );
    page.setDefaultTimeout(10000);
    await page.bringToFront();
  }

  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const terminal = (id: number) => page.locator(`nav [data-tab="${id}"]`);
  const capture = (name: string) =>
    page.screenshot({ path: join(evidence, "multiplex-" + name + ".png") });
  const send = async (command: string) => {
    await page.keyboard.type(command);
    await page.keyboard.press("Enter");
  };
  const first: Shell = { cwd: "fixture", token: nonce(), probes: 0 };
  const second: Shell = { cwd: "second", token: nonce(), probes: 0 };
  const third: Shell = { cwd: "third", token: nonce(), probes: 0 };
  const shells = [first, second, third];

  async function prompt(session: Shell) {
    // Require the restored token before typing, with no click to repair focus.
    await page.waitForFunction(
      (token) =>
        document.querySelectorAll(".xterm").length === 1 &&
        document.activeElement?.classList.contains("xterm-helper-textarea") &&
        document
          .querySelector(".xterm-cursor")
          ?.parentElement?.textContent.trimEnd() === "CNP>" &&
        document.querySelector(".xterm-rows")?.textContent.includes(token),
      session.probes ? session.token : "",
    );
    const grid = await page.locator(".xterm-rows").textContent();
    for (const other of shells) {
      if (other === session) continue;
      assert(!grid!.includes(other.token), "foreign token in " + session.cwd);
      assert(!grid!.includes("DIR-" + other.cwd), "foreign directory output");
    }
    if (session !== first) assert(!grid!.includes("DETACHED-"));
  }

  async function probe(session: Shell) {
    await prompt(session);
    if (!session.probes) {
      if (session !== first) await send("cd " + session.cwd);
      await send("set CNP_TOKEN=" + session.token);
    }
    const marker = "CHECK-" + nonce();
    const command = session === first ? "node p.cjs" : "..\\node ..\\p.cjs";
    await send("echo " + marker + "& type room.txt& " + command);
    const pid = await until(session.cwd + " shell response", () =>
      page.evaluate(
        ({ marker, cwd, token }) => {
          const lines = [...document.querySelectorAll(".xterm-rows>div")].map(
            (row) => row.textContent.replaceAll("\u00a0", " ").trimEnd(),
          );
          const index = lines.indexOf(marker);
          if (index < 0 || lines[index + 1] !== "DIR-" + cwd) return;
          const match = lines[index + 2]?.match(/^PID=(\d+) TOKEN=(\w+) SIZE=/);
          if (match?.[2] === token) return Number(match![1]);
        },
        { marker, cwd: session.cwd, token: session.token },
      ),
    );
    assert(alive(pid));
    if (session.probes) assert.equal(pid, session.pid);
    session.pid = pid;
    session.probes++;
    await prompt(session);
  }

  try {
    for (const session of shells) {
      const dir =
        session === first ? profile.cwd : join(profile.cwd, session.cwd);
      if (session !== first) fs.mkdirSync(dir);
      fs.writeFileSync(join(dir, "room.txt"), "DIR-" + session.cwd + "\r\n");
    }
    const app = await launch();
    await connect(app);
    await probe(first);
    const rejection = await page.evaluate(() =>
      window.__TAURI_INTERNALS__
        .invoke("session_terminal", {
          id: 9999,
          request: { kind: "read", after: null },
        })
        .then(() => null, String),
    );
    assert.match(rejection!, /unknown session 9999/i);

    // Release a real child only while its terminal is hidden.
    await send("node p.cjs hidden");
    const ready = join(profile.cwd, "readyhidden");
    const helper = await until(
      "hidden probe",
      () => fs.existsSync(ready) && Number(fs.readFileSync(ready, "utf8")),
    );
    await button("New tab").click();
    await terminal(1).waitFor();
    await terminal(2).waitFor();
    await probe(second);
    assert.equal(new Set([app.pid, first.pid, second.pid]).size, 3);
    fs.writeFileSync(join(profile.cwd, "gohidden"), "");
    await until("hidden output", () => !alive(helper));
    await prompt(second);
    await capture("sidebar");

    await terminal(1).click();
    await prompt(first);
    const grid = await page.locator(".xterm-rows").textContent();
    assert.match(
      grid!,
      /DETACHED-hidden-1.*DETACHED-hidden-2.*DETACHED-hidden-3/s,
    );
    await probe(first);
    await button("Projects").click();
    await terminal(1).waitFor({ state: "hidden" });
    await prompt(first);
    await capture("collapsed");
    await page.keyboard.press("Control+PageDown");
    await probe(second);
    await page.keyboard.press("Control+PageUp");
    await probe(first);
    await button("Projects").click();
    await terminal(2).click();
    await probe(second);

    execFileSync(
      "pwsh.exe",
      ["-NoProfile", "-File", "tests/window.ps1", String(app.pid), "close"],
      { windowsHide: true, timeout: 12000 },
    );
    await until(
      "view destruction",
      () => page.isClosed() && fs.existsSync(join(profile.dir, "destroyed")),
    );
    assert([app.pid, first.pid, second.pid].every(alive));
    const reopen = await launch();
    await until("reopen signal", () => reopen.exitCode !== null);
    assert.equal(reopen.exitCode, 0);
    await connect(app);
    await probe(second);
    assert.equal(await terminal(2).getAttribute("aria-current"), "true");
    await capture("reopened");
    await terminal(1).click();
    await probe(first);
    await send("exit");
    await until("first shell exit", () => !alive(first.pid));
    await page.locator('[role="status"][data-state="Session ended"]').waitFor();
    await terminal(2).click();
    await probe(second);
    const original = await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke("terminal", {
        request: { kind: "read", after: null },
      }),
    );
    assert.deepEqual(original, { kind: "ended" });
    await page.keyboard.press("Control+Shift+t");
    await terminal(3).waitFor();
    await probe(third);
    assert.notEqual(third.pid, second.pid);
    assert(alive(second.pid));
    await capture("ended");
    await quitCanopy(page);
    await until(
      "Quit cleanup",
      () => app.exitCode !== null && !alive(second.pid) && !alive(third.pid),
    );
    assert.equal(app.exitCode, 0);
    return {
      runtime: app.pid,
      first,
      second,
      third,
      activeOnReopen: 2,
      shutdown: true,
    };
  } finally {
    for (const child of children)
      if (child.pid && child.exitCode === null && child.signalCode === null)
        child.kill();
    try {
      await Promise.all(browsers.map((browser) => browser.close()));
    } finally {
      await profile.dispose();
    }
  }
}

if (process.platform !== "win32") throw Error("Requires Windows WebView2");
fs.mkdirSync(evidence, { recursive: true });
const root = fs.mkdtempSync(join(tmpdir(), "canopy-multiplex-"));
try {
  const result = await exercise(root);
  fs.writeFileSync(
    join(evidence, "multiplex.json"),
    JSON.stringify(result, null, 2) + "\n",
  );
  console.log("Independent terminals passed", result);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
