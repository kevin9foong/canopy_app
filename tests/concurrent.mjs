import { waitForWebView } from "./startup.mjs";
import { isCanopyPage } from "./webview-probe.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { createProfile } from "../tools/profile.mjs";

async function until(label, check) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await delay(100);
  }
  throw Error("Timeout waiting for " + label);
}

function alive(pid) {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
    return false;
  }
}

async function connect(profile) {
  const url = "http://127.0.0.1:" + profile.port;
  await waitForWebView({
    owner: join(profile.dir, "owner"),
    webview: profile.env.WEBVIEW2_USER_DATA_FOLDER,
    profile: profile.label,
    reopen: profile.browsers.length > 0,
    port: profile.port,
    pid: profile.app.pid,
    alive: () =>
      profile.app.exitCode === null &&
      profile.app.signalCode === null &&
      alive(profile.app.pid),
  });
  await delay(650);
  const stage =
    profile.label + (profile.browsers.length ? " reopen" : " initial");
  const browser = await chromium
    .connectOverCDP(url, { timeout: 8000 })
    .catch(() => {
      throw new Error(stage + " WebView2 ready but CDP attachment failed");
    });
  profile.browsers.push(browser);
  profile.page = await until(stage + " page", () =>
    browser
      .contexts()
      .flatMap((context) => context.pages())
      .find((page) => isCanopyPage(page.url())),
  );
  profile.page.setDefaultTimeout(8000);
}

async function probe(profile) {
  const { page, label, token } = profile;
  await page.bringToFront();
  const prompt = () =>
    page.waitForFunction(
      () =>
        document
          .querySelector(".xterm-cursor")
          ?.parentElement?.textContent.trimEnd() === "CNP>" &&
        document.activeElement?.classList.contains("xterm-helper-textarea"),
    );
  await prompt();
  const send = async (command) => {
    await page.keyboard.type(command);
    await page.keyboard.press("Enter");
  };
  if (!profile.shell) {
    await send('if "%USERPROFILE%"=="%CANOPY_TEST%" echo PROFILE-OK');
    await until(label + " isolated shell home", () =>
      page.evaluate(() =>
        [...document.querySelectorAll(".xterm-rows>div")].some(
          (row) => row.textContent.trim() === "PROFILE-OK",
        ),
      ),
    );
    await send("set /p CNP_TOKEN=<marker.txt");
    await send('>"%CANOPY_PROBE_OUTPUT%\\marker.txt" echo %CNP_TOKEN%');
  }
  // A fresh marker distinguishes this response from a restored grid.
  const marker = "PROBE-" + randomBytes(4).toString("hex");
  await send("echo " + marker + " & node p.cjs");
  const pid = await until(label + " relative fixture and shell identity", () =>
    page.evaluate(
      ({ marker, token }) => {
        const lines = [...document.querySelectorAll(".xterm-rows>div")].map(
          (row) => row.textContent.replaceAll("\u00a0", " ").trimEnd(),
        );
        const index = lines.indexOf(marker);
        if (index < 0) return;
        const match = lines[index + 1]?.match(/^PID=(\d+) TOKEN=(\w+) SIZE=/);
        if (match?.[2] === token) return Number(match[1]);
      },
      { marker, token },
    ),
  );
  await prompt();
  assert(alive(pid));
  assert(alive(profile.app.pid));
  if (profile.shell) assert.equal(pid, profile.shell);
  profile.shell = pid;
  profile.probes++;
  assert.equal(
    fs.readFileSync(join(profile.output, "marker.txt"), "utf8").trim(),
    token,
  );
}

async function quit(profile) {
  await profile.page.getByRole("button", { name: "Quit" }).click();
  await until(
    profile.label + " shutdown",
    () => profile.app.exitCode !== null && !alive(profile.shell),
  );
  assert.equal(profile.app.exitCode, 0);
}

export async function concurrent(root, exe) {
  const profiles = [];
  const children = [];
  let failure;
  async function launch(profile) {
    const child = spawn(exe, ["--shell", "cmd.exe", "--cwd", profile.cwd], {
      cwd: dirname(exe),
      env: { ...profile.env, CANOPY_PROBE_OUTPUT: profile.output },
      windowsHide: true,
      stdio: "ignore",
    });
    children.push(child);
    await once(child, "spawn");
    return child;
  }
  try {
    for (const label of ["left", "right"]) {
      const profile = await createProfile(root, label);
      profiles.push(profile);
      Object.assign(profile, {
        label,
        token: randomBytes(6).toString("hex"),
        browsers: [],
        probes: 0,
      });
      fs.writeFileSync(
        join(profile.cwd, "marker.txt"),
        profile.token + "\r\n",
        { flag: "wx" },
      );
    }
    const [left, right] = profiles;
    for (const field of ["dir", "cwd", "output", "port", "token"])
      assert.notEqual(left[field], right[field]);
    for (const profile of profiles) profile.app = await launch(profile);
    for (const profile of profiles) {
      await connect(profile);
      await probe(profile);
      assert(fs.existsSync(join(profile.dir, "owner")));
    }
    const pids = profiles.flatMap((p) => [p.app.pid, p.shell]);
    assert.equal(new Set(pids).size, 4);
    assert(pids.every(alive));

    execFileSync(
      "pwsh.exe",
      ["-NoProfile", "-File", "tests/window.ps1", left.app.pid, "close"],
      { windowsHide: true, timeout: 12000 },
    );
    await until(
      "left detached",
      () => left.page.isClosed() && fs.existsSync(join(left.dir, "destroyed")),
    );
    assert(!fs.existsSync(join(right.dir, "destroyed")));
    assert(pids.every(alive));
    await probe(right);
    const reopen = await launch(left);
    await until("left reopen signal", () => reopen.exitCode !== null);
    assert.equal(reopen.exitCode, 0);
    await connect(left);
    await probe(left);
    await quit(left);
    await probe(right);
    await quit(right);
    return profiles.map(({ label, app, shell, port, token, probes }) => ({
      label,
      runtime: app.pid,
      shell,
      port,
      fixture: token,
      probes,
      output: label + "/marker.txt",
      shutdown: true,
      cleaned: true,
    }));
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    // Only use spawned handles for termination. Shell lifetime belongs to the job.
    const errors = [];
    for (const child of children) {
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        try {
          child.kill();
        } catch {
          errors.push(new Error("Could not stop a spawned runtime"));
        }
      }
    }
    const cleanup = await Promise.allSettled(
      profiles.map(async (profile) => {
        try {
          await Promise.all(profile.browsers.map((browser) => browser.close()));
        } finally {
          await profile.dispose();
          assert(!fs.existsSync(profile.dir) && !fs.existsSync(profile.cwd));
        }
      }),
    );
    for (const result of cleanup)
      if (result.status === "rejected")
        errors.push(new Error("Could not dispose of a disposable profile"));
    if (errors.length) {
      if (failure) errors.unshift(failure);
      throw new AggregateError(
        errors,
        (failure ? failure.message + " · " : "") +
          "Concurrent profile cleanup failed",
      );
    }
  }
}
