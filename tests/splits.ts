import type { ChildProcess } from "node:child_process";
import type { Browser, Page } from "playwright-core";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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
  const profile = await createProfile(root, "splits");
  let app!: ChildProcess, browser!: Browser, page!: Page;

  async function connect() {
    const url = "http://127.0.0.1:" + profile.port;
    await until("WebView2", async () => {
      assert(alive(app.pid!), "runtime exited before connection");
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
    page.screenshot({ path: join(evidence, "splits-" + name + ".png") });
  const shells: { id: number; token: string; probes: number; pid?: number }[] =
    [1, 2, 3].map((id) => ({ id, token: nonce(), probes: 0 }));
  const focus: number[] = [];

  async function prompt(id: number) {
    await page
      .waitForFunction((id: number) => {
        const pane = document.querySelector(
          `[data-pane="${id}"][data-focused="true"]`,
        );
        return (
          pane?.querySelector(".xterm-helper-textarea:focus") &&
          pane
            .querySelector(".xterm-cursor")
            ?.parentElement?.textContent.trimEnd() === "CNP>"
        );
      }, id)
      .catch(async (error) => {
        console.error(
          "Expected prompt",
          id,
          await page.evaluate(() =>
            Array.from(document.querySelectorAll("[data-pane]"), (pane) => ({
              pane: (pane as HTMLElement).dataset.pane,
              selected: (pane as HTMLElement).dataset.focused,
              focus: pane.contains(document.activeElement),
              cursor:
                pane
                  .querySelector(".xterm-cursor")
                  ?.parentElement?.textContent.trimEnd() === "CNP>",
              promptRows: Array.from(
                pane.querySelectorAll(".xterm-rows>div"),
              ).filter((line) => line.textContent.trimEnd() === "CNP>").length,
            })),
          ),
        );
        await capture("missing-prompt");
        throw error;
      });
    assert.equal(
      await page.locator("[data-focused=true][data-pane]").count(),
      1,
    );
    assert.equal(await page.locator("footer").count(), 1);
    focus.push(id);
  }

  async function menu(id: number, name: string) {
    await screen(id).click({ button: "right" });
    await page.getByRole("menuitem", { name, exact: true }).click();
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
    const size = await until("shell " + id + " response", async () => {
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
      const [pid, cols, rows] = match.slice(1).map(Number);
      assert(alive(pid));
      if (shell.probes) assert.equal(pid, shell.pid);
      shell.pid = pid;
      shell.probes++;
      return { cols, rows };
    });
    await prompt(id);
    return size;
  }

  async function layout() {
    return Promise.all(shells.map(({ id }) => pane(id).boundingBox()));
  }

  async function drag(axis: string, destination: number) {
    const bars = page.getByRole("separator", { name: /^Resize split/ });
    assert.equal(await bars.count(), 2);
    const bounds = await Promise.all(
      [0, 1].map((i) => bars.nth(i).boundingBox()),
    );
    const bar = (bounds as NonNullable<(typeof bounds)[number]>[]).find(
      ({ width, height }: NonNullable<(typeof bounds)[number]>) =>
        axis === "x" ? height > width : width > height,
    );
    const x = bar!.x + bar!.width / 2,
      y = bar!.y + bar!.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(
      axis === "x" ? destination : x,
      axis === "y" ? destination : y,
      { steps: 8 },
    );
    await page.mouse.up();
    // Wait for stable layout without moving focus.
    await screen(3).click({ trial: true });
  }

  try {
    app = spawn(exe, ["--shell", "cmd.exe", "--cwd", profile.cwd], {
      cwd: dirname(exe),
      env: profile.env,
      windowsHide: true,
      stdio: "ignore",
    });
    await once(app, "spawn");
    await connect();
    await probe(1);
    await page.keyboard.press("Control+Shift+d");
    await probe(2);
    await menu(2, "Split down");
    const initialSize = await probe(3);
    assert.equal(new Set([app.pid, ...shells.map((s) => s.pid)]).size, 4);
    const initial = await layout();
    const [left, top, bottom] = initial;
    assert(left!.x + left!.width <= top!.x && top!.x === bottom!.x);
    assert(top!.y + top!.height <= bottom!.y && left!.height > top!.height);
    await capture("nested");

    await page.keyboard.press("Alt+ArrowUp");
    await prompt(2);
    await page.keyboard.press("Alt+ArrowDown");
    await prompt(3);
    await page.keyboard.press("Alt+ArrowLeft");
    await probe(1);
    await screen(2).click();
    await probe(2);

    await drag("x", left!.x + 5);
    await drag("y", top!.y + 5);
    const minimum = await layout();
    assert(Math.abs(minimum[0]!.width - 160) <= 1);
    assert(Math.abs(minimum[1]!.height - 100) <= 1);
    await drag("x", top!.x - 68);
    await drag("y", bottom!.y - 68);
    const resized = await layout();
    assert(resized[2]!.width > bottom!.width + 40);
    assert(resized[2]!.height > bottom!.height + 40);
    await screen(3).click();
    const resizedSize = await probe(3);
    assert(
      resizedSize.cols > initialSize.cols &&
        resizedSize.rows > initialSize.rows,
    );
    await capture("resized");

    for (const keyboard of [true, false, true]) {
      if (keyboard) await page.keyboard.press("Control+Shift+z");
      else await menu(3, "Zoom pane");
      await pane(1).waitFor({ state: "detached" });
      assert.equal(await page.locator(".xterm").count(), 1);
      await page.keyboard.press("Control+Shift+b");
      const board = page.getByRole("dialog", { name: "Tasks" });
      await board.waitFor();
      await page.keyboard.press("Escape");
      await board.waitFor({ state: "hidden" });
      const zoomed = await probe(3);
      assert(zoomed.cols > resizedSize.cols && zoomed.rows > resizedSize.rows);
      if (!keyboard) await capture("zoomed");
      if (keyboard) await page.keyboard.press("Control+Shift+z");
      else await menu(3, "Restore panes");
      await screen(1).waitFor();
      await screen(2).waitFor();
      assert.deepEqual(await probe(3), resizedSize);
      assert.deepEqual(await layout(), resized);
    }
    await page.keyboard.press("Alt+ArrowUp");
    await probe(2);
    await screen(1).click();
    await probe(1);
    await capture("restored");
    await screen(2).click();
    await prompt(2);
    await send("node p.cjs zoom");
    const ready = join(profile.cwd, "readyzoom");
    await until("waiting child", () => fs.existsSync(ready));
    await screen(3).click();
    await prompt(3);
    await page.keyboard.press("Control+Shift+z");
    await pane(2).waitFor({ state: "detached" });
    fs.writeFileSync(join(profile.cwd, "gozoom"), "");
    await page.getByRole("button", { name: /^Done: / }).click();
    await prompt(2);
    assert.match(
      (await pane(2).locator(".xterm-rows").textContent())!,
      /DETACHED-zoom-3/,
    );
    assert.deepEqual(await layout(), resized);
    await quitCanopy(page);
    await until(
      "Quit cleanup",
      () => app.exitCode !== null && shells.every((s) => !alive(s.pid)),
    );
    assert.equal(app.exitCode, 0);
    return {
      runtime: app.pid,
      shells,
      focus,
      initial,
      minimum,
      resized,
      initialSize,
      resizedSize,
      zoomCycles: 3,
      zoomActivityJump: 2,
      shutdown: true,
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
const root = fs.mkdtempSync(join(tmpdir(), "canopy-splits-"));
try {
  const result = await exercise(root);
  fs.writeFileSync(
    join(evidence, "splits.json"),
    JSON.stringify(result, null, 2) + "\n",
  );
  console.log("Nested splits passed", result);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
