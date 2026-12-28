import type { Installed } from "./harness.ts";
import type { ChildProcess } from "node:child_process";
import type { Browser, Page } from "playwright-core";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";

async function until<T>(label: string, check: () => T | Promise<T>) {
  const deadline = Date.now() + 20000;
  while (!(await check())) {
    assert(Date.now() < deadline, label + " timed out");
    await delay(100);
  }
}

export async function candidate({
  app,
  page,
  browser,
  exe,
  cwd,
  env,
  port,
  output,
}: Installed & { app: ChildProcess; page: Page; browser: Browser }) {
  const file = (name: string) => join(cwd, name);
  const log = file("candidate.log");
  const entries = () => readFileSync(log, "utf8").trim().split(/\r?\n/);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const tasks = () => page.getByRole("dialog", { name: "Tasks", exact: true });
  const panel = (name: string) =>
    tasks().getByRole("complementary", { name, exact: true });
  const openTasks = async () => {
    await page.keyboard.press("Control+Shift+b");
    await tasks().waitFor();
  };
  const status = (id: number, state: string) =>
    tasks().locator(`[data-task="${id}"][data-status="${state}"]`).waitFor();
  async function shell(label: string) {
    await page
      .locator(".xterm-helper-textarea:focus")
      .waitFor({ state: "attached" });
    await page.keyboard.type(".\\node.exe shell.cjs " + label);
    await page.keyboard.press("Enter");
    await until(
      "interactive shell " + label,
      () =>
        existsSync(file(label)) &&
        readFileSync(file(label), "utf8").trim().length > 0,
    );
    const pid = Number(readFileSync(file(label), "utf8"));
    assert(Number.isSafeInteger(pid) && pid > 0 && process.kill(pid!, 0));
    return pid;
  }
  async function draft(
    title: string,
    command: string,
    after?: { title: string },
  ) {
    await button(
      after ? "Add a task after " + after.title : "New task",
    ).click();
    const form = panel("New task");
    await form.getByLabel("Which command should run?").fill(command);
    await form.getByLabel("Folder").fill(cwd);
    await form.getByLabel("Name", { exact: true }).fill(title);
    await button("Save task").click();
    const card = button(title + ", not started");
    await card.waitFor();
    const id = Number(
      await card.evaluate(
        (el) => (el.closest("[data-task]") as HTMLElement)!.dataset.task,
      ),
    );
    assert(id > 0);
    return { id, title };
  }
  writeFileSync(
    file("shell.cjs"),
    'require("node:fs").writeFileSync(process.argv[2],String(process.ppid),{flag:"wx"});',
    { flag: "wx" },
  );
  writeFileSync(
    file("gate.cjs"),
    `
    const fs=require("node:fs");
    fs.appendFileSync("candidate.log","started\\n");
    const timer=setTimeout(()=>process.exit(1),90000);
    const poll=setInterval(()=>{
      if(!fs.existsSync("continue.flag"))return;
      fs.writeFileSync("prepared.txt",require("node:crypto").randomUUID(),{flag:"wx"});
      fs.appendFileSync("candidate.log","prepared\\n");
      console.log("prepared");
      clearInterval(poll);
      clearTimeout(timer);
    },50);
  `,
    { flag: "wx" },
  );
  writeFileSync(
    file("review.cjs"),
    `
  const fs=require("node:fs");
  const data=fs.readFileSync("prepared.txt","utf8");
  if(!/^[0-9a-f-]{36}$/.test(data))throw Error("Missing input");
  fs.writeFileSync("consumed.txt",data,{flag:"wx"});
  fs.appendFileSync("candidate.log","reviewed\\n");
  console.log("reviewed");`,
    { flag: "wx" },
  );
  const shellPid = await shell("before.pid");
  await openTasks();
  const first = await draft("Prepare candidate", ".\\node.exe gate.cjs");
  const next = await draft("Review candidate", ".\\node.exe review.cjs", first);
  const selected = [
    { ...first, marker: "prepared" },
    { ...next, marker: "reviewed" },
  ];
  assert(!existsSync(log) && !existsSync(file("continue.flag")));
  // The panel of the last task has the same button for its chain.
  await page
    .getByRole("dialog", { name: "Tasks" })
    .getByRole("banner")
    .getByRole("button", { name: "Run 2 tasks", exact: true })
    .click();
  // This one is not in the run, so it must not start.
  const excluded = await draft(
    "Publish candidate",
    ">>candidate.log echo excluded",
  );
  await status(first.id, "running");
  await status(next.id, "queued");
  await until(
    "first start",
    () => existsSync(log) && entries()[0] === "started",
  );
  execFileSync(
    "pwsh.exe",
    ["-NoProfile", "-File", "tests/window.ps1", String(app.pid), "close"],
    { windowsHide: true, timeout: 12000 },
  );
  await until("WebView destruction", () => page.isClosed());
  await browser.close();
  assert(process.kill(app.pid!, 0) && process.kill(shellPid, 0));
  assert.deepEqual(entries(), ["started"]);
  writeFileSync(file("continue.flag"), "", { flag: "wx" });
  await until("dispatch while detached", () => entries().includes("reviewed"));
  const detached = entries();
  assert.equal(
    readFileSync(file("prepared.txt"), "utf8"),
    readFileSync(file("consumed.txt"), "utf8"),
  );
  assert.deepEqual(detached, ["started", "prepared", "reviewed"]);
  execFileSync(exe, ["--shell", "cmd.exe", "--cwd", cwd], {
    cwd,
    env,
    windowsHide: true,
    timeout: 15000,
    stdio: "ignore",
  });
  const url = "http://127.0.0.1:" + port;
  const isApp = (location: string) =>
    /^https?:\/\/tauri\.localhost\//.test(location);
  await until("reopened WebView", async () => {
    assert.equal(app.exitCode, null);
    return fetch(url + "/json/list", { signal: AbortSignal.timeout(1200) })
      .then((response) => response.json())
      .then((targets) => targets.some((t: { url: string }) => isApp(t.url)))
      .catch(() => false);
  });
  await delay(650);
  browser = await chromium.connectOverCDP(url, { timeout: 10000 });
  try {
    page = browser
      .contexts()
      .flatMap((context) => context.pages())
      .find((p) => isApp(p.url()))!;
    assert(page);
    page.setDefaultTimeout(12000);
    await page.bringToFront();
    assert.equal(await shell("after.pid"), shellPid);
    await openTasks();
    for (const { id } of selected) await status(id, "done");
    const results = [];
    for (const { id, title, marker } of selected) {
      // The page opens at the first new result.
      if (id !== selected[0].id)
        await tasks().locator(`[data-task="${id}"] .step-card`).click();
      const stdout = (
        await panel(title)
          .getByRole("region", { name: "Output" })
          .locator("pre")
          .innerText()
      ).trim();
      assert.equal(stdout, marker);
      results.push({ id, title, stdout });
    }
    const screenshot = "candidate-tasks.png";
    await tasks().screenshot({
      path: join(output, screenshot),
      mask: [page.getByText(/[a-z]:[\\/]/i)],
      maskColor: "#555964",
    });
    await status(excluded.id, "idle");
    await button("Terminal").click();
    await tasks().waitFor({ state: "hidden" });
    assert.deepEqual(entries(), detached);
    assert.equal(app.exitCode, null);
    return {
      browser,
      page,
      proof: {
        runtimePid: app.pid,
        shellPid,
        detached,
        results,
        excluded: excluded.id,
        fileHandoff: true,
        screenshot,
      },
    };
  } catch (error) {
    await browser.close().catch(() => {});
    throw error;
  }
}
