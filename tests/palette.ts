import type { ChildProcess } from "node:child_process";
import type { Browser, Locator, Page } from "playwright-core";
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
  const prefix = "palette-" + scale * 100;
  const profile = await createProfile(root, prefix);
  profile.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS +=
    " --force-device-scale-factor=" + scale;
  const url = "http://127.0.0.1:" + profile.port + "/json/list";
  const runtimes: number[] = [],
    captures: string[] = [];
  let app!: ChildProcess, browser!: Browser, page!: Page, shell: number;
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
    runtimes.push(app.pid!);
    await until("WebView2", async () => {
      assert(alive(app.pid!), "runtime exited before connection");
      return (await targets())?.some((t: { url: string }) =>
        t.url.includes("tauri.localhost"),
      );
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

  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const dialog = (name: string) =>
    page.getByRole("dialog", { name, exact: true });
  const key = (value: string) => page.keyboard.press(value);
  const board = () => dialog("Tasks");
  const step = (title: string) => button(title + ", not started");
  const hidden = (locator: Locator) => locator.waitFor({ state: "hidden" });

  async function quit() {
    await quitCanopy(page);
    await until("Quit cleanup", () => app.exitCode !== null && !alive(shell));
    assert.equal(app.exitCode, 0);
    await browser.close();
    await until("WebView2 shutdown", async () => (await targets()) === null);
  }

  async function checkSessions(ended: boolean) {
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

  async function probe(marker: string) {
    try {
      await page.waitForFunction(() => {
        const pane = document.querySelector(
          '[data-pane="1"][data-focused=true]',
        );
        return (
          pane?.querySelector(".xterm-helper-textarea:focus") &&
          pane
            .querySelector(".xterm-cursor")
            ?.parentElement?.textContent.trimEnd() === "CNP>"
        );
      });
    } catch (error) {
      if ((error as Error).name !== "TimeoutError") throw error;
      const state = await page
        .evaluate(() => {
          const pane = document.querySelector('[data-pane="1"]');
          const cursor = pane?.querySelector(".xterm-cursor");
          const active = document.activeElement;
          return {
            documentFocused: document.hasFocus(),
            visibility: document.visibilityState,
            textareaFocused: !!pane?.querySelector(
              ".xterm-helper-textarea:focus",
            ),
            activeTag: active?.tagName,
            activeClass: active?.getAttribute("class"),
            paneFocused: pane?.matches("[data-focused=true]") ?? false,
            cursorPresent: !!cursor,
            promptMatches:
              cursor?.parentElement?.textContent.trimEnd() === "CNP>",
            status: (
              document.querySelector("footer [role=status]") as HTMLElement
            )?.dataset.state,
            viewport: [innerWidth, innerHeight],
            paneSize: pane && [pane.clientWidth, pane.clientHeight],
            devicePixelRatio,
          };
        })
        .catch(() => ({ unavailable: true }));
      throw new Error(
        `Prompt timeout ${JSON.stringify({ marker, scale, ...state })}`,
        { cause: error },
      );
    }
    await page.keyboard.type("set CNP_TOKEN=" + marker);
    await key("Enter");
    await page.keyboard.type("node p.cjs");
    await key("Enter");
    const pid = await until("live prompt " + marker, async () => {
      const grid = (await page.locator(".xterm-rows").textContent())!.replace(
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

  async function capture(name: string) {
    // A task shows its folder. The capture covers it there, and a path in any
    // other place fails.
    const folders = page.locator(
      '.task-board dt:text-is("Folder") + dd, .task-board input[name="cwd"]',
    );
    const visible = await folders.evaluateAll((shown) =>
      shown
        .filter((el) => el.checkVisibility())
        .reduce(
          (text: string, el) =>
            text.replace(
              (el as HTMLInputElement).value ?? (el as HTMLElement).innerText,
              () => "",
            ),
          [
            // The text of the page has the folders in the closed list, which
            // no one sees.
            Array.from(
              document.querySelectorAll(".folder-list select"),
              (list) => (list as HTMLElement).innerText,
            ).reduce(
              (text, list) => text.replace(list, () => ""),
              document.body.innerText,
            ),
            ...Array.from(
              document.querySelectorAll("input, textarea"),
              (el) => (el as HTMLInputElement).value,
            ),
          ].join(" "),
        )
        .toLowerCase()
        .replace(/\s/g, ""),
    );
    assert(!/[a-z]:[\\/]/i.test(visible), "Drive path");
    for (const path of [
      tmpdir(),
      process.env.USERPROFILE,
      profile.cwd,
      profile.dir,
    ])
      assert(
        !visible.includes(path!.toLowerCase().replace(/\s/g, "")),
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
    await page.screenshot({
      path: join(evidence, file),
      mask: [folders],
      maskColor: "#555964",
    });
    captures.push(file);
  }

  const titles = [
    "Audit compatibility across archived API revisions and document migration risks for existing mobile clients before the next rollout",
    "Check pagination under load",
    "Review application logs",
    "Compare network traces",
    "Verify schema migration",
    "Summarize test results",
    "Review deployment plan",
    "Document rollback steps",
    "Update release notes",
    "Verify offline recovery",
    "Inspect pending approvals",
    "Test date formatting",
  ];
  const colors: unknown[] = [];
  async function prompt(name: string) {
    const pair = await page.locator(".xterm-rows").evaluate((rows) => {
      let surface: Element | null = rows;
      while (
        surface &&
        getComputedStyle(surface).backgroundColor === "rgba(0, 0, 0, 0)"
      )
        surface = surface.parentElement;
      return [
        getComputedStyle(rows).color,
        getComputedStyle(surface!).backgroundColor,
      ];
    });
    const [fg, bg] = pair.map((rgb) => {
      const [r, g, b] = rgb
        .match(/\d+/g)!
        .map(Number)
        .map((n: number) => {
          const c = n / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    });
    assert.equal(bg > fg, name === "light");
    assert((Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05) >= 4.5);
    colors.push(pair);
    await capture(name + "-prompt");
  }

  // The theme is in Settings. The choice has the keyboard when the capture
  // is taken, so the capture shows its focus ring.
  async function toggle(light: boolean) {
    await button("Settings").click();
    const settings = dialog("Settings");
    const was = settings.getByRole("radio", {
      name: light ? "Dark" : "Light",
      exact: true,
    });
    const next = settings.getByRole("radio", {
      name: light ? "Light" : "Dark",
      exact: true,
    });
    await was.waitFor();
    assert.equal(await was.isChecked(), true);
    await was.focus();
    await key(light ? "ArrowRight" : "ArrowLeft");
    assert.equal(await next.isChecked(), true);
    await capture((light ? "light" : "dark") + "-focus");
    await key("Escape");
    await hidden(settings);
  }

  async function openBoard(count: number) {
    await key("Control+Shift+b");
    await board().waitFor();
    if (count) await step(titles[count - 1]).waitFor();
    else await board().getByText("No tasks in Canopy yet").waitFor();
  }
  async function closeBoard() {
    // The panel of the last task that was open closes before the page.
    const panel = button("Close task");
    if (await panel.isVisible()) await panel.click();
    await key("Escape");
    await hidden(board());
  }
  const form = () =>
    page.getByRole("complementary", { name: "New task", exact: true });
  async function draft(title: string, text: string) {
    await button("New task").click();
    await form().getByLabel("Name", { exact: true }).fill(title);
    await form().getByLabel("Folder").fill(profile.cwd);
    await form().getByLabel("Which command should run?").fill(text);
    await button("Save task").click();
  }
  async function dense(name: string) {
    await step(titles[0]).focus();
    assert.equal(await board().locator("[data-task]").count(), titles.length);
    await capture(name + "-dense");
    await draft("Review the export", "   ");
    await form().getByText("Enter a command.", { exact: true }).waitFor();
    await capture(name + "-error");
    await button("Cancel").click();
    await button("Discard").click();
    await hidden(form());
    await closeBoard();
  }
  try {
    await launch();
    shell = await probe("before");
    const initial = await page
      .locator(".xterm-helper-textarea")
      .elementHandle();
    const preserved = async () =>
      assert(
        await initial.evaluate(
          (el) => el.isConnected && document.activeElement === el,
        ),
      );
    await prompt("dark");
    await openBoard(0);
    await capture("dark-empty");
    await closeBoard();
    await toggle(true);
    assert.equal(await probe("light"), shell);
    await preserved();
    await prompt("light");
    await openBoard(0);
    await capture("light-empty");
    for (const title of titles) {
      await draft(title, title + ".");
      await step(title).waitFor();
    }
    await dense("light");
    await toggle(false);
    assert.equal(await probe("after"), shell);
    await preserved();
    await prompt("restored");
    assert.deepEqual(colors[2], colors[0]);
    await openBoard(titles.length);
    await dense("dark");
    await checkSessions(false);
    await quit();
    return {
      scale,
      runtimes,
      shell,
      captures,
      colors,
      drafts: titles.length,
      focusAndPidRestored: true,
      quit: true,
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
const root = fs.mkdtempSync(join(tmpdir(), "canopy-palette-"));
try {
  const results = [];
  for (const scale of [1, 1.5]) results.push(await exercise(root, scale));
  fs.writeFileSync(
    join(evidence, "palette.json"),
    JSON.stringify(results, null, 2) + "\n",
  );
  console.log("Palette passed", results);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
