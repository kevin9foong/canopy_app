import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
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

async function exercise(root, crash, stop = false) {
  const scale = 1;
  const prefix = stop
    ? "recover-stop"
    : crash
      ? "recover-crash"
      : "recover-cancel";
  const profile = await createProfile(root, prefix);
  profile.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS +=
    " --force-device-scale-factor=" + scale;
  const url = "http://127.0.0.1:" + profile.port + "/json/list";
  const runtimes = [],
    captures = [];
  let app, browser, page;
  const targets = () =>
    fetch(url, { signal: AbortSignal.timeout(1500) })
      .then((response) => response.json())
      .catch(() => null);

  function start() {
    return spawn(exe, ["--shell", "cmd.exe", "--cwd", profile.cwd], {
      cwd: dirname(exe),
      env: profile.env,
      windowsHide: true,
      stdio: "ignore",
    });
  }

  async function launch() {
    app = start();
    await once(app, "spawn");
    runtimes.push(app.pid);
    await connect();
  }

  async function connect() {
    await until("WebView2", async () => {
      assert(alive(app.pid), "runtime exited before connection");
      return (await targets())?.some((t) => t.url.includes("tauri.localhost"));
    });
    await delay(650);
    browser = await chromium.connectOverCDP(
      "http://127.0.0.1:" + profile.port,
      {
        timeout: 8000,
      },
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
    await button("Board").click();
    await dialog("Task board").waitFor();
  }

  const button = (name) => page.getByRole("button", { name, exact: true });
  const dialog = (name) => page.getByRole("dialog", { name, exact: true });
  const field = (name) =>
    name === "Instruction"
      ? page.getByRole("textbox", { name, exact: true })
      : name === "Provider"
        ? page.getByRole("combobox", { name, exact: true })
        : page.getByLabel(name, { exact: true });
  async function capture(name) {
    const mask = page.getByText(/[a-z]:[\\/]/i);
    const safe = await mask.evaluateAll(
      (elements, paths) => {
        const body = document.body.cloneNode(true);
        const originals = [...document.body.querySelectorAll("*")];
        const copies = body.querySelectorAll("*");
        for (const el of elements) copies[originals.indexOf(el)]?.remove();
        const text = body.textContent.toLowerCase().replace(/\s/g, "");
        return paths.every(
          (p) => !text.includes(p.toLowerCase().replace(/\s/g, "")),
        );
      },
      [tmpdir(), process.env.USERPROFILE],
    );
    assert(safe, "Private path outside screenshot mask");
    const file = "recover-" + name + ".png";
    await page.screenshot({
      path: join(evidence, file),
      mask: [mask],
      maskColor: "#555964",
    });
    captures.push(file);
  }

  const prepare = "Prepare package";
  const publish = "Publish package";
  const log = join(profile.cwd, "dispatch.log");
  async function draft(title, command, dependency) {
    await button("New task").click();
    await dialog("New task").waitFor();
    await field("Title").fill(title);
    await field("Instruction").fill(command);
    await field("Working directory").fill(profile.cwd);
    await field("Provider").selectOption("shell");
    if (dependency) await field("Dependency #1 " + prepare).check();
    await button("Save draft").click();
    await button("Edit " + title).waitFor();
  }

  const status = (id, state) =>
    page
      .locator(
        '.task-choice[data-task="' + id + '"][data-status="' + state + '"]',
      )
      .waitFor();
  const entries = () => fs.readFileSync(log, "utf8").trim().split(/\r?\n/);
  const note = "Unfinished recovery note";

  async function inspect(title, expected) {
    await button("Details " + title).click();
    const panel = dialog("Task evidence");
    const attempts = panel.locator("article[data-attempt]");
    if (expected) {
      assert.equal(await attempts.getByRole("status").textContent(), expected);
      assert.equal(await attempts.getAttribute("data-attempt"), "1");
    } else {
      await panel.getByText("No attempts recorded.").waitFor();
    }
    const count = await attempts.count();
    assert.equal(count, expected ? 1 : 0);
    await button("Close details").click();
    await panel.waitFor({ state: "hidden" });
    return count;
  }

  async function shutdown() {
    await browser.close();
    await until("WebView2 shutdown", async () => !(await targets()));
  }

  async function quit() {
    await page.keyboard.press("Escape");
    await dialog("Task board").waitFor({ state: "hidden" });
    await button("Quit").click();
    await until("Quit cleanup", () => app.exitCode !== null);
    assert.equal(app.exitCode, 0);
    await shutdown();
  }

  async function reopen(pid) {
    execFileSync(
      "pwsh.exe",
      ["-NoProfile", "-File", "tests/window.ps1", app.pid, "close"],
      { windowsHide: true, timeout: 12000 },
    );
    await until(
      "window destroyed",
      () => fs.existsSync(join(profile.dir, "destroyed")) && page.isClosed(),
    );
    assert(alive(app.pid) && alive(pid));
    await browser.close();
    const second = start();
    try {
      await until("reopen signal", () => second.exitCode !== null);
      assert.equal(second.exitCode, 0);
    } finally {
      if (second.exitCode === null && second.signalCode === null) second.kill();
    }
    await connect();
    await status(1, "running");
    assert(alive(app.pid) && alive(pid));
    assert.deepEqual(entries(), [String(pid)]);
    return second.pid;
  }

  try {
    fs.writeFileSync(
      join(profile.cwd, "wait.cjs"),
      [
        'const fs = require("node:fs");',
        'fs.appendFileSync("dispatch.log", process.pid + "\\n");',
        "const timeout = setTimeout(() => process.exit(1), 90000);",
        "const timer = setInterval(() => {",
        '  if (!fs.existsSync("release")) return;',
        '  fs.appendFileSync("dispatch.log", "finished " + process.pid + "\\n");',
        "  clearTimeout(timeout);",
        "  clearInterval(timer);",
        "}, 50);",
      ].join("\n"),
    );
    await launch();
    await dialog("Task board").getByText("0 of 0 tasks").waitFor();
    await draft(prepare, ".\\node.exe wait.cjs", false);
    await draft(publish, ">>dispatch.log echo publish", true);
    for (const title of [prepare, publish])
      await field("Select " + title).check();
    await button("Add to queue").click();
    await dialog("Queue preview").waitFor();
    await field("Attempt limit").fill("2");
    assert(!fs.existsSync(log));
    await button("Start selected (2)").click();
    await status(1, "running");
    await status(2, "blocked");
    await until(
      "first dispatch",
      () => fs.existsSync(log) && fs.statSync(log).size,
    );
    const pid = Number(entries()[0]);
    assert(Number.isSafeInteger(pid) && pid > 0 && alive(pid));
    const expected = [String(pid)];
    const release = () => fs.writeFileSync(join(profile.cwd, "release"), "");
    let reopenedBy = null;
    let recovered = null;
    if (crash) {
      await button("New task").click();
      await dialog("New task").waitFor();
      await field("Instruction").fill(note);
      await page.getByText("Draft backed up", { exact: true }).waitFor();
      assert(alive(pid));
      const exit = once(app, "exit");
      assert(app.kill("SIGKILL"));
      await exit;
      await until("owned process stopped after crash", () => !alive(pid));
      await shutdown();
      release();
    } else {
      reopenedBy = await reopen(pid);
      await button("Pause run").click();
      await button("Resume run").click();
      await button("Pause run").click();
      await button("Resume run").waitFor();
      assert(alive(pid));
      if (stop) {
        await button("Cancel run").click();
        await status(2, "cancelled");
        assert(alive(pid));
        await button("Stop processes").click();
        await until("process group stopped", () => !alive(pid));
        await status(1, "cancelled");
      } else {
        release();
        await status(1, "done");
        expected.push("finished " + pid);
        await button("Resume run").waitFor();
        await inspect(publish, null);
        await capture("paused");
        assert.deepEqual(entries(), expected);
        await button("Cancel run").click();
        await status(2, "cancelled");
      }
      await quit();
    }

    await launch();
    const outcome = stop ? "cancelled" : crash ? "review" : "done";
    await status(1, outcome);
    if (crash) {
      await button("Recover draft").click();
      recovered = await field("Instruction").inputValue();
      assert.equal(recovered, note);
      await page.keyboard.press("Escape");
      await field("Instruction").waitFor({ state: "hidden" });
    } else {
      await status(2, "cancelled");
    }
    await delay(1000);
    assert.equal(await button("Resume run").count(), 0);
    const attempts = await inspect(prepare, outcome);
    const dependentAttempts = await inspect(publish, null);
    await capture(stop ? "stopped" : crash ? "review" : "cancelled");
    if (crash) {
      await button("Review held lease").click();
      await button("I verified it stopped · Mark interrupted").click();
      await status(1, "interrupted");
      await inspect(publish, null);
    }
    await quit();
    assert.deepEqual(entries(), expected);
    return {
      crash,
      stop,
      runtimes,
      reopenedBy,
      pid,
      recovered,
      outcome,
      attempts,
      dependentAttempts,
      dispatchLog: entries(),
      captures,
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
const root = fs.mkdtempSync(join(tmpdir(), "canopy-recover-"));
try {
  const results = [];
  for (const crash of [false, true]) results.push(await exercise(root, crash));
  results.push(await exercise(root, false, true));
  fs.writeFileSync(
    join(evidence, "recover.json"),
    JSON.stringify(results, null, 2) + "\n",
  );
  console.log("Run recovery passed", results);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
