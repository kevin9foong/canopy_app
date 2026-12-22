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

async function exercise(root, scale) {
  const prefix = "run-" + scale * 100;
  const profile = await createProfile(root, prefix);
  profile.env.CANOPY_FIVE = "1";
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
    [
      "Provider",
      "Session policy",
      "Source task",
      "Workspace source",
      "Concurrency",
    ].includes(name)
      ? page.getByRole("combobox", { name, exact: true })
      : name === "Instruction"
        ? page.getByRole("textbox", { name, exact: true })
        : page.getByLabel(name, { exact: true });
  const key = (value) => page.keyboard.press(value);
  const board = () => dialog("Task board");
  async function probe(marker) {
    await page.waitForFunction(() => {
      const pane = document.querySelector('[data-pane="1"][data-focused=true]');
      return (
        pane?.querySelector(".xterm-helper-textarea:focus") &&
        pane
          .querySelector(".xterm-cursor")
          ?.parentElement?.textContent.trimEnd() === "CNP>"
      );
    });
    await page.keyboard.type("set CNP_TOKEN=" + marker);
    await key("Enter");
    await page.keyboard.type("node p.cjs");
    await key("Enter");
    const pid = await until("live prompt " + marker, async () => {
      const grid = (await page.locator(".xterm-rows").textContent()).replace(
        /\s/g,
        "",
      );
      const match = new RegExp(
        "PID=(\\d+)TOKEN=" + marker + "SIZE=\\d+x\\d+CNP>",
      ).exec(grid);
      return match && Number(match[1]);
    });
    assert(alive(pid));
    return pid;
  }

  const tasks = [
    [
      "Research options",
      "FormSG",
      "codex",
      "Research implementation options and produce a recommendation",
    ],
    [
      "Review API",
      "Highway",
      "claude",
      "Critique {{01.output}} against the API contract",
      "01.output",
    ],
    [
      "Implement route",
      "FormSG",
      "codex",
      "/goal Implement the recommendation addressing {{02.output}} and pass the configured tests",
      "02.output",
    ],
    ["Test integration", "FormSG", "shell", "type route.txt"],
    [
      "Update consumer",
      "CalSG",
      "codex",
      "Update the consumer using {{03.diff}}",
      "03.diff",
    ],
    [
      "Independent check",
      "",
      "shell",
      ".\\node.exe wait.cjs && echo independent",
    ],
  ];
  const selected = [1, 2, 3, 4, 6];
  const title = (id) => tasks[id - 1][0];
  const select = (id) => field("Select " + title(id));
  const details = (id) => button("Details " + title(id));
  const card = (id) => `.task-choice[data-task="${id}"]`;
  const status = (id, state) =>
    page.locator(card(id) + `[data-status="${state}"]`).waitFor();
  const dir = (name) => join(profile.env.CANOPY_TEST, name);
  const route = join(dir("FormSG"), "route.txt");

  async function draft(id) {
    const [name, project, provider, instruction, binding] = tasks[id - 1];
    await button("New task").click();
    await dialog("New task").waitFor();
    await field("Title").fill(name);
    await field("Project").fill(project);
    await field("Working directory").fill(dir(project || "scratch"));
    await field("Provider").selectOption(provider);
    await field("Instruction").fill(instruction);
    if (binding) {
      const [source, output] = binding.split(".");
      await button("Add input").click();
      await field("Input name").fill(binding);
      await field("Source task").selectOption(String(Number(source)));
      await field("Named output").fill(output);
    }
    if (id === 3) {
      await field("Session policy").selectOption("continue");
      await field("Session ID or predecessor").fill("1");
      await field("Success checks").fill("contract");
    }
    if (id === 4) await field("Workspace source").selectOption("3");
    if (id === 6)
      await field("Success checks").fill("stdout contains:independent");
    await button("Save draft").click();
    await select(id).waitFor();
  }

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

  async function morningReport(pending) {
    await button("Morning report").click();
    const report = dialog("Morning report");
    await report.waitFor();
    const row = (id) => report.locator(`article[data-report-task="${id}"]`);
    const states = pending
      ? ["done", "waiting", "blocked", "blocked", "done"]
      : selected.map(() => "done");
    for (const [index, id] of selected.entries()) {
      await row(id).getByText(title(id), { exact: true }).waitFor();
      assert.equal(await row(id).getAttribute("data-status"), states[index]);
    }
    assert.equal(await report.locator("article[data-report-task]").count(), 5);
    assert.equal(await row(5).count(), 0);
    assert(!(await report.innerText()).includes(title(5)));
    await report
      .getByText(pending ? "3 Needs attention" : "0 Needs attention", {
        exact: true,
      })
      .waitFor();
    await report
      .getByText(pending ? "2 Completed" : "5 Completed", { exact: true })
      .waitFor();
    const output = (id, name) =>
      row(id).locator(`pre[aria-label="${name}"]`).innerText();
    assert.match(await output(1, "output"), /Use a versioned endpoint/);
    assert.equal((await output(6, "stdout")).trim(), "independent");
    assert.match(
      await row(6).innerText(),
      /stdout contains:independent · passed/,
    );
    let artifact;
    if (pending) {
      await report.getByRole("heading", { name: "Needs attention" }).waitFor();
      await row(2)
        .getByText(/^Started /)
        .waitFor();
      assert.match(await row(2).innerText(), /Waiting for approval/);
      assert.match(await row(3).innerText(), /Waiting for #2/);
      for (const id of [3, 4]) {
        assert.equal(await row(id).getByRole("button").count(), 0);
        assert.match(
          await row(id).innerText(),
          /No attempt for this selection/,
        );
      }
      for (const id of [2, 3, 4])
        assert.equal(await row(id).locator("pre").count(), 0);
    } else {
      assert.match(await output(2, "output"), /Highway needs GET/);
      assert.equal(await output(3, "output"), "Added route.txt");
      assert.equal((await output(4, "stdout")).trim(), "GET /v2/forms");
      const implementation = await row(3).innerText();
      assert.match(implementation, /contract · passed/);
      artifact = implementation.match(/sha256:[0-9a-f]{64}/)?.[0];
      assert(artifact && (await row(4).innerText()).includes(artifact));
      await row(3).scrollIntoViewIfNeeded();
    }
    await capture(pending ? "report-waiting" : "report-done");

    const id = pending ? 2 : 3;
    await row(id)
      .getByRole("button", { name: "Evidence #" + id, exact: true })
      .click();
    const panel = dialog("Task evidence");
    await panel.getByText(title(id), { exact: true }).waitFor();
    const attempt = panel.locator("article[data-attempt]");
    const attemptId = await attempt.getAttribute("data-attempt");
    assert.equal(
      await attempt.getByRole("status").innerText(),
      pending ? "waiting" : "done",
    );
    if (artifact) {
      assert((await attempt.innerText()).includes(artifact));
      await attempt.getByText("02.output ← attempt #2").waitFor();
    }
    await button("Close details").click();
    await panel.waitFor({ state: "hidden" });
    await report.waitFor();
    assert((await row(id).innerText()).includes("Attempt #" + attemptId));
    await button("Close report").click();
    await report.waitFor({ state: "hidden" });
    await board().waitFor();
    return { states, evidenceTask: id, attemptId, artifact };
  }

  async function inspect(id, patterns, shot) {
    await details(id).click();
    const panel = dialog("Task evidence");
    await panel.waitFor();
    const attempts = panel.locator("article[data-attempt]");
    if (id === 5) {
      assert.equal(await attempts.count(), 0);
    } else {
      await attempts.waitFor();
      for (const pattern of patterns)
        await attempts.getByText(pattern).first().waitFor();
      if (id === 4 || id === 6) {
        const output = id === 4 ? "GET /v2/forms" : "independent";
        assert(
          (await attempts.locator("pre").allTextContents()).some(
            (text) => text.trim() === output,
          ),
        );
      }
    }
    if (shot) await capture(shot);
    await button("Close details").click();
    await panel.waitFor({ state: "hidden" });
  }

  try {
    for (const project of ["FormSG", "Highway", "CalSG", "scratch"])
      fs.mkdirSync(dir(project));
    // An unrelated shell job must finish during approval, even on fast hosts.
    fs.copyFileSync(
      join(profile.cwd, "node.exe"),
      join(dir("scratch"), "node.exe"),
    );
    fs.writeFileSync(
      join(dir("scratch"), "wait.cjs"),
      `
      const timeout = setTimeout(() => process.exit(1), 30000);
      const timer = setInterval(() => {
        if (require("node:fs").existsSync("../waiting") || require("node:fs").existsSync("../throttle")) {
          clearTimeout(timeout);
          clearInterval(timer);
        }
      }, 50);
    `,
    );
    if (scale === 1.5) fs.writeFileSync(dir("exercise-throttle"), "");
    await launch();
    const shell = await probe("before");
    await key("Control+Shift+b");
    await board().getByText("0 of 0 tasks").waitFor();
    for (let id = 1; id <= tasks.length; id++) await draft(id);
    for (const id of selected) await select(id).check();
    await button("Add to queue").click();
    await dialog("Queue preview").waitFor();
    await field("Concurrency").selectOption("1");
    assert.deepEqual(
      await page
        .locator("li[data-queued]")
        .evaluateAll((rows) => rows.map((row) => Number(row.dataset.queued))),
      selected,
    );
    assert(!fs.existsSync(dir("waiting")));
    await button("Start selected (5)").click();
    if (scale === 1.5) {
      await status(2, "throttled");
      await status(6, "done");
      await capture("throttle");
      assert(!fs.existsSync(route));
      fs.writeFileSync(dir("cleared"), "");
    }
    await status(2, "waiting");
    await status(6, "done");
    await status(1, "done");
    await status(3, "blocked");
    await page.locator(card(3)).getByText("Waiting for #2").waitFor();
    await capture("waiting");
    const pendingReport = await morningReport(true);
    await inspect(6, [/stdout/i, /independent/]);
    await status(2, "waiting");
    assert(!fs.existsSync(route));
    assert(!fs.existsSync(dir("approved")));
    await button("Approve fixture").click();
    for (const id of selected) await status(id, "done");
    assert.equal(fs.readFileSync(route, "utf8"), "GET /v2/forms");
    const unselected = await page.locator(card(5)).getAttribute("data-status");
    assert(["blocked", "draft"].includes(unselected));
    assert.deepEqual(fs.readdirSync(dir("CalSG")), []);
    await board().evaluate((el) => (el.scrollTop = 0));
    await capture("done");
    const completedReport = await morningReport(false);
    await inspect(1, [/formsg-thread/, /Use a versioned endpoint/]);
    await inspect(2, [
      /550e8400-e29b-41d4-a716-446655440000/,
      /Highway needs GET/,
      /01\.output ← attempt #1/,
    ]);
    await inspect(
      3,
      [
        /formsg-thread/,
        /02\.output ← attempt #2/,
        /contract/,
        /Added route\.txt/,
      ],
      "implementation",
    );
    await inspect(4, [/stdout/i, /GET \/v2\/forms/], "integration");
    await inspect(5, []);

    const filter = field("Filter by project");
    await filter.selectOption("FormSG");
    await select(4).check();
    // Force overflow even on a large monitor.
    await page.setViewportSize({ width: 780, height: 420 });
    await details(4).focus();
    await board().evaluate((el) => (el.scrollTop = el.scrollHeight));
    const scrollTop = await board().evaluate((el) => el.scrollTop);
    assert(scrollTop > 0);
    await key("Enter");
    await dialog("Task evidence")
      .getByRole("button", { name: "Terminal", exact: true })
      .click();
    await board().waitFor({ state: "hidden" });
    assert.equal(await probe("after"), shell);
    await key("Control+Shift+b");
    await board().waitFor();
    await until("restored card focus", () =>
      details(4).evaluate((el) => document.activeElement === el),
    );
    assert.equal(await filter.inputValue(), "FormSG");
    assert(await select(4).isChecked());
    assert.equal(await board().evaluate((el) => el.scrollTop), scrollTop);
    await capture("restored");
    await key("Control+Shift+b");
    await board().waitFor({ state: "hidden" });
    await button("Quit").click();
    await until("Quit cleanup", () => app.exitCode !== null && !alive(shell));
    assert.equal(app.exitCode, 0);
    return {
      scale,
      runtimes,
      captures,
      selected,
      concurrency: 1,
      pendingReport,
      completedReport,
      completedDuringApproval: scale === 1 ? 6 : null,
      completedDuringThrottle: scale === 1.5 ? 6 : null,
      unselected: { id: 5, status: unselected },
      shell,
      scrollTop,
      restoredFocus: title(4),
      project: "FormSG",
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
const root = fs.mkdtempSync(join(tmpdir(), "canopy-run-"));
try {
  const results = [];
  for (const scale of [1, 1.5]) results.push(await exercise(root, scale));
  fs.writeFileSync(
    join(evidence, "run.json"),
    JSON.stringify(results, null, 2) + "\n",
  );
  console.log("Board run passed", results);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
