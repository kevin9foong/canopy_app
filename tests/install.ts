import type { Browser } from "playwright-core";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve, dirname, basename } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { createProfile } from "../tools/profile.ts";
import { quitQuestion } from "./quit.ts";

assert.equal(process.platform, "win32");
assert.equal(
  process.argv.length,
  5,
  "Expected previous setup, new setup and output directory",
);
const [previous, current, output] = process.argv
  .slice(2)
  .map((path) => resolve(path));
mkdirSync(output);
let acceptance;
function manifest(file: string) {
  const record = JSON.parse(
    readFileSync(join(dirname(file), "package.json"), "utf8"),
  );
  assert.equal(record.archive, basename(file));
  assert.equal(
    record.sha256,
    createHash("sha256").update(readFileSync(file)).digest("hex"),
  );
  assert.equal(
    record.source,
    createHash("sha256")
      .update(readFileSync(join(dirname(file), "source.sha256")))
      .digest("hex"),
  );
  return record;
}
const prior = manifest(previous),
  candidate = manifest(current);
assert.equal(
  candidate.version,
  readFileSync("Cargo.toml", "utf8").match(/^version\s*=\s*"([^"]+)"/m)![1],
);
assert.notEqual(candidate.version, prior.version);
const recorded = readFileSync(join(dirname(current), "source.sha256"), "utf8");
for (const line of recorded.trim().split("\n")) {
  assert.match(line, /^[a-f0-9]{64}  [a-zA-Z0-9_./-]+$/);
  const file = line.slice(66);
  assert(!file.includes("..") && !file.startsWith("/"));
  assert.equal(
    createHash("sha256").update(readFileSync(file)).digest("hex"),
    line.slice(0, 64),
    file + " differs from packaged source",
  );
}
const clean:
  | {
      source: unknown;
      version: string;
      setupSha256: string;
      exeSha256: string;
      loaderSha256: string;
    }
  | undefined = await exercise(true);
await exercise(false);
if (acceptance)
  writeFileSync(
    join(output, "acceptance.json"),
    JSON.stringify(acceptance, null, 2) + "\n",
  );
async function exercise(fresh: boolean) {
  const profile = await createProfile(
    output,
    (fresh ? "clean-" : "upgrade-") + process.pid,
  );
  const { cwd, env, port } = profile;
  env.PROMPT = "CNP$G";
  const options = { cwd, env, windowsHide: true, stdio: "ignore" } as const;
  const programs = join(env.LOCALAPPDATA!, "Programs", "Canopy");
  const exe = join(programs, "canopy.exe");
  const data = join(env.LOCALAPPDATA!, "Canopy");
  const url = "http://127.0.0.1:" + port;
  const draft = {
    title: "Review the upgrade",
    instruction: "Check retained drafts.\n  Leave this task unselected.",
    project: "Release",
    cwd,
    provider: "shell",
    mode: "new",
    session: "",
    dependencies: [],
    inputs: [],
    workspace: null,
    checks: [],
    retries: 0,
    timeoutSeconds: 60,
  };
  const sha256 = (path: string | URL) =>
    createHash("sha256").update(readFileSync(path)).digest("hex");

  function setup(file: string, action: string, expected = 0) {
    const result = spawnSync(file, [action], { ...options, timeout: 30000 });
    if (result.error) throw result.error;
    assert.equal(result.status, expected, action + " exit code");
  }

  function installed(file: string) {
    assert.deepEqual(readdirSync(programs).sort(), [
      ".canopy-install",
      "WebView2Loader.dll",
      "canopy.exe",
      "version.txt",
    ]);
    const version = readFileSync(join(programs, "version.txt"), "utf8");
    assert.match(version, /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/);
    const expected = file === current ? candidate : prior;
    assert.equal(expected.version, version);
    assert.equal(expected.payload["canopy.exe"], sha256(exe));
    assert.equal(
      expected.payload["WebView2Loader.dll"],
      sha256(join(programs, "WebView2Loader.dll")),
    );
    return {
      source: expected.source,
      version,
      setupSha256: sha256(file),
      exeSha256: sha256(exe),
      loaderSha256: sha256(join(programs, "WebView2Loader.dll")),
    };
  }

  function snapshot(dir: string) {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map(({ name }) => [name, sha256(join(dir, name))])
      .sort();
  }

  async function endpoint() {
    return fetch(url + "/json/list", { signal: AbortSignal.timeout(1200) })
      .then((response) => response.json())
      .catch(() => null);
  }

  async function until<T>(description: string, check: () => T | Promise<T>) {
    const deadline = Date.now() + 20000;
    while (!(await check())) {
      assert(Date.now() < deadline, description + " timed out");
      await delay(150);
    }
  }

  async function launch(saved?: unknown[]): Promise<unknown[]> {
    await until("Previous WebView shutdown", async () => !(await endpoint()));
    const app = spawn(exe, ["--shell", "cmd.exe", "--cwd", cwd], options);
    await once(app, "spawn");
    const exited = once(app, "exit");
    let browser!: Browser;
    try {
      const isApp = (location: string) =>
        /^https?:\/\/tauri\.localhost\//.test(location);
      await until("Installed WebView startup", async () => {
        assert.equal(app.exitCode, null, "Installed app exited early");
        return (
          existsSync(join(data, "owner")) &&
          (await endpoint())?.some((target: { url: string }) =>
            isApp(target.url),
          )
        );
      });
      await delay(650);
      browser = await chromium.connectOverCDP(url, { timeout: 10000 });
      let page = browser
        .contexts()
        .flatMap((context) => context.pages())
        .find((page) => isApp(page.url()));
      assert(page);
      page.setDefaultTimeout(12000);
      const button = (name: string) =>
        page!.getByRole("button", { name, exact: true });
      const board = (action: unknown) =>
        page!.evaluate(
          (action) =>
            window.__TAURI_INTERNALS__.invoke("board_action", { action }),
          action,
        );
      if (!saved) {
        await page
          .getByRole("status")
          .filter({ hasText: /^Live$/ })
          .waitFor();
        await page.keyboard.type("echo INSTALLED-CANOPY");
        await page.keyboard.press("Enter");
        await page.waitForFunction(() =>
          [...document.querySelectorAll(".xterm-rows>div")].some(
            (row) => row.textContent.trim() === "INSTALLED-CANOPY",
          ),
        );
        assert.deepEqual(await board({ kind: "list" }), []);
        const cards = await board({
          kind: "save",
          id: null,
          revision: null,
          draft,
        });
        assert.equal(cards.length, 1);
        assert.deepEqual(cards[0].draft, draft);
        assert.equal(cards[0].state, "draft");
        saved = cards;
        if (fresh && process.env.CANOPY_ACCEPTANCE === "1") {
          let codex:
            | string
            | Awaited<
                ReturnType<typeof import("./provider-probe.ts").probeProvider>
              > = "unrun";
          if (process.env.CANOPY_CODEX_EXE) {
            const { prepareProvider } = await import("./provider-env.ts");
            const { probeProvider } = await import("./provider-probe.ts");
            prepareProvider(cwd);
            const grid = () =>
              page!.evaluate(() => ({
                lines: [...document.querySelectorAll(".xterm-rows>div")].map(
                  (row) => row.textContent.replaceAll("\u00a0", " ").trimEnd(),
                ),
                focus: document.activeElement!.className,
              }));
            const wait = async <T>(label: string, fn: () => T | Promise<T>) => {
              let value: Awaited<T>;
              await until(label, async () => (value = await fn()));
              return value! as Exclude<NonNullable<Awaited<T>>, false | "">;
            };
            const prompt = () =>
              wait("cmd prompt", async () => {
                const g = await grid();
                return (
                  g.focus.includes("xterm-helper") &&
                  g.lines.filter(Boolean).at(-1) === "CNP>"
                );
              });
            const send = async (command: string) => {
              await page!.keyboard.type(command);
              await page!.keyboard.press("Enter");
            };
            codex = await probeProvider({
              page,
              grid,
              prompt,
              send,
              until: wait,
            });
            await send("cls");
            await prompt();
          }
          const { candidate: verifyInstalled } = await import("./candidate.ts");
          const run = await verifyInstalled({
            app,
            page,
            browser,
            exe,
            cwd,
            env,
            port: port!,
            output,
          });
          page = run.page;
          browser = run.browser;
          acceptance = {
            candidate: candidate.sha256,
            codex,
            claude: "unrun",
            live: "blocked",
            ...run.proof,
          };
        }
      } else {
        await page.locator('[data-state="Live"]').waitFor();
        assert.deepEqual(await board({ kind: "list" }), saved);
        await page.keyboard.press("Control+Shift+b");
        const tasks = page.getByRole("dialog", { name: "Tasks" });
        await tasks.locator("[data-task]").first().waitFor();
        assert(
          !/[a-z]:[\\/]|\\Users\\/i.test(await tasks.innerText()),
          "Private path in tasks",
        );
        await tasks.screenshot({ path: join(output, "install.png") });
        await button("Terminal").click();
      }
      await button("Quit").click();
      // The version from before the question ends at once.
      const question = quitQuestion(page);
      await until(
        "Quit or its question",
        async () =>
          app.exitCode !== null ||
          (await question.isVisible().catch(() => false)),
      );
      if (app.exitCode === null)
        await question.getByRole("button", { name: "Quit" }).click();
      await until("Quit", () => app.exitCode !== null);
      assert.equal((await exited)[0], 0);
      await until("WebView shutdown", async () => !(await endpoint()));
      return saved!;
    } finally {
      if (app.exitCode === null && app.signalCode === null) app.kill();
      await exited;
      await browser?.close().catch(() => {});
    }
  }

  try {
    assert(!existsSync(programs) && !existsSync(data));
    if (fresh) {
      setup(current, "install");
      const match = installed(current);
      await launch();
      const kept = snapshot(data);
      setup(current, "uninstall");
      assert(!existsSync(programs));
      assert.deepEqual(snapshot(data), kept);
      return match;
    }
    setup(previous, "install");
    const before = installed(previous);
    const saved = await launch();
    const original = snapshot(data);
    assert(original.some(([name]) => name === "tasks.sqlite"));

    setup(current, "install");
    const after = installed(current);
    assert.deepEqual(after, clean);
    assert.notEqual(before.version, after.version);
    assert.notEqual(before.exeSha256, after.exeSha256);
    assert.deepEqual(snapshot(data), original);
    await launch(saved);

    const retained = snapshot(data);
    assert(retained.some(([name]) => name === "tasks.sqlite"));
    const extra = join(programs, "unknown.txt");
    writeFileSync(extra, "preserve", { flag: "wx" });
    const withExtra = snapshot(programs);
    for (const command of ["install", "uninstall"]) {
      setup(current, command, 1);
      assert.deepEqual(snapshot(programs), withExtra);
    }

    unlinkSync(extra);
    setup(current, "uninstall");
    assert(!existsSync(programs));
    assert.deepEqual(snapshot(data), retained);

    mkdirSync(programs);
    writeFileSync(extra, "foreign", { flag: "wx" });
    const foreign = snapshot(programs);
    for (const command of ["install", "uninstall"]) {
      setup(current, command, 1);
      assert.deepEqual(snapshot(programs), foreign);
    }
    assert.deepEqual(snapshot(data), retained);
    const evidence = {
      platform: process.platform,
      arch: process.arch,
      at: new Date().toISOString(),
      before,
      after,
      cleanInstall: true,
      cmdEcho: true,
      orderlyQuits: 3,
      clean,
      restoredDrafts: saved.length,
      uninstallRetainedData: true,
      unknownFileRefused: true,
      foreignDirectoryRefused: true,
      screenshot: "install.png",
    };
    writeFileSync(
      join(output, "install.json"),
      JSON.stringify(evidence, null, 2) + "\n",
    );
    console.log(
      "Installed upgrade and uninstall passed",
      before.version,
      after.version,
    );
  } finally {
    await profile.dispose();
    rmdirSync(profile.output);
  }
}
