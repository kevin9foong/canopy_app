import type { ChildProcess } from "node:child_process";
import type { Browser, Page } from "playwright-core";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { createProfile } from "../tools/profile.ts";
import { quitCanopy } from "./quit.ts";

// The tasks page of the real app: a chain of commands that a person builds,
// runs, repairs and stops, and what is left after a crash.
const exe = resolve(
  process.env.CARGO_TARGET_DIR || "target",
  "debug",
  "canopy.exe",
);
const evidence = process.env.CANOPY_EVIDENCE_DIR || resolve("evidence");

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

async function exercise(root: string, scale: number) {
  const prefix = "tasks-" + scale * 100;
  const profile = await createProfile(root, prefix);
  profile.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS +=
    " --force-device-scale-factor=" + scale;
  const url = "http://127.0.0.1:" + profile.port + "/json/list";
  let app!: ChildProcess, browser!: Browser, page: Page;
  const targets = () =>
    fetch(url, { signal: AbortSignal.timeout(1500) })
      .then((response) => response.json())
      .catch(() => null);
  const start = () =>
    spawn(exe, ["--shell", "cmd.exe", "--cwd", profile.cwd], {
      cwd: dirname(exe),
      env: profile.env,
      windowsHide: true,
      stdio: "ignore",
    });

  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const tasks = () => page.getByRole("dialog", { name: "Tasks", exact: true });
  const panel = (name: string) =>
    tasks().getByRole("complementary", { name, exact: true });
  const status = (id: number, state: string) =>
    tasks().locator(`[data-task="${id}"][data-status="${state}"]`).waitFor();
  // In a narrow window the panel covers the tasks until a person closes it.
  async function list() {
    const close = button("Close task");
    if (await close.isVisible()) await close.click();
  }
  async function open(id: number) {
    await list();
    await tasks().locator(`[data-task="${id}"] .step-card`).click();
  }
  async function after(name: string) {
    await list();
    await button("Add a task after " + name).click();
  }
  const file = (name: string) => join(profile.cwd, name);
  const lines = () =>
    fs.existsSync(file("log.txt"))
      ? fs
          .readFileSync(file("log.txt"), "utf8")
          .trim()
          .split(/\s*\r?\n/)
      : [];
  const marker = (name: string) => fs.existsSync(join(profile.dir, name));

  async function connect() {
    await until("WebView2", async () => {
      assert(alive(app.pid!), "runtime exited before connection");
      return (await targets())?.some((t: { url: string }) =>
        t.url.includes("tauri.localhost"),
      );
    });
    await delay(650);
    browser = await chromium.connectOverCDP(
      "http://127.0.0.1:" + profile.port,
      { timeout: 8000 },
    );
    page = await until("page", () =>
      browser
        .contexts()
        .flatMap((context) => context.pages())
        .find((p) => p.url().includes("tauri.localhost")),
    );
    page.setDefaultTimeout(10000);
    await page.bringToFront();
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(await page.evaluate(() => devicePixelRatio), scale);
    await page
      .locator(".xterm-helper-textarea:focus")
      .waitFor({ state: "attached" });
    await page.keyboard.press("Control+Shift+b");
    await tasks().waitFor();
  }
  async function launch() {
    app = start();
    await once(app, "spawn");
    await connect();
  }
  async function shutdown() {
    await browser.close();
    await until("WebView2 shutdown", async () => !(await targets()));
  }
  async function quit() {
    await page.keyboard.press("Control+Shift+b");
    await tasks().waitFor({ state: "hidden" });
    await quitCanopy(page);
    await until("Quit cleanup", () => app.exitCode !== null);
    assert.equal(app.exitCode, 0);
    await shutdown();
  }
  /** Fill the form that is open, and save it. */
  async function write(name: string, command: string, save = "Save task") {
    const form = panel("New task");
    await form.getByLabel("Which command should run?").fill(command);
    await form.getByLabel("Folder").fill(profile.cwd);
    await form.getByLabel("Name", { exact: true }).fill(name);
    await form.getByRole("button", { name: save, exact: true }).click();
    await panel(name).waitFor();
  }
  async function capture(name: string) {
    await page.screenshot({
      path: join(evidence, prefix + "-" + name + ".png"),
      mask: [page.getByText(/[a-z]:[\\/]/i)],
      maskColor: "#555964",
    });
  }

  try {
    fs.writeFileSync(
      file("wait.cjs"),
      `const fs = require("node:fs");
       fs.appendFileSync("log.txt", process.pid + "\\n");
       setTimeout(() => process.exit(1), 90000);
       setInterval(() => fs.existsSync("release") && process.exit(0), 50);`,
    );
    await launch();
    await tasks().getByText("No tasks in Canopy yet").waitFor();
    await capture("empty");

    // Build a chain: each next task starts from the one before it.
    await button("Create the first task").click();
    await write("Prepare", "echo prepare>>log.txt");
    await after("Prepare");
    await write("Check", "if exist fixed (echo check>>log.txt) else exit 1");
    await after("Check");
    await write("Publish", "echo publish>>log.txt");
    assert.deepEqual(lines(), []);

    // A failure holds the chain, and says so. A retry lets it go on, and
    // does not repeat what is done.
    // The panel of the last task has the same button for its chain.
    await tasks()
      .getByRole("banner")
      .getByRole("button", { name: "Run 3 tasks", exact: true })
      .click();
    await status(1, "done");
    await status(2, "failed");
    await status(3, "queued");
    await tasks()
      .locator('[data-task="3"]')
      .getByText("Waits for “Check”")
      .waitFor();
    await list();
    await capture("needs-you");
    fs.writeFileSync(file("fixed"), "");
    await button("1 needs you").click();
    await panel("Check").getByRole("button", { name: "Run again" }).click();
    await status(3, "done");
    assert.deepEqual(lines(), ["prepare", "check", "publish"]);
    await until("sleep request released", () => marker("released"));
    await list();
    await capture("done");

    // The work goes on without a window. A task added after one that runs
    // joins the run.
    await button("New task").click();
    await write("Wait", ".\\node.exe wait.cjs");
    await panel("Wait")
      .getByRole("button", { name: "Run", exact: true })
      .click();
    await status(4, "running");
    await until("sleep request", () => marker("awake"));
    const pid = Number(await until("process", () => lines()[3]));
    assert(alive(pid));
    await after("Wait");
    await write("Last", "echo last>>log.txt", "Add to run");
    await status(5, "queued");
    execFileSync(
      "pwsh.exe",
      ["-NoProfile", "-File", "tests/window.ps1", String(app.pid), "close"],
      { windowsHide: true, timeout: 12000 },
    );
    await until("window destroyed", () => page.isClosed());
    await browser.close();
    assert(alive(app.pid!) && alive(pid));
    const second = start();
    await until("reopen signal", () => second.exitCode !== null);
    await connect();
    await status(4, "running");
    await status(5, "queued");

    // Stop ends the process and the wait, and the page stays usable.
    await button("Stop all").click();
    await button("Stop 1, don’t run 1").click();
    await until("process stopped", () => !alive(pid));
    await status(4, "cancelled");
    assert.equal(lines().length, 4);

    // A crash in the middle of a task leaves it for a person to decide, and
    // does not lose what they typed.
    await open(4);
    await panel("Wait")
      .getByRole("button", { name: "Run this task", exact: true })
      .click();
    await status(4, "running");
    const next = Number(await until("second process", () => lines()[4]));
    await button("New task").click();
    const note = "echo a note that was not saved";
    await panel("New task").getByLabel("Which command should run?").fill(note);
    await delay(1000);
    const exit = once(app, "exit");
    assert(app.kill("SIGKILL"));
    await exit;
    await until("process stopped after a crash", () => !alive(next));
    await shutdown();
    fs.writeFileSync(file("release"), "");
    await launch();
    await status(4, "review");
    await status(5, "idle");
    // The page opens at the task that needs a person.
    await panel("Wait").waitFor();
    await list();
    await button("Edit draft").click();
    assert.equal(
      await panel("New task")
        .getByLabel("Which command should run?")
        .inputValue(),
      note,
    );
    await button("Cancel").click();
    await button("Discard").click();
    await capture("after-crash");
    await open(4);
    await panel("Wait").getByRole("button", { name: "Run again" }).click();
    await status(4, "done");
    await quit();
    return { scale, lines: lines().length };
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
const root = fs.mkdtempSync(join(tmpdir(), "canopy-tasks-"));
try {
  const results = [];
  for (const scale of [1, 1.5]) results.push(await exercise(root, scale));
  fs.writeFileSync(
    join(evidence, "tasks.json"),
    JSON.stringify(results, null, 2) + "\n",
  );
  console.log("Tasks passed", results);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
