import type { ChildProcess } from "node:child_process";
import type { Browser, Page } from "playwright-core";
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
  const profile = await createProfile(root, "moves");
  const children: ChildProcess[] = [],
    browsers: Browser[] = [];
  let page!: Page, browser!: Browser;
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
    browser = await chromium.connectOverCDP(url, { timeout: 8000 });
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

  const pane = (id: number) => page.locator(`[data-pane="${id}"]`);
  const screen = (id: number) => pane(id).locator(".xterm-screen");
  const capture = (name: string) =>
    page.screenshot({ path: join(evidence, "moves-" + name + ".png") });
  const shells: { id: number; probes: number; pid?: number; token: string }[] =
    [1, 2].map((id) => ({ id, token: nonce(), probes: 0 }));
  const focus: number[] = [];

  async function prompt(id: number) {
    await page.waitForFunction((id) => {
      const pane = document.querySelector(
        `[data-pane="${id}"][data-focused="true"]`,
      );
      return (
        pane?.querySelector(".xterm-helper-textarea:focus") &&
        pane
          .querySelector(".xterm-cursor")
          ?.parentElement?.textContent.trimEnd() === "CNP>"
      );
    }, id);
    assert.equal(
      await page.locator("[data-focused=true][data-pane]").count(),
      1,
    );
    assert.equal(await page.locator("footer").count(), 1);
    focus.push(id);
  }

  async function send(command: string) {
    await page.keyboard.type(command);
    await page.keyboard.press("Enter");
  }

  async function probe(id: number) {
    await prompt(id);
    const shell = shells[id - 1];
    if (!shell.probes) await send("set CNP_TOKEN=" + shell.token);
    const marker = nonce();
    await send("echo " + marker + "& node p.cjs");
    // Match fresh output, even when the PID line wraps in a narrow split.
    await until("shell " + id + " response", async () => {
      const grid = (await pane(id)
        .locator(".xterm-rows")
        .textContent())!.replace(/\s/g, "");
      for (const other of shells)
        if (other !== shell)
          assert(!grid.includes(other.token), "foreign token in pane " + id);
      const match = new RegExp(
        marker + "PID=(\\d+)TOKEN=" + shell.token + "SIZE=(\\d+)x(\\d+)CNP>",
      ).exec(grid);
      if (!match) return;
      const pid = Number(match[1]);
      assert(alive(pid));
      if (shell.probes) assert.equal(pid, shell.pid);
      shell.pid = pid;
      shell.probes++;
      return true;
    });
    await prompt(id);
  }

  async function action(name: string | RegExp, keyboard = false) {
    const item = page.getByRole("menuitem", { name, exact: true });
    if (!keyboard) {
      await screen(2).click({ button: "right" });
      await item.click();
      return;
    }
    await page.keyboard.press("Control+Shift+p");
    await item.waitFor();
    const count = await page.getByRole("menuitem").count();
    for (let i = 0; i < count; i++) {
      if (await item.evaluate((el) => el === document.activeElement)) {
        await page.keyboard.press("Enter");
        return;
      }
      await page.keyboard.press("ArrowDown");
    }
    throw Error("Keyboard could not reach " + name);
  }

  async function splitRatio() {
    await screen(1).waitFor();
    const a = await pane(1).boundingBox();
    const b = await pane(2).boundingBox();
    assert(a!.x + a!.width <= b!.x && a!.y === b!.y);
    return a!.width / (a!.width + b!.width);
  }

  async function closeView(app: ChildProcess, title: string) {
    execFileSync(
      "pwsh.exe",
      ["-NoProfile", "-File", "tests/move-window.ps1", String(app.pid), title],
      { windowsHide: true, timeout: 12000 },
    );
    await until(title + " destroyed", () => page.isClosed());
    assert([app.pid, ...shells.map((s) => s.pid)].every(alive));
  }

  async function reopen() {
    const child = await launch();
    await until("reopen signal", () => child.exitCode !== null);
    assert.equal(child.exitCode, 0);
  }

  async function secondWindow(main: Page) {
    page = await until("second WebView2", () =>
      browser
        .contexts()
        .flatMap((context) => context.pages())
        .find((p) => p !== main && p.url().includes("tauri.localhost")),
    );
    page.setDefaultTimeout(10000);
    await page.bringToFront();
    await probe(2);
    assert.equal(await pane(1).count(), 0);
  }

  async function denied(view: Page, id: number) {
    const errors = [];
    for (const request of [
      { kind: "read", after: null },
      { kind: "input", data: "x" },
    ]) {
      const error = await view.evaluate(
        ({ id, request }) =>
          window.__TAURI_INTERNALS__
            .invoke("session_terminal", { id, request })
            .then(() => null, String),
        { id, request },
      );
      assert.match(error!, /session|window|owner|pane|access/i);
      errors.push({ id, kind: request.kind, error });
    }
    return errors;
  }

  try {
    const app = await launch();
    await connect(app);
    await probe(1);
    await page.keyboard.press("Control+Shift+d");
    await probe(2);
    assert.equal(new Set([app.pid, ...shells.map((s) => s.pid)]).size, 3);
    await action("Move to new tab");
    await pane(1).waitFor({ state: "detached" });
    await probe(2);
    await capture("group");
    await action(/^Move to “.+”$/, true);
    await screen(1).waitFor();
    await probe(2);

    const initial = await splitRatio();
    const bar = await page
      .getByRole("separator", { name: /^Resize split/ })
      .boundingBox();
    const x = bar!.x + bar!.width / 2,
      y = bar!.y + bar!.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 70, y, { steps: 6 });
    await page.mouse.up();
    await probe(2);
    const resized = await splitRatio();
    assert(resized < initial - 0.03);
    await closeView(app, "Canopy");
    await reopen();
    await connect(app);
    await probe(2);
    const restored = await splitRatio();
    assert(Math.abs(restored - resized) < 0.005);
    await capture("split");

    const main = page;
    await action("Move to new window");
    await pane(2).waitFor({ state: "detached" });
    await secondWindow(main);
    const newTerminal = main.getByRole("button", {
      name: "New tab",
      exact: true,
    });
    const expectShortcut = (keys: string) =>
      until(
        "main window New tab shortcut " + keys,
        async () =>
          (await newTerminal.getAttribute("aria-keyshortcuts")) === keys,
      );
    await expectShortcut("Control+Shift+T");
    await page.getByRole("button", { name: "Keyboard shortcuts" }).click();
    await page
      .getByRole("combobox", { name: "New tab shortcut" })
      .selectOption("H");
    await expectShortcut("Control+Shift+H");
    await page.getByRole("button", { name: "Reset shortcuts" }).click();
    await expectShortcut("Control+Shift+T");
    await page.keyboard.press("Escape");
    await pane(2).locator(".xterm-helper-textarea:focus").waitFor({
      state: "attached",
    });
    const rejected = [...(await denied(main, 2)), ...(await denied(page, 1))];
    await capture("window");
    await send("node p.cjs 1");
    const ready = join(profile.cwd, "ready1");
    const helper = await until(
      "child ready",
      () => fs.existsSync(ready) && Number(fs.readFileSync(ready, "utf8")),
    );
    await closeView(app, "Canopy 2");
    assert(!main.isClosed() && alive(helper));
    fs.writeFileSync(join(profile.cwd, "go1"), "");
    await until("detached output", () => !alive(helper));
    page = main;
    await main.bringToFront();
    await probe(1);
    assert(
      !(await pane(1).locator(".xterm-rows").textContent())!.includes(
        "DETACHED-",
      ),
    );
    await reopen();
    await secondWindow(main);
    const markers = (await pane(2).locator(".xterm-rows").textContent())!.match(
      /DETACHED-1-\d+/g,
    );
    assert.deepEqual(markers, ["DETACHED-1-1", "DETACHED-1-2", "DETACHED-1-3"]);
    await capture("reopened");

    const secondary = page;
    await main.evaluate(() => {
      window.focusedOnReturn = [];
      window.addEventListener(
        "focusin",
        (event) =>
          event.target instanceof HTMLTextAreaElement &&
          window.focusedOnReturn.push(
            (document.querySelector("[data-focused=true]") as HTMLElement)
              ?.dataset.pane,
          ),
      );
    });
    await action("Move to Window 1", true);
    await main.locator('[data-pane="2"]').waitFor();
    page = main;
    await main.waitForFunction(
      () => document.hasFocus() && window.focusedOnReturn.length > 0,
    );
    assert.deepEqual(
      await main.evaluate(() => [...new Set(window.focusedOnReturn)]),
      ["2"],
    );
    await probe(2);
    assert.equal(await pane(1).count(), 0);
    await capture("returned");
    await send("node p.cjs 2");
    const secondReady = join(profile.cwd, "ready2");
    const running = await until(
      "foreground child",
      () =>
        fs.existsSync(secondReady) &&
        Number(fs.readFileSync(secondReady, "utf8")),
    );
    assert(alive(running));
    await action("Close pane");
    const confirm = page.getByRole("button", {
      name: /^Close (pane|tab)$/,
    });
    await confirm.waitFor();
    assert(shells.every((s) => alive(s.pid)));
    await capture("confirm");
    assert(alive(running));
    await confirm.click();
    await until(
      "only pane 2 closed",
      () => !alive(shells[1].pid) && !alive(running),
    );
    await pane(2).waitFor({ state: "detached" });
    await probe(1);
    await capture("survivor");
    page = secondary;
    await page.bringToFront();
    await page.getByRole("button", { name: "New tab", exact: true }).click();
    shells.push({ id: 3, token: nonce(), probes: 0 });
    await probe(3);
    assert(alive(shells[0].pid));
    await quitCanopy(page);
    await until(
      "Quit cleanup",
      () => app.exitCode !== null && shells.every((s) => !alive(s.pid)),
    );
    assert.equal(app.exitCode, 0);
    await browser.close();
    await until("WebView2 stopped", () =>
      fetch("http://127.0.0.1:" + profile.port + "/json/list", {
        signal: AbortSignal.timeout(1500),
      }).then(
        () => false,
        () => true,
      ),
    );
    const saved = () =>
      JSON.parse(fs.readFileSync(join(profile.dir, "workspace.json"), "utf8"));
    const prior = saved();
    assert.deepEqual(
      prior.windows.map((w: { active: number }) => w.active),
      [1, 3],
    );
    const cold = await launch();
    await connect(cold);
    const windows = await until("both restored windows", () => {
      const pages = browser
        .contexts()
        .flatMap((c) => c.pages())
        .filter((p) => p.url().includes("tauri.localhost"));
      return pages.length === 2 && pages;
    });
    const recovered = [];
    for (page of windows) {
      await page.locator('[data-state="Live"]').waitFor();
      recovered.push(
        Number(
          await page
            .locator("[data-pane][data-focused=true]")
            .getAttribute("data-pane"),
        ),
      );
    }
    assert.deepEqual(recovered.sort(), [1, 3]);
    await quitCanopy(page);
    await until("restored windows exit", () => cold.exitCode !== null);
    assert.equal(cold.exitCode, 0);
    assert.deepEqual(saved().windows, prior.windows);
    return {
      recovered,
      runtime: app.pid,
      shells,
      focus,
      initial,
      resized,
      restored,
      rejected,
      helper,
      running,
      markers,
      closed: 2,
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
const root = fs.mkdtempSync(join(tmpdir(), "canopy-moves-"));
try {
  const result = await exercise(root);
  fs.writeFileSync(
    join(evidence, "moves.json"),
    JSON.stringify(result, null, 2) + "\n",
  );
  console.log("Live pane moves passed", result);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
