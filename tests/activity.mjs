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
  const percent = scale * 100;
  const profile = await createProfile(root, "activity-" + percent);
  profile.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS +=
    " --force-device-scale-factor=" + scale;
  const pids = [];
  let app, browser;
  try {
    app = spawn(exe, ["--shell", "cmd.exe", "--cwd", profile.cwd], {
      cwd: dirname(exe),
      env: profile.env,
      windowsHide: true,
      stdio: "ignore",
    });
    await once(app, "spawn");
    const url = "http://127.0.0.1:" + profile.port;
    await until("WebView2", async () => {
      assert(alive(app.pid), "runtime exited before connection");
      return fetch(url + "/json/list", { signal: AbortSignal.timeout(1500) })
        .then((response) => response.json())
        .then((targets) =>
          targets.some((t) => t.url.includes("tauri.localhost")),
        )
        .catch(() => false);
    });
    await delay(650);
    browser = await chromium.connectOverCDP(url, { timeout: 8000 });
    const page = await until("page", () =>
      browser
        .contexts()
        .flatMap((context) => context.pages())
        .find((p) => p.url().includes("tauri.localhost")),
    );
    page.setDefaultTimeout(10000);
    await page.bringToFront();
    await page.emulateMedia({ reducedMotion: "reduce" });
    const display = await page.evaluate(() => ({
      scale: devicePixelRatio,
      width: innerWidth,
      height: innerHeight,
      reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
    }));
    assert.equal(display.scale, scale);
    assert(display.reducedMotion);

    const button = (name) => page.getByRole("button", { name, exact: true });
    const terminal = (id) => button("Terminal " + id);
    const dialog = page.getByRole("dialog");
    const nav = page.getByRole("navigation");
    const flagged = nav.locator('button[aria-description*="New output"]');
    const badge = terminal(1).getByText("New", { exact: true });
    async function capture(name) {
      const visible = (await page.locator("body").innerText()).replace(
        /\s/g,
        "",
      );
      assert(!/[a-z]:[\\/]/i.test(visible), "Visible fixture path");
      assert(
        await page.evaluate(() => {
          const sidebar = document.querySelector("nav");
          return (
            sidebar.scrollWidth <= sidebar.clientWidth + 1 &&
            document.documentElement.scrollWidth <= innerWidth + 1 &&
            !document
              .getAnimations()
              .some((animation) =>
                animation.effect?.target?.closest("nav, dialog"),
              )
          );
        }),
        "Sidebar or dialog overflow or motion",
      );
      await page.screenshot({
        path: join(evidence, "activity-" + percent + "-" + name + ".png"),
      });
    }
    async function prompt(id) {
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
    }
    async function send(command) {
      await page.keyboard.type(command);
      await page.keyboard.press("Enter");
    }
    async function probe(id) {
      await prompt(id);
      await send("set CNP_TOKEN=activity" + id);
      await send("node p.cjs");
      const rows = page.locator(`[data-pane="${id}"] .xterm-rows`);
      const pattern = new RegExp(
        "PID=(\\d+)TOKEN=activity" + id + "SIZE=\\d+x\\d+CNP>",
      );
      const pid = await until("Terminal " + id, async () => {
        const grid = (await rows.textContent()).replace(/\s/g, "");
        return Number(pattern.exec(grid)?.[1]);
      });
      assert(alive(pid));
      pids.push(pid);
      await prompt(id);
    }
    async function addProject(name, path) {
      await button("New project…").click();
      await dialog.getByRole("textbox", { name: "Project name" }).fill(name);
      if (path)
        await dialog
          .getByRole("textbox", { name: "Repository folders" })
          .fill(path);
      await button("Create project").click();
      await dialog.waitFor({ state: "hidden" });
      await nav.getByRole("heading", { name, exact: true }).waitFor();
    }

    await probe(1);
    if (
      (await button("Toggle sidebar").getAttribute("aria-expanded")) === "false"
    )
      await button("Toggle sidebar").click();
    const name = "Public services and infrastructure development workspace";
    const folder =
      "public-services-infrastructure-worktree-integration-preview";
    const path = join(profile.cwd, folder);
    fs.mkdirSync(path);
    await addProject(name, path);
    await addProject("Backlog", "");
    await nav.getByText("No folders", { exact: true }).scrollIntoViewIfNeeded();
    await button("Open " + folder).waitFor();
    assert.equal(
      await nav.getByRole("button", { name: /^Terminal \d+$/ }).count(),
      1,
    );
    await capture("projects");

    await terminal(1).click();
    await prompt(1);
    await send("node p.cjs activity");
    const ready = join(profile.cwd, "readyactivity");
    const helper = await until(
      "waiting offline child",
      () => fs.existsSync(ready) && Number(fs.readFileSync(ready, "utf8")),
    );
    for (let id = 2; id <= 20; id++) {
      await button("New terminal").click();
      await probe(id);
    }
    assert.equal(new Set(pids).size, 20);
    assert(pids.every(alive) && alive(helper));
    assert.equal(
      await nav.getByRole("button", { name: /^Terminal \d+$/ }).count(),
      20,
    );
    assert.equal(await terminal(20).getAttribute("aria-current"), "true");
    if (scale === 1.5)
      await nav.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await delay(1500);
    assert.equal(await flagged.count(), 0);
    assert.equal(await nav.getByText("New", { exact: true }).count(), 0);
    assert.equal(await page.locator('[data-pane="1"]').count(), 0);
    const start = Date.now();
    fs.writeFileSync(join(profile.cwd, "goactivity"), "");
    await until("background activity", async () =>
      (await terminal(1).getAttribute("aria-description"))?.includes(
        "New output",
      ),
    );
    await badge.waitFor();
    const detectedMs = Date.now() - start;
    assert(alive(helper));
    assert.equal(
      await page.locator(".activity-announcement").textContent(),
      "New output in pane 1",
    );
    if (scale === 1.5) {
      assert((await badge.boundingBox()).y < 0);
      await capture("offscreen");
    }
    assert.equal(await flagged.count(), 1);
    assert.equal(await nav.getByText("New", { exact: true }).count(), 1);
    await badge.scrollIntoViewIfNeeded();
    assert(
      await badge.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(
          document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
        );
      }),
    );
    await prompt(20);
    assert(
      !(await page.locator(".xterm-rows").textContent()).includes("DETACHED-"),
    );
    await capture("unread");
    if (scale === 1.5) {
      await nav.evaluate((el) => (el.scrollTop = el.scrollHeight));
      await button("Show new output in pane 1").click();
    } else await terminal(1).click();
    await page
      .locator('[data-pane="1"] .xterm-helper-textarea:focus')
      .waitFor({ state: "attached" });
    await page
      .locator(".xterm-rows")
      .getByText("Waiting for reply")
      .first()
      .waitFor();
    assert(alive(helper));
    await send("continue");
    await prompt(1);
    assert.match(
      await page.locator(".xterm-rows").textContent(),
      /Reply received/,
    );
    await until(
      "cleared activity",
      async () =>
        !(await flagged.count()) && !(await badge.count()) && !alive(helper),
    );
    const markers = (await page.locator(".xterm-rows").textContent()).match(
      /DETACHED-activity-\d+/g,
    );
    assert.deepEqual(markers, [
      "DETACHED-activity-1",
      "DETACHED-activity-2",
      "DETACHED-activity-3",
    ]);
    await capture("read");

    for (const method of ["button", "keyboard"]) {
      if (method === "button") await button("Keyboard shortcuts").click();
      else await page.keyboard.press("Control+Shift+Slash");
      await dialog.waitFor();
      assert(
        await dialog.evaluate((el) => el.contains(document.activeElement)),
      );
      assert.match(await dialog.innerText(), /shortcut/i);
      if (method === "keyboard") await capture("shortcuts");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await prompt(1);
    }
    const shortcut = dialog.getByRole("combobox", {
      name: "Pane actions shortcut",
      exact: true,
    });
    const stored = () =>
      page.evaluate(() => localStorage.getItem("canopy.shortcuts.v1"));
    const menu = page.getByRole("menu", { name: "Pane actions", exact: true });
    async function checkMenuShortcut(letter, split) {
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await prompt(1);
      const actions = button("Pane actions");
      const chord = "Control+Shift+" + letter;
      assert.equal(await actions.getAttribute("aria-keyshortcuts"), chord);
      assert.equal(
        await actions.getAttribute("title"),
        `Pane actions (Ctrl+Shift+${letter})`,
      );
      await page.keyboard.press(chord);
      await menu.waitFor();
      for (const [name, key] of [
        ["Split right", split],
        ["Split down", "E"],
        ["Zoom pane", "Z"],
      ]) {
        const item = menu.getByRole("menuitem", { name, exact: true });
        assert.equal(
          await item.getAttribute("aria-keyshortcuts"),
          "Control+Shift+" + key,
        );
        assert.equal(await item.locator("kbd").textContent(), "Ctrl ⇧ " + key);
      }
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden" });
      await prompt(1);
    }

    await button("Keyboard shortcuts").click();
    assert.equal(await shortcut.inputValue(), "P");
    assert(await shortcut.locator('option[value="D"]').isDisabled());
    assert.equal(await stored(), null);
    await shortcut.selectOption("H");
    await dialog.getByLabel("Split right shortcut").selectOption("K");
    assert.equal(await shortcut.inputValue(), "H");
    assert.deepEqual(JSON.parse(await stored()), {
      new: "T",
      menu: "H",
      right: "K",
      down: "E",
      zoom: "Z",
    });
    await capture("remapped");
    await checkMenuShortcut("H", "K");
    await page.reload();
    await prompt(1);
    // The released shortcut must reach the terminal, where xterm decides
    // how to handle it. Unshifted Ctrl+K must still reach the shell as VT.
    await page.evaluate(() => {
      document.querySelector(".xterm-helper-textarea:focus").addEventListener(
        "keydown",
        (event) => {
          if (
            event.ctrlKey &&
            event.shiftKey &&
            event.key.toLowerCase() === "p"
          )
            window.releasedShortcut = true;
        },
        { capture: true, once: false },
      );
    });
    await page.keyboard.press("Control+Shift+p");
    assert.equal(await page.evaluate(() => window.releasedShortcut), true);
    assert.equal(await menu.count(), 0);
    fs.writeFileSync(
      join(profile.cwd, "keys.cjs"),
      'process.stdin.setRawMode(true);process.stdin.once("data",b=>{process.stdin.setRawMode(false);process.stdin.pause();console.log("Raw key "+b.toString("hex"))});console.log("Key probe ready")',
      { flag: "wx" },
    );
    await send("node keys.cjs");
    const rows = page.locator('[data-pane="1"] .xterm-rows');
    await rows.getByText("Key probe ready", { exact: true }).waitFor();
    await page.keyboard.press("Control+k");
    await rows.getByText("Raw key 0b", { exact: true }).waitFor();
    await prompt(1);

    await button("Keyboard shortcuts").click();
    assert.equal(await shortcut.inputValue(), "H");
    await button("Reset shortcuts").click();
    assert.equal(await shortcut.inputValue(), "P");
    assert.equal(await stored(), null);
    await checkMenuShortcut("P", "D");
    assert(pids.every(alive));
    await button("Quit").click();
    await until(
      "Quit cleanup",
      () => app.exitCode !== null && pids.every((pid) => !alive(pid)),
    );
    assert.equal(app.exitCode, 0);
    return {
      display,
      pids,
      helper,
      detectedMs,
      unread: [1],
      markers,
      cleared: true,
      focusAfterEscape: 1,
      paneActions: { remapped: "H", restored: "P", storageCleared: true },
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
const root = fs.mkdtempSync(join(tmpdir(), "canopy-activity-"));
try {
  const results = [];
  for (const scale of [1, 1.5]) results.push(await exercise(root, scale));
  fs.writeFileSync(
    join(evidence, "activity.json"),
    JSON.stringify(results, null, 2) + "\n",
  );
  console.log("Activity and shortcuts passed", results);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
