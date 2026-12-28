import type { AddressInfo } from "node:net";
import type { Page } from "playwright-core";
import {
  fixtureDirectory,
  homeResult,
  locationResult,
  shellReady,
} from "./powershell.ts";
import { prepareProvider } from "./provider-env.ts";
import { freshIdentity } from "./fresh-identity.ts";
import { platformEnvironment } from "../tools/profile.ts";
import { chromium } from "playwright-core";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import fs from "node:fs";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { quitCanopy } from "./quit.ts";

const exe = resolve(
  process.env.CARGO_TARGET_DIR || "target",
  "debug",
  "canopy.exe",
);
const evidence = process.env.CANOPY_EVIDENCE_DIR || resolve("evidence");
fs.mkdirSync(evidence, { recursive: true });
const pwsh = [
  join(process.env.ProgramFiles!, "PowerShell", "7"),
  ...process.env.Path!.split(delimiter).map((dir) => dir.replaceAll('"', "")),
]
  .filter(isAbsolute)
  .map((dir) => join(dir, "pwsh.exe"))
  .find((path) => fs.statSync(path, { throwIfNoEntry: false })?.isFile());

function invalidLaunch(flag: string, missing: string) {
  const dir = fs.mkdtempSync(join(tmpdir(), "canopy-invalid-"));
  try {
    const result = spawnSync(exe, [flag, join(dir, missing)], {
      cwd: dirname(exe),
      env: { ...platformEnvironment(), LOCALAPPDATA: dir, CANOPY_TEST: dir },
      windowsHide: true,
      timeout: 12000,
    });
    assert.ifError(result.error);
    assert(result.status! > 0, flag + " should fail");
    const message = fs.readFileSync(join(dir, "startup-error.txt"), "utf8");
    assert(
      message.includes(missing),
      flag + " error should identify the missing path",
    );
    console.log(
      "Rejected invalid",
      flag,
      "with path-specific error",
      result.status,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
  }
}
const alive = (pid: number) => {
  try {
    process.kill(pid!, 0);
    return true;
  } catch {
    return false;
  }
};
async function until<T>(label: string, test: () => T | Promise<T>) {
  const deadline = Date.now() + 18000;
  while (Date.now() < deadline) {
    const value = await test();
    if (value) return value as Exclude<typeof value, false | "">;
    await delay(80);
  }
  throw Error("Timeout waiting for " + label);
}
async function scenario(mode: string, scale?: number) {
  const defaults = mode === "default";
  const provider = mode === "codex" || mode === "missing";
  const dir = fs.mkdtempSync(join(tmpdir(), "canopy test-"));
  const file = (name: string) => join(dir, name);
  fs.copyFileSync(process.execPath, file("node.exe"));
  fs.copyFileSync("tests/probe.cjs", file("p.cjs"));
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;
  server.close();
  const env = {
    ...platformEnvironment(),
    LOCALAPPDATA: dir,
    TEMP: dir,
    TMP: dir,
    CODEX_HOME: file("codex-home"),
    CLAUDE_CONFIG_DIR: file("claude-home"),
    ...(!defaults && { CANOPY_ISOLATED: "1", HOME: dir }),
    APPDATA: dir,
    CANOPY_TEST: defaults ? fixtureDirectory(dir) : dir,
    WEBVIEW2_USER_DATA_FOLDER: file("webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
      "--remote-debugging-port=" +
      port +
      (scale ? " --force-device-scale-factor=" + scale : ""),
  };

  const args = defaults ? [] : ["--shell", "cmd.exe", "--cwd", dir];
  const launch = () =>
    spawn(exe, args, {
      env,
      cwd: dirname(exe),
      windowsHide: true,
      stdio: "inherit",
    });
  const started = performance.now();
  const app = launch();
  app.on("exit", (code) => console.log("exit", code));
  const owned = [app.pid];
  console.log({ mode, scale, runtime: app.pid });
  let timeout: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => {
      app.kill();
      reject(Error("Desktop scenario timeout"));
    }, 120000);
  });
  let page!: Page;
  const native = (action: string) =>
    execFileSync(
      pwsh ?? "powershell.exe",
      ["-NoProfile", "-File", "tests/window.ps1", String(app.pid), action],
      { windowsHide: true, timeout: 12000 },
    );
  const grid = () =>
    page.evaluate(() => {
      const rows = [...document.querySelectorAll(".xterm-rows>div")];
      const lines = rows.map((row) =>
        row.textContent.replaceAll("\u00a0", " ").trimEnd(),
      );
      const cursor = document.querySelector(".xterm-cursor");
      return {
        lines,
        cursor: cursor?.parentElement?.textContent.trimEnd(),
        column:
          cursor?.parentElement &&
          Array.from(cursor.parentElement.children)
            .slice(0, Array.from(cursor.parentElement.children).indexOf(cursor))
            .map((e) => e.textContent)
            .join("").length,
        focus: document.activeElement?.className,
      };
    });
  const prompt = async () =>
    until("focused prompt and cursor", async () => {
      const g = await grid();
      return (
        g.cursor === "CNP>" &&
        g.column === 4 &&
        g.focus!.includes("xterm-helper") &&
        g.lines.filter(Boolean).at(-1) === "CNP>" &&
        g
      );
    });
  async function connect() {
    const url = "http://127.0.0.1:" + port;
    await until("WebView2 debugger", async () => {
      if (!alive(app.pid!)) throw Error("runtime exited " + app.exitCode);
      return fetch(url + "/json/list")
        .then((r) => r.json())
        .then((list) =>
          list.some((t: { url: string }) => t.url.includes("tauri.localhost")),
        )
        .catch(() => false);
    });
    // CDP can expose the page before WebView2 finishes initialization.
    // Include this stabilization time in the startup upper bound.
    await delay(650);
    const browser = await chromium.connectOverCDP(url, { timeout: 8000 });

    page = await until("app page", () =>
      browser
        .contexts()
        .flatMap((c) => c.pages())
        .find((p) => p.url().includes("tauri.localhost")),
    );
    assert(page);
    page.setDefaultTimeout(8000);
    page.on("pageerror", (e) => console.error(e.message));
  }
  async function send(command: string) {
    await page.keyboard.type(command);
    await page.keyboard.press("Enter");
  }
  async function close() {
    fs.rmSync(file("destroyed"), { force: true });
    native("close");
    await until(
      "destroyed webview",
      () => fs.existsSync(file("destroyed")) && page.isClosed(),
    );
    assert(alive(app.pid!));
  }
  async function open() {
    const second = launch();
    assert.equal((await once(second, "exit"))[0], 0);
    await connect();
  }
  const capture = (name: string) =>
    page.screenshot({ path: join(evidence, name + ".png") });
  const token = randomBytes(5).toString("hex");
  const identity = async (marker: string) => {
    await send("echo " + marker + "&node p.cjs");
    const result = await until("shell identity " + marker, async () =>
      freshIdentity((await grid()).lines, marker),
    );
    const [, pid, value, size] = result.match(
      /^PID=(\d+) TOKEN=(\w+) SIZE=(\d+x\d+)$/,
    )!;
    assert.equal(value, token);
    console.log(result);
    await prompt();
    return { pid: Number(pid), size };
  };
  async function checkLatency() {
    console.log("Connected to startup page");
    await prompt();
    const startup = Math.round(performance.now() - started);
    console.log("Focused prompt observed", startup);
    const { measureKeys } = await import("./latency.ts");
    const samples = await measureKeys(page);
    const ordered = [...samples].sort((a, b) => a - b);
    const metrics = {
      cpu: (await import("node:os")).cpus()[0].model,
      startupMs: startup,
      keyToDomMs: samples,
      p95Ms: ordered[Math.ceil(samples.length * 0.95) - 1],
    };
    fs.writeFileSync(
      join(evidence, "latency.json"),
      JSON.stringify(metrics, null, 2) + "\n",
    );
    console.log(
      "Fresh cmd startup and key-to-DOM p95 (ms)",
      startup,
      metrics.p95Ms,
    );
  }
  async function checkAlternate() {
    await prompt();
    fs.copyFileSync("tests/fullscreen.cjs", file("fullscreen.cjs"));
    await send("cls");
    await send("echo PRIMARY");
    await until("primary buffer", async () =>
      (await grid()).lines.includes("PRIMARY"),
    );
    await send("node fullscreen.cjs");
    const screen = () =>
      until("alternate screen cursor", async () => {
        const g = await grid();
        return (
          g.lines[2] === "    CANOPY EDITOR" &&
          g.cursor === "    CANOPY EDITOR" &&
          g.column === 17 &&
          !g.lines.includes("PRIMARY") &&
          g
        );
      });
    const before = await screen();
    await close();
    await open();
    assert.deepEqual(await screen(), before);
    await capture("alternate");
    await page.keyboard.press("q");
    const restored = await prompt();
    assert(restored.lines.includes("PRIMARY"));
    assert(
      !restored.lines.some((line: string) => line.includes("CANOPY EDITOR")),
    );
    console.log(
      "Reattached alternate grid, cursor and primary screen restored",
    );
  }
  async function checkPowerShell() {
    const focused = async () => {
      const g = await grid();
      // A custom prompt or a wrapped path can put the cursor on any line.
      // Command output below proves readiness independently of prompt text.
      return g.focus!.includes("xterm-helper") && g.cursor !== undefined;
    };
    // A fresh xterm can have focus and a cursor before the shell is ready.
    // Prove evaluation with a value that never appears in the typed command.
    await until("PowerShell prompt content", async () =>
      shellReady(await grid()),
    );
    await send("123456+789");
    await until("PowerShell expression result", async () =>
      (await grid()).lines.includes("124245"),
    );
    await send(
      '"HOME=$PID PS=$($PSVersionTable.PSVersion.Major) EQ=$($PWD.Path -eq $HOME)"',
    );
    const { pid, major } = await until("PowerShell in home", async () =>
      homeResult((await grid()).lines),
    );
    owned.push(pid);
    assert(pwsh ? major >= 7 : major === 5);
    assert(alive(pid));
    console.log("Build directory launch, home verified", { pid, major });

    // List a known fixture without exposing the user's home directory contents.
    await send("ls -Name -LiteralPath $env:CANOPY_TEST -Filter p.cjs");
    await until("ls fixture", async () =>
      (await grid()).lines.includes("p.cjs"),
    );
    await send('clear; "CLEARED=$PID"');
    await until("clear removed listing and restored prompt", async () => {
      const { lines } = await grid();
      return (
        lines.includes("CLEARED=" + pid) &&
        !lines.includes("p.cjs") &&
        (await focused())
      );
    });
    // Submit the change and its receipt together. Never change directory on
    // reattachment, since that would conceal a lost working directory.
    await send(
      'Set-Location -LiteralPath $env:CANOPY_TEST; "BEFORE=$PID OK=$? EQ=$($PWD.Path -eq $env:CANOPY_TEST)"',
    );
    const checkLocation = (stage: string) =>
      until(
        stage + " changed directory",
        async () =>
          locationResult((await grid()).lines, stage, pid) && (await focused()),
      );
    await checkLocation("BEFORE");
    await close();
    assert(alive(pid));
    await open();
    await checkLocation("BEFORE");
    await send('"AFTER=$PID EQ=$($PWD.Path -eq $env:CANOPY_TEST)"');
    await checkLocation("AFTER");
    console.log(
      "ls, clear and reattached PowerShell PID and changed directory verified",
      pid,
    );
  }
  async function checkScale() {
    const checkLive = async () => {
      await prompt();
      assert.equal(await page.evaluate(() => window.devicePixelRatio), scale);
      await page
        .getByRole("status")
        .filter({ hasText: /^Live$/ })
        .waitFor();
      await page.getByRole("button", { name: "Quit" }).waitFor();
    };
    await checkLive();
    await close();
    await open();
    await checkLive();
    await page.keyboard.press("Control+Shift+Q");
    await until("keyboard focus on Quit", () =>
      page
        .getByRole("button", { name: "Quit" })
        .evaluate((button) => document.activeElement === button),
    );
    await page.keyboard.press("Escape");
    await prompt();

    // Render synthetic output through the real shell and ConPTY. Clear the
    // startup banner and any paths before capturing the entire client area.
    const color = (code: number, text: string) => `\x1b[${code}m${text}\x1b[0m`;
    const lines = [
      "┌──────────────────────────────────────┐",
      "│ Canopy    /    terminal rendering    │",
      "└──────────────────────────────────────┘",
      color(36, "@@ -18,2 +18,2 @@ src/theme.ts"),
      color(31, '-  cursor: "bar",'),
      color(32, '+  cursor: "block",'),
      '   family: "Consolas",',
      "",
      ...Array.from(
        { length: 10 },
        (_, i) =>
          `09:42:1${i}  ${i === 4 ? color(33, "WARN") : color(34, "INFO")}  frame=${100 + i}  cells=${1024 + i * 32}  paint=${i + 1}ms`,
      ),
    ];
    fs.writeFileSync(
      file("preview.cjs"),
      `console.log(${JSON.stringify(lines.join("\n"))});`,
    );
    // The command, output, blank separator and prompt must be visible together.
    // The work area may clamp the reopened window below this at 150% DPI.
    const required = lines.length + 3;
    if ((await grid()).lines.length < required) {
      native("resize");
      await until(
        "preview fits",
        async () => (await grid()).lines.length >= required,
      );
      await checkLive();
    }
    await send("cls");
    await send("node preview.cjs");
    await until("final log", async () =>
      (await grid()).lines.some((line) => line.endsWith("paint=10ms")),
    );
    const g = await prompt();
    assert.deepEqual(g.lines.filter(Boolean), [
      "CNP>node preview.cjs",
      ...lines
        .filter(Boolean)
        .map((line) => line.replaceAll(/\x1b\[\d+m/g, "")),
      "CNP>",
    ]);
    const percent = scale! * 100;
    await capture("scale-" + percent);
    native("capture" + percent);
    console.log(
      "Live, Quit, keyboard focus and preview verified at DPR",
      scale,
    );
  }
  async function checkCmd() {
    await prompt();
    await send("cls");
    await send("set CNP_TOKEN=" + token);
    const first = await identity("INITIAL");
    owned.push(first.pid);
    console.log("Explicit cmd and spaced cwd verified by relative probe");
    native("resize");
    await delay(500);
    const resized = await identity("RESIZED");
    assert.notEqual(first.size, resized.size);
    assert.equal(first.pid, resized.pid);
    // Keep all three cycles visible even on a 27-row grid.
    await send("cls&echo START-" + token);
    await until("unique start", async () =>
      (await grid()).lines.includes("START-" + token),
    );
    const expected = ["START-" + token];
    for (let i = 1; i <= 3; i++) {
      if (mode === "negative") {
        await capture("negative-before");
        await close();
        process.kill(first.pid);
        await until(
          "runtime observed exit",
          () => fs.existsSync(file("ended")) && !alive(first.pid),
        );
        await open();
        await page.getByText("Session ended", { exact: true }).waitFor();
        assert(!(await grid()).lines.some(Boolean));
        await capture("negative-after");
        console.log("Session ended, grid empty");
        break;
      }
      await send("node p.cjs " + i);
      const helper = await until(
        "foreground helper",
        () =>
          fs.existsSync(file("ready" + i)) &&
          Number(fs.readFileSync(file("ready" + i))),
      );
      owned.push(helper);
      assert(alive(helper));
      await capture("before-" + i);
      await close();
      assert(alive(helper));
      fs.writeFileSync(file("go" + i), "");
      await until(
        "detached final marker and helper exit",
        () => fs.existsSync(file("DETACHED-" + i + "-3")) && !alive(helper),
      );
      console.log(
        "destroyed, helper",
        helper,
        "exited, runtime received cycle",
        i,
      );
      await open();
      const g = await prompt();
      for (let n = 1; n <= 3; n++) expected.push("DETACHED-" + i + "-" + n);
      assert.deepEqual(
        g.lines.filter((l) => /^(START-|DETACHED-)/.test(l)),
        expected,
      );
      await capture("after-" + i);
      assert.equal((await identity("FRESH-" + i)).pid, first.pid);
      console.log("ordered once, cursor and fresh command passed", i);
    }
  }
  async function exercise() {
    await connect();
    if (provider) {
      if (mode === "codex") prepareProvider(dir);
      const context = { page, grid, prompt, send, until, dir };
      if (mode === "codex") {
        const { probeProvider } = await import("./provider-probe.ts");
        console.log("Codex probe", await probeProvider(context));
      } else {
        const { probeMissing } = await import("./provider-missing.ts");
        console.log("Missing provider probe", await probeMissing(context));
      }
    } else if (defaults) await checkPowerShell();
    else if (mode === "latency") await checkLatency();
    else if (mode === "alternate") await checkAlternate();
    else if (mode === "parity") {
      const { parity } = await import("./parity.ts");
      await parity({ page, grid, prompt, send, until, capture, dir, evidence });
    } else if (mode === "interactions") {
      const { interactions } = await import("./interactions.ts");
      await interactions({
        page,
        grid,
        prompt,
        send,
        until,
        native,
        capture,
        dir,
      });
      await close();
      await open();
      const restored = await prompt();
      assert(restored.lines.includes("Record 300"));
      assert(!restored.lines.includes("Record 123"));
      await page.keyboard.press("Control+Shift+f");
      const find = page.getByLabel("Find terminal", { exact: true });
      await find.fill("Record 123");
      await until("restored searchable scrollback", async () =>
        (await grid()).lines.includes("Record 123"),
      );
      await capture("scrollback-reopened");
      const count = page.locator(".terminal-find [aria-live=polite]");
      const wrapped = "HistoryWrap".repeat(32);
      await find.fill(wrapped);
      await until(
        "soft wraps searchable after remount",
        async () =>
          (await count.innerText()) === "1 of 1" &&
          (await page.locator(".terminal-match.current").count()) > 1,
      );
      await capture("scrollback-wrapped");
      await page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", {
          value: {
            writeText: async (text: string) => {
              window.copied = text;
            },
          },
        });
        window.addEventListener(
          "copy",
          (event) => event.preventDefault(),
          true,
        );
      });
      await page.keyboard.press("Escape");
      await page.keyboard.press("Control+Shift+c");
      await until("restored copy contains no inserted newlines", () =>
        page.evaluate((text) => window.copied === text, wrapped),
      );
      await page.keyboard.press("Control+Shift+f");
      await find.fill(wrapped + "Hard break");
      await until(
        "hard break separates matches",
        async () => (await count.innerText()) === "No matches",
      );
      await page.keyboard.press("Escape");
      await send("echo HISTORY-LIVE");
      await until("input after history search", async () =>
        (await grid()).lines.includes("HISTORY-LIVE"),
      );
      await prompt();
      console.log("Reattached scrollback search and fresh input passed");
    } else if (scale) await checkScale();
    else await checkCmd();
    if (mode === "negative") {
      // The only shell has ended, so Quit does not ask.
      const quit = page.getByRole("button", { name: "Quit" });
      await page.keyboard.press("Control+Shift+Q");
      assert(
        await quit.evaluate((button) => document.activeElement === button),
      );
      await page.keyboard.press("Enter");
    } else await quitCanopy(page);
    await until("owned processes gone", () =>
      owned.every((pid) => !alive(pid!)),
    );
    console.log("clean", owned);
  }
  try {
    await Promise.race([exercise(), deadline]);
  } catch (e) {
    if (mode === "codex" && page && !page.isClosed()) {
      const { lines } = await grid();
      const states = [
        "error",
        "failed",
        "sign in",
        "trust",
        "welcome",
        "sandbox",
        "OpenAI Codex",
        "update",
        "›",
        "Ctrl",
        "CNP>",
      ];
      console.error(
        "Provider screen indicators",
        states.filter((word) =>
          lines.some((line) => line.toLowerCase().includes(word.toLowerCase())),
        ),
      );
    }
    if (!defaults && !provider && page && !page.isClosed()) {
      console.error(await grid(), await page.locator("footer").allInnerTexts());
      await capture("failure");
    }
    throw e;
  } finally {
    clearTimeout(timeout);
    if (alive(app.pid!)) app.kill();
    await delay(400);
    fs.rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 200,
    });
  }
}
try {
  if (process.argv[2] === "--focused") {
    for (const mode of process.argv.slice(3)) {
      if (mode === "presentation") {
        await scenario(mode, 1);
        await scenario(mode, 1.5);
        continue;
      }
      assert(
        [
          "default",
          "live",
          "negative",
          "latency",
          "alternate",
          "parity",
          "interactions",
          "codex",
          "missing",
        ].includes(mode),
      );
      await scenario(mode);
    }
    process.exit(0);
  }
  invalidLaunch("--cwd", "canopy-absent-directory");
  invalidLaunch("--shell", "canopy-absent.exe");
  await scenario("latency");
  await scenario("alternate");
  await scenario("interactions");
  await scenario("parity");
  await scenario("missing");
  if (process.env.CANOPY_CODEX_EXE) await scenario("codex");
  await scenario("default");
  await scenario("live");
  await scenario("negative");
  await scenario("presentation", 1);
  await scenario("presentation", 1.5);
  process.exit(0);
} catch (e) {
  console.error(e);
  process.exit(1);
}
