import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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

async function exercise(root, timed) {
  const scale = 1;
  const prefix = timed ? "night-cutoff" : "night-limit";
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

  async function launch() {
    app = spawn(exe, ["--shell", "cmd.exe", "--cwd", profile.cwd], {
      cwd: dirname(exe),
      env: profile.env,
      windowsHide: true,
      stdio: "ignore",
    });
    await once(app, "spawn");
    runtimes.push(app.pid);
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
    const file = prefix + "-" + name + ".png";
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
  const awake = () => fs.existsSync(join(profile.dir, "awake"));
  const released = () => fs.existsSync(join(profile.dir, "released"));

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

  try {
    fs.writeFileSync(
      join(profile.cwd, "wait.cjs"),
      `
      const fs = require("node:fs");
      const started = Date.now();
      fs.appendFileSync("dispatch.log", started + "\\n");
      const stop = Number(fs.readFileSync("deadline.txt","utf8"));
      setTimeout(() => fs.appendFileSync("dispatch.log", Date.now() + "\\n"),
        stop ? stop + 1000 - started : 2000);
    `,
    );
    await launch();
    await button("Board").click();
    await dialog("Task board").getByText("0 of 0 tasks").waitFor();
    await draft(prepare, ".\\node.exe wait.cjs", false);
    await draft(publish, ">>dispatch.log echo publish", true);
    for (const title of [prepare, publish])
      await field("Select " + title).check();
    await button("Add to queue").click();
    const preview = dialog("Queue preview");
    await preview.waitFor();
    await preview
      .getByRole("combobox", { name: "Concurrency", exact: true })
      .selectOption("1");
    const sleep = field("Prevent system sleep");
    assert(!(await sleep.isChecked()));
    const limit = field("Attempt limit");
    const cutoff = field("Stop launching at");
    let deadline = 0;
    if (timed) {
      await limit.fill("2");
      deadline = Math.ceil((Date.now() + 6000) / 1000) * 1000;
      const local = new Date(
        deadline - new Date(deadline).getTimezoneOffset() * 60000,
      );
      await cutoff.fill(
        local.toISOString().slice(0, local.getUTCSeconds() ? 19 : 16),
      );
      assert.equal(new Date(await cutoff.inputValue()).getTime(), deadline);
    } else {
      await limit.fill("1");
      await sleep.check();
      assert.equal(await cutoff.inputValue(), "");
    }
    fs.writeFileSync(join(profile.cwd, "deadline.txt"), String(deadline));
    await capture("preview");
    assert(!fs.existsSync(log) && !awake() && !released());
    await button("Start selected (2)").click();
    await until(
      "first shell started",
      () => fs.existsSync(log) && fs.statSync(log).size,
    );
    if (!timed) await until("sleep request", awake);
    assert.equal(awake(), !timed);
    assert(!released());
    assert.equal(fs.readFileSync(log, "utf8").trim().split(/\r?\n/).length, 1);
    await page
      .locator('.task-choice[data-task="1"][data-status="done"]')
      .waitFor();
    if (!timed)
      await until("sleep request released", () => released() && !awake());
    await delay(1000);
    assert(!awake());
    assert.equal(released(), !timed);
    await button("Details " + publish).click();
    const panel = dialog("Task evidence");
    await panel.getByText("No attempts recorded.").waitFor();
    assert.equal(await panel.locator("article[data-attempt]").count(), 0);
    await button("Close details").click();
    await panel.waitFor({ state: "hidden" });
    await page.keyboard.press("Escape");
    await dialog("Task board").waitFor({ state: "hidden" });
    await button("Quit").click();
    await until("Quit cleanup", () => app.exitCode !== null);
    assert.equal(app.exitCode, 0);
    assert(!awake());
    assert.equal(released(), !timed);
    const entries = fs.readFileSync(log, "utf8").trim().split(/\r?\n/);
    assert.equal(entries.length, 2);
    const [started, finished] = entries.map(Number);
    assert(started > 0 && finished > started);
    if (timed) assert(started < deadline && deadline < finished);
    else assert(finished - started >= 1900);
    return {
      runtimes,
      captures,
      concurrency: 1,
      attemptLimit: timed ? 2 : 1,
      deadlineMs: deadline || null,
      startedMs: started,
      finishedMs: finished,
      preventSleep: !timed,
      released: released(),
      awakeAfterQuit: awake(),
      dependentAttempts: 0,
      exitCode: app.exitCode,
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
const root = fs.mkdtempSync(join(tmpdir(), "canopy-night-"));
try {
  const results = [];
  for (const timed of [false, true]) results.push(await exercise(root, timed));
  fs.writeFileSync(
    join(evidence, "night.json"),
    JSON.stringify(results, null, 2) + "\n",
  );
  console.log("Overnight limits passed", results);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
