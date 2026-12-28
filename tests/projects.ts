import type { ChildProcess } from "node:child_process";
import type { Browser, Locator, Page } from "playwright-core";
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
  const profile = await createProfile(root, "projects");
  const children: ChildProcess[] = [],
    browsers: Browser[] = [];
  let page!: Page;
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
    const browser = await chromium.connectOverCDP(url, { timeout: 8000 });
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

  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const shells: {
    id: number;
    name: string;
    probes: number;
    pid?: number;
    token: string;
  }[] = ["Scratch", "FormSG", "Highway", "CalSG"].map((name, index) => ({
    id: index + 1,
    name,
    token: nonce(),
    probes: 0,
  }));
  const repos = shells.slice(1);
  const directories = repos.map(({ name }) =>
    join(profile.cwd, "Local projects", name),
  );
  const terminal = (id: number) => page.locator(`nav [data-tab="${id}"]`);
  const capture = async (name: string) => {
    assert(
      !(await page.locator("body").innerText())
        .toLowerCase()
        .includes(tmpdir().toLowerCase()),
      "Fixture path visible",
    );
    await page.screenshot({
      path: join(evidence, "projects-" + name + ".png"),
    });
  };
  const send = async (command: string) => {
    await page.keyboard.type(command);
    await page.keyboard.press("Enter");
  };
  const focus: number[] = [];
  async function probe(id: number) {
    const shell = shells[id - 1];
    // Require the prior output and real keyboard focus before sending any input.
    await page.waitForFunction(
      ({ id, previous }) => {
        const pane = document.querySelector(
          `[data-pane="${id}"][data-focused="true"]`,
        );
        return (
          document.querySelectorAll(".xterm").length === 1 &&
          pane?.querySelector(".xterm-helper-textarea:focus") &&
          pane
            .querySelector(".xterm-cursor")
            ?.parentElement?.textContent.trimEnd() === "CNP>" &&
          pane
            .querySelector(".xterm-rows")
            ?.textContent.replace(/\s/g, "")
            .includes(previous)
        );
      },
      {
        id,
        previous: shell.probes
          ? "PID=" + shell.pid + "TOKEN=" + shell.token
          : "",
      },
    );
    const rows = page.locator(".xterm-rows");
    if (!shell.probes) await send("set CNP_TOKEN=" + shell.token);
    const marker = nonce();
    await send("echo " + marker + "& type room.txt& node p.cjs");
    const pid = await until(shell.name + " probe", async () => {
      const grid = (await rows.textContent())!.replace(/\s/g, "");
      for (const other of shells)
        if (other !== shell) {
          assert(!grid.includes(other.token), "foreign shell token");
          assert(
            !grid.includes("DIR-" + other.name),
            "foreign directory marker",
          );
        }
      const match = new RegExp(
        marker +
          "DIR-" +
          shell.name +
          "PID=(\\d+)TOKEN=" +
          shell.token +
          "SIZE=\\d+x\\d+CNP>",
      ).exec(grid);
      if (match) return Number(match[1]);
    });
    assert(alive(pid));
    if (shell.probes) assert.equal(pid, shell.pid);
    shell.pid = pid;
    shell.probes++;
    focus.push(id);
  }

  async function order() {
    return page
      .locator("nav [data-tab]")
      .evaluateAll((rows) => rows.map((row) => Number(row.dataset.tab)));
  }

  async function expand() {
    if ((await button("Projects").getAttribute("aria-expanded")) === "false")
      await button("Projects").click();
    await button("New project…").waitFor();
  }

  async function onlyScratch() {
    const rejection = await page.evaluate(() =>
      window.__TAURI_INTERNALS__
        .invoke("session_terminal", {
          id: 2,
          request: { kind: "read", after: null },
        })
        .then(() => null, String),
    );
    assert.match(rejection!, /unknown session 2\b/i);
  }

  try {
    for (const dir of directories) {
      fs.mkdirSync(dir, { recursive: true });
      execFileSync("git", ["init", "--quiet"], {
        cwd: dir,
        env: {
          ...profile.env,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "NUL",
        },
        windowsHide: true,
        stdio: "ignore",
      });
      assert(fs.statSync(join(dir, ".git")).isDirectory());
      for (const file of ["node.exe", "p.cjs"])
        fs.copyFileSync(join(profile.cwd, file), join(dir, file));
    }
    for (const { id, name } of shells)
      fs.writeFileSync(
        join(id === 1 ? profile.cwd : directories[id - 2], "room.txt"),
        "DIR-" + name + "\r\n",
      );

    const app = await launch();
    await connect(app);
    await probe(1);
    await expand();
    await button("New project…").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "Name" }).fill("Public services");
    const addFolders = async (paths: string[]) => {
      for (const path of paths) {
        await dialog.getByRole("combobox", { name: "Folders" }).fill(path);
        await page.keyboard.press("Enter");
      }
    };
    for (const invalid of ["Missing", "room.txt"]) {
      await addFolders([directories[0], join(profile.cwd, invalid)]);
      await button("Create").click();
      await dialog.getByRole("alert").waitFor();
      await onlyScratch();
      await button("Cancel").click();
      await button("New project…").click();
      await dialog
        .getByRole("textbox", { name: "Name" })
        .fill("Public services");
    }
    // The first folder by keyboard, from the real disk: Tab completes each
    // name, in capitals or not, and Enter adds the folder.
    const field = dialog.getByRole("combobox", { name: "Folders" });
    const completes = async (typed: string, option: string, path: string) => {
      await page.keyboard.type(typed);
      await dialog.getByRole("option", { name: option, exact: true }).waitFor();
      await page.keyboard.press("Tab");
      await until(option + " completed", async () => {
        return (await field.inputValue()) === path + "\\";
      });
    };
    await field.fill(profile.cwd + "\\");
    await completes("local", "Local projects", dirname(directories[0]));
    await completes("FORM", "FormSG", directories[0]);
    await page.keyboard.press("Enter");
    assert.equal(await field.inputValue(), "");
    await addFolders(directories.slice(1));
    await button("Create").click();
    await dialog.waitFor({ state: "hidden" });
    await button("New tab in FormSG").waitFor();
    await page.getByRole("heading", { name: "Public services" }).waitFor();
    await onlyScratch();
    assert.deepEqual(await order(), [1]);
    await probe(1);
    // The validated directory can disappear before a later open.
    const away = directories[0] + "-temporarily-away";
    fs.renameSync(directories[0], away);
    try {
      await button("New tab in FormSG").click();
      await page.getByRole("alert").filter({ hasText: "FormSG" }).waitFor();
      await onlyScratch();
    } finally {
      fs.renameSync(away, directories[0]);
    }
    for (const { id, name } of repos) {
      await button("New tab in " + name).click();
      await terminal(id).waitFor();
      await probe(id);
    }
    assert.equal(new Set([app.pid, ...shells.map((s) => s.pid)]).size, 5);
    assert.equal(await page.getByRole("navigation").count(), 1);
    assert.equal(await page.getByRole("tab").count(), 0);
    const visible = await order();
    assert.deepEqual([...visible].sort(), [1, 2, 3, 4]);
    await capture("sidebar");
    for (const id of visible) {
      await terminal(id).click();
      await probe(id);
      assert.equal(await terminal(id).getAttribute("aria-current"), "true");
    }
    await button("Projects").click();
    await terminal(1).waitFor({ state: "hidden" });
    for (const id of visible) {
      await page.keyboard.press("Control+PageDown");
      await probe(id);
    }
    await capture("collapsed");
    await page.keyboard.press("Control+PageUp");
    await probe(visible.at(-2)!);
    await expand();
    await terminal(3).click();
    await probe(3);

    execFileSync(
      "pwsh.exe",
      ["-NoProfile", "-File", "tests/window.ps1", String(app.pid), "close"],
      { windowsHide: true, timeout: 12000 },
    );
    await until(
      "view destruction",
      () => page.isClosed() && fs.existsSync(join(profile.dir, "destroyed")),
    );
    assert(alive(app.pid!) && shells.every((s) => alive(s.pid)));
    const reopen = await launch();
    await until("reopen signal", () => reopen.exitCode !== null);
    assert.equal(reopen.exitCode, 0);
    await connect(app);
    await probe(3);
    await expand();
    assert.deepEqual(await order(), visible);
    assert.equal(await terminal(3).getAttribute("aria-current"), "true");
    for (const { name } of repos) await button("New tab in " + name).waitFor();
    await capture("reopened");
    for (const id of [1, 2, 4]) {
      await terminal(id).click();
      await probe(id);
    }
    // A tab that is dragged to a project, and then out of it, keeps its shell.
    const dragTo = async (target: Locator) => {
      const from = await terminal(1).boundingBox();
      const to = (await target.boundingBox())!;
      await page.mouse.move(from!.x + 20, from!.y + 10);
      await page.mouse.down();
      await page.mouse.move(to.x + 20, to.y + 8, { steps: 8 });
      await page.mouse.up();
    };
    const folderOf = () =>
      page.evaluate(async () => {
        const { bindings } =
          await window.__TAURI_INTERNALS__.invoke("project_list");
        return (
          bindings.find(({ id }: { id: number }) => id === 1)?.folder ?? null
        );
      });
    for (const [target, folder] of [
      [button("New tab in Highway"), 1],
      [page.getByRole("heading", { name: "No project" }), null],
      [page.getByRole("heading", { name: "Public services" }), 0],
    ] as const) {
      await dragTo(target);
      await until(
        "tab in its place",
        async () => (await folderOf()) === folder,
      );
      await terminal(1).click();
      await probe(1);
    }
    await capture("dragged");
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
      visible,
      missingRejected: true,
      disappearedRejected: true,
      fileRejected: true,
      activeOnReopen: 3,
      dragged: true,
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
const root = fs.mkdtempSync(join(tmpdir(), "canopy-projects-"));
try {
  const result = await exercise(root);
  fs.writeFileSync(
    join(evidence, "projects.json"),
    JSON.stringify(result, null, 2) + "\n",
  );
  console.log("Project terminals passed", result);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
