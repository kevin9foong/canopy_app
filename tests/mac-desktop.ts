import type { ChildProcess } from "node:child_process";
type Observation = {
  lines: string[];
  cursor: string | null;
  column: number | null;
  status: string;
  focus: boolean;
};
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

assert.equal(process.platform, "darwin", "Requires a native macOS desktop");
const exe = fs.realpathSync(
  resolve(process.env.CARGO_TARGET_DIR || "target", "debug", "canopy"),
);
const evidence = resolve(process.env.CANOPY_EVIDENCE_DIR || "evidence/2.3/mac");
fs.mkdirSync(evidence, { recursive: true });
const base = fs.mkdtempSync(join(tmpdir(), "canopy mac-"));
const driver = join(base, "mac-window");
const options = {
  timeout: 8000,
  encoding: "utf8",
  killSignal: "SIGKILL",
} as const;

function alive(pid: number | undefined) {
  try {
    process.kill(pid!, 0);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
    return false;
  }
}

function verifyChild(pid: number, parent: number) {
  assert(Number.isSafeInteger(pid) && pid > 1);
  const ppid = execFileSync(
    "/bin/ps",
    ["-p", String(pid), "-o", "ppid="],
    options,
  );
  assert.equal(Number(ppid), parent, "Unexpected child process");
}

async function scenario(mode: string) {
  const profile = join(base, mode);
  const file = (name: string) => join(profile, name);
  const cwd = file("fixture dir");
  fs.mkdirSync(cwd, { recursive: true });
  fs.copyFileSync("tests/probe.cjs", join(cwd, "p.cjs"));
  const env = {
    CANOPY_TEST: profile,
    CANOPY_OBSERVE: "1",
    CANOPY_ISOLATED: "1",
    HOME: profile,
    HISTFILE: "/dev/null",
    PS1: "CNP>",
    LANG: "en_US.UTF-8",
    PATH: dirname(process.execPath) + ":/usr/bin:/bin:/usr/sbin:/sbin",
  };
  const launch = () =>
    spawn(exe, ["--shell", "/bin/bash", "--cwd", cwd], {
      cwd: dirname(exe),
      env,
      stdio: ["ignore", "pipe", "inherit"],
    });
  const app = launch();
  function shells() {
    const result = spawnSync(
      "/usr/bin/pgrep",
      ["-P", String(app.pid), "-x", "bash"],
      options,
    );
    if (result.error) throw result.error;
    if (result.status === 1) return [];
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim().split(/\s+/).map(Number);
  }
  let failure: unknown, snapshot: Observation, second: ChildProcess | undefined;
  let sequence = 0;
  const owned = [app.pid];
  const prefix = "CANOPY_OBSERVATION ";
  app.on("error", (error) => {
    failure = error;
  });
  createInterface({ input: app.stdout }).on("line", (line) => {
    if (!line.startsWith(prefix)) return;
    try {
      snapshot = JSON.parse(line.slice(prefix.length));
      sequence++;
    } catch (error) {
      failure = error;
    }
  });
  const deadline = Date.now() + 120000;
  async function until<T>(label: string, test: () => T, quitting = false) {
    const end = Math.min(deadline, Date.now() + 15000);
    while (Date.now() < end) {
      if (failure) throw failure;
      if (!quitting && !alive(app.pid!))
        throw Error("Runtime exited during " + label);
      const result = test();
      if (result) return result as Exclude<typeof result, false | "">;
      await delay(80);
    }
    throw Error("Timeout waiting for " + label);
  }
  const native = (action: string, ...args: string[]) => {
    assert(app.pid && alive(app.pid));
    const result = spawnSync(
      driver,
      [String(app.pid), exe, action, ...args],
      options,
    );
    if (result.error) throw result.error;
    if (action === "closed" && result.status === 75) return false;
    assert.equal(result.status, 0, action + " " + result.stderr);
    return result.stdout.trim() || true;
  };
  const capture = (name: string) => {
    const id = native("capture");
    assert.match(id as string, /^[1-9]\d*$/);
    const path = join(evidence, name + ".png");
    fs.rmSync(path, { force: true });
    execFileSync(
      "/usr/sbin/screencapture",
      ["-x", "-o", "-l" + id, path],
      options,
    );
    assert(fs.statSync(path).size > 0);
  };
  function observe(label: string, test: (g: Observation) => boolean) {
    const previous = sequence;
    return until(
      label,
      () => sequence > previous && test(snapshot) && snapshot,
    );
  }
  const prompt = (test: (lines: string[]) => boolean = () => true) =>
    observe(
      "focused live prompt",
      (g) =>
        g.status === "Live" &&
        g.focus &&
        g.cursor === "CNP>" &&
        g.column === 4 &&
        g.lines.filter(Boolean).at(-1) === "CNP>" &&
        test(g.lines),
    );
  async function activate() {
    await observe("webview", (g) => g.lines.length > 0);
    native("activate");
    await delay(250);
  }
  async function close() {
    fs.rmSync(file("destroyed"), { force: true });
    native("close");
    await until(
      "webview destruction",
      () => fs.existsSync(file("destroyed")) && native("closed"),
    );
    assert(alive(app.pid!));
  }
  async function reopen() {
    second = launch();
    second.stdout!.resume();
    second.on("error", (error) => {
      failure = error;
    });
    await until(
      "secondary launch exit",
      () => second!.exitCode !== null || second!.signalCode,
    );
    assert.equal(second.exitCode, 0);
    await activate();
  }
  const token = randomBytes(5).toString("hex");
  const expected = ["START-" + token];
  let identities = 0;
  async function identity() {
    native("type", "node p.cjs");
    identities++;
    const outputs = (lines: string[]) =>
      lines.filter((line: string) => line.startsWith("PID="));
    const grid = await prompt(
      (lines: string[]) => outputs(lines).length === identities,
    );
    const result = outputs(grid.lines).at(-1);
    const [, pid, value, size, rows] = result!.match(
      /^PID=(\d+) TOKEN=(\w+) SIZE=(\d+x(\d+))$/,
    )!;
    assert.equal(value, token);
    assert.equal(Number(rows), grid.lines.length);
    verifyChild(Number(pid), app.pid!);
    assert.deepEqual(shells(), [Number(pid)]);
    console.log(result);
    return { pid: Number(pid), size };
  }

  try {
    console.log({ mode, runtime: app.pid });
    await activate();
    await prompt();
    native("type", "export CNP_TOKEN=" + token + "; echo START-" + token);
    await prompt((lines: string[]) => lines.includes(expected[0]));
    const first = await identity();
    owned.push(first.pid);
    native("resize");
    await delay(500);
    const resized = await identity();
    assert.equal(resized.pid, first.pid);
    assert.notEqual(resized.size, first.size);
    if (mode === "negative") {
      capture("negative-before");
      await close();
      verifyChild(first.pid, app.pid!);
      process.kill(first.pid, "SIGKILL");
      await until(
        "detached shell exit",
        () => fs.existsSync(file("ended")) && !alive(first.pid),
      );
      await reopen();
      await observe(
        "ended session and empty grid",
        (g) => g.status === "Session ended" && !g.lines.some(Boolean),
      );
      capture("negative-after");
      assert.deepEqual(shells(), [], "A replacement shell was started");
      console.log("Killed shell, Session ended, empty grid");
    } else if (mode === "live") {
      for (let i = 1; i <= 3; i++) {
        native("type", "node p.cjs " + i);
        const ready = join(cwd, "ready" + i);
        const helper = await until(
          "foreground helper",
          () => fs.existsSync(ready) && Number(fs.readFileSync(ready)),
        );
        verifyChild(helper, first.pid);
        owned.push(helper);
        capture("before-" + i);
        await close();
        verifyChild(first.pid, app.pid!);
        verifyChild(helper, first.pid);
        const marker = "DETACHED-" + i + "-";
        assert(!fs.existsSync(file(marker + 3)));
        fs.writeFileSync(join(cwd, "go" + i), "");
        await until(
          "detached final marker and helper exit",
          () => fs.existsSync(file(marker + 3)) && !alive(helper),
        );
        console.log(
          "Destroyed view, helper exited, runtime observed",
          helper,
          marker + 3,
        );
        await reopen();
        expected.push(marker + 1, marker + 2, marker + 3);
        const grid = await prompt((lines: string[]) =>
          lines.includes(marker + 3),
        );
        assert.deepEqual(
          grid.lines.filter((l: string) => /^(START-|DETACHED-)/.test(l)),
          expected,
        );
        capture("after-" + i);
        assert.equal((await identity()).pid, first.pid);
        native("type", "echo FRESH-" + i);
        await prompt((lines: string[]) => lines.includes("FRESH-" + i));
        console.log("Ordered once, focused cursor, fresh command", i);
      }
    }
    if (mode === "live") {
      // A program in front of the prompt: Quit asks, and Return confirms.
      native("type", "sleep 300");
      const program = await until("the program of the shell", () => {
        const found = spawnSync(
          "/usr/bin/pgrep",
          ["-P", String(first.pid), "-x", "sleep"],
          options,
        );
        return Number(found.stdout.trim().split("\n")[0]);
      });
      owned.push(program);
      native("quit");
      await delay(1500);
      assert(alive(app.pid!), "Quit did not ask while a program ran");
      native("confirm");
      console.log("Quit asked while a program ran", program);
    } else {
      // A shell that was killed leaves nothing to ask about, and neither
      // does one that waits at its prompt.
      native("quit");
    }
    await until(
      "explicit Quit cleanup",
      () => owned.every((pid) => !alive(pid!)),
      true,
    );
    assert.equal(app.exitCode, 0);
    console.log("Clean", owned);
  } finally {
    if (second?.pid && second.exitCode === null) second.kill("SIGKILL");
    // On failure, tear down tracked descendants while their parentage is
    // still verifiable. A successful run must already have passed Quit.
    if (app.pid && alive(app.pid)) {
      try {
        for (const pid of shells()) {
          verifyChild(pid, app.pid);
          for (const helper of owned.slice(2)) {
            if (!alive(helper!)) continue;
            verifyChild(helper!, pid);
            process.kill(helper!, "SIGKILL");
          }
          process.kill(pid, "SIGKILL");
        }
      } finally {
        app.kill("SIGKILL");
      }
    }
    await delay(400);
  }
}

try {
  execFileSync(
    "/usr/bin/xcrun",
    ["swiftc", "-swift-version", "5", "tests/mac-window.swift", "-o", driver],
    { ...options, timeout: 120000 },
  );
  execFileSync(driver, ["check"], options);
  await scenario("live");
  await scenario("negative");
  await scenario("idle");
} finally {
  fs.rmSync(base, { recursive: true, force: true });
}
