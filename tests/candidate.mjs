import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";

async function until(label, check) {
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
}) {
  const file = (name) => join(cwd, name);
  const log = file("candidate.log");
  const entries = () => readFileSync(log, "utf8").trim().split(/\r?\n/);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const dialog = (name) => page.getByRole("dialog", { name, exact: true });
  const field = (name) => page.getByLabel(name, { exact: true });
  const status = (id, state) =>
    page
      .locator(`.task-choice[data-task="${id}"][data-status="${state}"]`)
      .waitFor();
  async function shell(label) {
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
    assert(Number.isSafeInteger(pid) && pid > 0 && process.kill(pid, 0));
    return pid;
  }
  async function draft(title, command, dep, marker) {
    await button("New task").click();
    await dialog("New task").waitFor();
    await field("Title").fill(title);
    await page
      .getByRole("textbox", { name: "Instruction", exact: true })
      .fill(command);
    await field("Working directory").fill(cwd);
    await page
      .getByRole("combobox", { name: "Provider", exact: true })
      .selectOption("shell");
    if (dep) await field("Dependency #" + dep.id + " " + dep.title).check();
    if (marker) await field("Success checks").fill("stdout contains:" + marker);
    await button("Save draft").click();
    const edit = button("Edit " + title);
    await edit.waitFor();
    const id = Number(
      await edit.evaluate((el) => el.closest("[data-task]").dataset.task),
    );
    assert(id > 0);
    return { id, title, marker };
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
  await button("Board").click();
  const first = await draft(
    "Prepare candidate",
    ".\\node.exe gate.cjs",
    null,
    "prepared",
  );
  const next = await draft(
    "Review candidate",
    ".\\node.exe review.cjs",
    first,
    "reviewed",
  );
  const excluded = await draft(
    "Publish candidate",
    ">>candidate.log echo excluded",
    next,
  );
  const selected = [first, next];
  for (const { title } of selected) await field("Select " + title).check();
  assert(!(await field("Select " + excluded.title).isChecked()));
  await button("Add to queue").click();
  const preview = dialog("Queue preview");
  await preview.waitFor();
  const start = button("Start selected (2)");
  await start.waitFor();
  const ordered = await preview
    .locator("li[data-queued]")
    .evaluateAll((rows) => rows.map((row) => Number(row.dataset.queued)));
  assert.deepEqual(
    ordered,
    selected.map((task) => task.id),
  );
  assert(!existsSync(log) && !existsSync(file("continue.flag")));
  await start.click();
  await status(first.id, "running");
  await status(next.id, "blocked");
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
  assert(process.kill(app.pid, 0) && process.kill(shellPid, 0));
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
  const isApp = (location) => /^https?:\/\/tauri\.localhost\//.test(location);
  await until("reopened WebView", async () => {
    assert.equal(app.exitCode, null);
    return fetch(url + "/json/list", { signal: AbortSignal.timeout(1200) })
      .then((response) => response.json())
      .then((targets) => targets.some((t) => isApp(t.url)))
      .catch(() => false);
  });
  await delay(650);
  browser = await chromium.connectOverCDP(url, { timeout: 10000 });
  try {
    page = browser
      .contexts()
      .flatMap((context) => context.pages())
      .find((p) => isApp(p.url()));
    assert(page);
    page.setDefaultTimeout(12000);
    await page.bringToFront();
    assert.equal(await shell("after.pid"), shellPid);
    await button("Board").click();
    for (const { id } of selected) await status(id, "done");
    await button("Morning report").click();
    const report = dialog("Morning report");
    await report.getByText("2 Completed", { exact: true }).waitFor();
    assert.equal(await report.locator("article[data-report-task]").count(), 2);
    const results = [];
    for (const { id, title, marker } of selected) {
      const row = report.locator(
        `article[data-report-task="${id}"][data-status="done"]`,
      );
      await row.getByText(title, { exact: true }).waitFor();
      const stdout = (
        await row.locator('pre[aria-label="stdout"]').innerText()
      ).trim();
      assert.equal(stdout, marker);
      assert(
        (await row.innerText()).includes(
          "stdout contains:" + marker + " · passed",
        ),
      );
      results.push({ id, title, stdout });
    }
    assert(!(await report.innerText()).includes(excluded.title));
    assert(!/[a-z]:[\\/]/i.test(await report.innerText()));
    const screenshot = "candidate-report.png";
    await report.screenshot({ path: join(output, screenshot) });
    await button("Close report").click();
    await button("Details " + excluded.title).click();
    const panel = dialog("Task evidence");
    await panel.getByText("No attempts recorded.").waitFor();
    const excludedAttempts = await panel
      .locator("article[data-attempt]")
      .count();
    assert.equal(excludedAttempts, 0);
    await button("Close details").click();
    await button("Terminal").click();
    await dialog("Task board").waitFor({ state: "hidden" });
    assert.deepEqual(entries(), detached);
    assert.equal(app.exitCode, null);
    return {
      browser,
      page,
      proof: {
        runtimePid: app.pid,
        shellPid,
        ordered,
        detached,
        results,
        excluded: excluded.id,
        excludedAttempts,
        fileHandoff: true,
        screenshot,
      },
    };
  } catch (error) {
    await browser.close().catch(() => {});
    throw error;
  }
}
