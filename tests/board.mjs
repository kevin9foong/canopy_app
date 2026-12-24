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

async function exercise(root, scale) {
  const prefix = "board-" + scale * 100;
  const profile = await createProfile(root, prefix);
  profile.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS +=
    " --force-device-scale-factor=" + scale;
  const url = "http://127.0.0.1:" + profile.port + "/json/list";
  const runtimes = [],
    captures = [];
  let app, browser, page, shell;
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
    ["Provider", "Session policy", "Source task"].includes(name)
      ? page.getByRole("combobox", { name, exact: true })
      : name === "Instruction"
        ? page.getByRole("textbox", { name, exact: true })
        : page.getByLabel(name, { exact: true });
  const key = (value) => page.keyboard.press(value);
  const board = () => dialog("Task board");
  const edit = (title) => button("Edit " + title);
  const hidden = (locator) => locator.waitFor({ state: "hidden" });

  async function quit() {
    await button("Quit").click();
    await until("Quit cleanup", () => app.exitCode !== null && !alive(shell));
    assert.equal(app.exitCode, 0);
    await browser.close();
    await until("WebView2 shutdown", async () => (await targets()) === null);
  }

  async function checkSessions(ended) {
    const snapshot = await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke("window_state"),
    );
    assert.equal(snapshot.active, 1);
    assert.deepEqual(snapshot.sessions, [{ id: 1, ended }]);
    const children = execFileSync(
      "pwsh.exe",
      [
        "-NoProfile",
        "-Command",
        `$ErrorActionPreference='Stop'; Get-CimInstance Win32_Process -Filter "ParentProcessId=${app.pid} AND Name='cmd.exe'" | ForEach-Object { $_.ProcessId }`,
      ],
      { windowsHide: true, timeout: 15000, encoding: "utf8" },
    );
    assert.equal(children.trim(), ended ? "" : String(shell));
  }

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

  async function capture(name) {
    const visible = await page.evaluate(() =>
      [
        document.body.innerText,
        ...Array.from(
          document.querySelectorAll("input, textarea"),
          (el) => el.value,
        ),
      ]
        .join(" ")
        .toLowerCase()
        .replace(/\s/g, ""),
    );
    for (const path of [tmpdir(), process.env.USERPROFILE])
      assert(
        !visible.includes(path.toLowerCase().replace(/\s/g, "")),
        "Private path",
      );
    assert(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth + 1 &&
          Array.from(document.querySelectorAll("dialog[open]")).every(
            (el) => el.scrollWidth <= el.clientWidth + 1,
          ),
      ),
      "Horizontal overflow",
    );
    const file = prefix + "-" + name + ".png";
    await page.screenshot({ path: join(evidence, file) });
    captures.push(file);
  }

  const research = "Compare API versions";
  const review = "Review the contract";
  const session = "550e8400-e29b-41d4-a716-446655440000";
  const instruction =
    "/goal Compare the migration options.\n  $skills Check older clients.  ";
  const revised = instruction + "\nInclude a rollback plan.";
  const critique = "Check {{proposal}} against the Highway API contract.";
  const dependency = () => field("Dependency #1 " + research);
  const project = () => field("Filter by project");

  async function draft(title, text, name, provider) {
    await dialog("New task").waitFor();
    assert(
      await field("Title").evaluate((el) => el === document.activeElement),
    );
    await page.keyboard.type(title);
    await field("Instruction").fill(text);
    await field("Project").fill(name);
    await field("Working directory").fill("C:\\Work\\" + name);
    await field("Provider").selectOption(provider);
    await field("Session policy").selectOption(
      title === review ? "resume" : "new",
    );
    if (title === review)
      await field("Session ID or predecessor").fill(session);
  }

  async function checkDraft(title, text, name, provider) {
    await edit(title).click();
    await dialog("Edit task").waitFor();
    for (const [label, expected] of Object.entries({
      Title: title,
      Instruction: text,
      Project: name,
      "Working directory": "C:\\Work\\" + name,
      Provider: provider,
      "Session policy": title === review ? "resume" : "new",
    }))
      assert.equal(await field(label).inputValue(), expected, label);
    if (title === review) {
      assert.equal(
        await field("Session ID or predecessor").inputValue(),
        session,
      );
      assert(await dependency().isChecked());
      assert.equal(await field("Input name").inputValue(), "proposal");
      assert.equal(await field("Source task").inputValue(), "1");
      assert.equal(await field("Named output").inputValue(), "output");
    }
    await button("Cancel").click();
    await hidden(dialog("Edit task"));
  }

  try {
    await launch();
    shell = await probe("before");
    await key("Control+Shift+b");
    await board().waitFor();
    await board().getByText("0 of 0 tasks").waitFor();
    assert.equal(await page.getByRole("button", { name: /^Edit / }).count(), 0);
    await capture("empty");
    await key("Control+Shift+b");
    await hidden(board());
    const cursor = await page.locator(".xterm-cursor").boundingBox();
    assert(cursor);
    const y = cursor.y + cursor.height / 2;
    await page.mouse.move(cursor.x - 3.9 * cursor.width, y);
    await page.mouse.down();
    await page.mouse.move(cursor.x - 0.95 * cursor.width, y, { steps: 6 });
    await page.mouse.up();
    await key("Control+Shift+n");
    await dialog("New task").waitFor();
    assert.equal(await field("Instruction").inputValue(), "CNP");
    await draft(research, instruction, "FormSG", "codex");
    await key("Control+Enter");
    await edit(research).waitFor();

    await edit(research).focus();
    await key("Enter");
    await dialog("Edit task").waitFor();
    assert.equal(await field("Instruction").inputValue(), instruction);
    await field("Instruction").focus();
    await key("Control+End");
    await key("Enter");
    await page.keyboard.type("Include a rollback plan.");
    assert.equal(await field("Instruction").inputValue(), revised);
    await key("Control+Enter");
    await hidden(dialog("Edit task"));

    await button("New task").focus();
    await key("n");
    await draft(review, critique, "Highway", "claude");
    await dependency().check();
    await button("Add input").click();
    await field("Source task").selectOption("1");
    await field("Named output").fill("output");
    await field("Input name").fill("proposal");
    await capture("editor");
    await button("Save draft").click();
    await edit(review).waitFor();
    await edit(research).waitFor();
    // A card with content-visibility:auto can resolve by accessible name
    // before its descendants have been laid out.
    await edit(review).scrollIntoViewIfNeeded();
    await edit(review)
      .getByText("1 dependency", { exact: true })
      .waitFor({ state: "visible" });
    assert.match(await edit(review).innerText(), /1 dependency/);
    await capture("global");
    await project().selectOption("FormSG");
    await edit(research).waitFor();
    await hidden(edit(review));
    await project().selectOption("Highway");
    await edit(review).waitFor();
    await hidden(edit(research));
    await capture("filtered");
    await checkDraft(review, critique, "Highway", "claude");
    await project().selectOption("");
    await edit(research).waitFor();
    await field("Filter by provider").selectOption("claude");
    await edit(review).waitFor();
    await hidden(edit(research));
    await field("Filter by provider").selectOption("");
    await checkSessions(false);
    await edit(research).click();
    await field("Instruction").fill("Discard this edit");
    await key("Escape");
    await hidden(dialog("Edit task"));
    await board().waitFor();
    await key("Escape");
    await hidden(board());
    assert.equal(await probe("after"), shell);
    await quit();

    await launch();
    // The saved pane returns with a fresh shell.
    await page.locator('[data-state="Live"]').waitFor();
    const before = shell;
    shell = await probe("restored");
    assert.notEqual(shell, before);
    await button("Board").click();
    await board().waitFor();
    await checkDraft(research, revised, "FormSG", "codex");
    await checkDraft(review, critique, "Highway", "claude");
    await checkSessions(false);
    await button("Terminal").click();
    await hidden(board());
    await quit();
    return {
      scale,
      runtimes,
      shell,
      captures,
      projects: ["FormSG", "Highway"],
      restoredDrafts: 2,
      crossProjectInput: "proposal",
      keyboardEdit: true,
      focusAndPidRestored: true,
      freshShellAfterRestart: true,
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
const root = fs.mkdtempSync(join(tmpdir(), "canopy-board-"));
try {
  const results = [];
  for (const scale of [1, 1.5]) results.push(await exercise(root, scale));
  fs.writeFileSync(
    join(evidence, "board.json"),
    JSON.stringify(results, null, 2) + "\n",
  );
  console.log("Board drafts passed", results);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
