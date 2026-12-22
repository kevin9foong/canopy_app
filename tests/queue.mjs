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
  const prefix = "queue-" + scale * 100;
  const profile = await createProfile(root, prefix);
  profile.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS +=
    " --force-device-scale-factor=" + scale;
  const url = "http://127.0.0.1:" + profile.port + "/json/list";
  const runtimes = [],
    captures = [];
  let app, browser, page;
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
    runtimes.push(app.pid);
    await until("WebView2", async () => {
      assert(alive(app.pid), "runtime exited before connection");
      return (await targets())?.some((t) => t.url.includes("tauri.localhost"));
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

  const button = (name) => page.getByRole("button", { name, exact: true });
  const dialog = (name) => page.getByRole("dialog", { name, exact: true });
  const field = (name) =>
    name === "Instruction"
      ? page.getByRole("textbox", { name, exact: true })
      : name === "Provider"
        ? page.getByRole("combobox", { name, exact: true })
        : page.getByLabel(name, { exact: true });
  const preview = () => dialog("Queue preview");
  const row = (id) => preview().locator(`li[data-queued="${id}"]`);
  const prepare = "Prepare package";
  const review = "Review package";
  const publish = "Publish package";
  const command = (marker) => ">>dispatch.log echo " + marker;
  const log = join(profile.cwd, "dispatch.log");

  function noStart() {
    assert(!fs.existsSync(log), "Dispatch before Start selected");
  }

  async function draft(title, marker, dependency) {
    await button("New task").click();
    await dialog("New task").waitFor();
    await field("Title").fill(title);
    await field("Instruction").fill(command(marker));
    await field("Working directory").fill(profile.cwd);
    await field("Provider").selectOption("shell");
    if (dependency) await field("Dependency " + dependency).check();
    await button("Save draft").click();
    await button("Edit " + title).waitFor();
  }

  async function order(...ids) {
    await preview().waitFor();
    await until("queue " + ids.join(", "), async () => {
      const actual = await preview()
        .locator("li[data-queued]")
        .evaluateAll((els) => els.map((el) => el.dataset.queued));
      return actual.join() === ids.join();
    });
    noStart();
  }

  async function capture(name) {
    const leaked = await page.evaluate(
      (paths) => {
        const body = document.body.cloneNode(true);
        for (const el of body.querySelectorAll(".queue-cwd")) el.remove();
        const text = body.textContent.toLowerCase().replace(/\s/g, "");
        return paths.some((p) =>
          text.includes(p.toLowerCase().replace(/\s/g, "")),
        );
      },
      [tmpdir(), process.env.USERPROFILE],
    );
    assert(!leaked, "Private path outside masked directory");
    const file = prefix + "-" + name + ".png";
    await page.screenshot({
      path: join(evidence, file),
      mask: [page.locator(".queue-cwd")],
      maskColor: "#555964",
    });
    captures.push(file);
  }

  async function exploreGraph() {
    const trigger = button("Dependency graph");
    const graph = dialog("Dependency graph");
    const current = graph.locator("[data-graph-current]");
    const selected = field("Select " + review);
    const visits = [];
    async function visit(id, title) {
      if (visits.length)
        await graph
          .getByRole("button", { name: "Explore #" + id, exact: true })
          .press("Enter");
      await current.filter({ hasText: title }).waitFor();
      visits.push(id);
      noStart();
    }

    await button("Queue (0)").waitFor();
    await selected.check();
    await trigger.press("Enter");
    await graph.waitFor();
    await visit(2, review);
    await capture("graph");
    await visit(1, prepare);
    await visit(2, review);
    await visit(3, publish);
    await visit(2, review);
    await page.keyboard.press("Escape");
    await graph.waitFor({ state: "hidden" });
    await until("graph trigger focus", () =>
      trigger.evaluate((el) => el === document.activeElement),
    );
    await button("Queue (0)").waitFor();
    for (const title of [prepare, review, publish])
      assert.equal(
        await field("Select " + title).isChecked(),
        title === review,
      );
    noStart();
    await selected.uncheck();
    return visits;
  }

  try {
    await launch();
    await button("Board").click();
    await dialog("Task board").getByText("0 of 0 tasks").waitFor();
    await draft(prepare, "original");
    await draft(review, "review", "#1 " + prepare);
    await draft(publish, "publish", "#2 " + review);
    const graphVisits = await exploreGraph();
    await button("Run now " + prepare).click();
    await order(1);
    await button("Remove #1").click();
    await order();
    await button("Close preview").click();
    await field("Select " + review).check();
    await button("Add to queue").click();
    await order(2);
    await preview().locator(".queue-excluded").waitFor();
    await button("Include #1").waitFor();
    await button("Start selected (1)").waitFor();
    await capture("excluded");
    await button("Start selected (1)").click();
    await button("Queue (0)").waitFor();
    await delay(600);
    noStart();
    await field("Select " + review).check();
    await button("Add to queue").click();
    await order(2);

    await button("Include #1").click();
    await order(2, 1);
    await button("Move #1 up").click();
    await order(1, 2);
    await row(1).locator(".queue-grip").dragTo(row(2).locator(".queue-grip"));
    await order(2, 1);
    await button("Remove #1").click();
    await order(2);
    await button("Include #1").click();
    await order(2, 1);
    await button("Close preview").click();
    await button("Edit " + prepare).click();
    await field("Instruction").fill(command("revised"));
    await button("Save draft").click();
    await dialog("Edit task").waitFor({ state: "hidden" });
    await button("Queue (2)").click();
    await order(2, 1);
    const diff = row(1).locator(".queue-changed");
    await diff.waitFor();
    const changes = await diff.textContent();
    assert(changes.includes("original") && changes.includes("revised"));
    const start = button("Start selected (2)");
    assert(await start.isDisabled());
    await capture("changed");
    await button("Remove #1").click();
    await order(2);
    await button("Include #1").click();
    await order(2, 1);
    await button("Move #1 up").click();
    await order(1, 2);
    assert((await row(1).textContent()).includes("revised"));
    await capture("selected");
    noStart();
    await start.click();
    await button("Queue (0)").waitFor();
    await until(
      "selected dependent",
      () =>
        fs.existsSync(log) && fs.readFileSync(log, "utf8").includes("review"),
    );
    await page
      .locator('section[data-state="done"]')
      .getByRole("button", { name: "Edit " + review, exact: true })
      .waitFor();
    await page
      .locator('section[data-state="draft"], section[data-state="blocked"]')
      .getByRole("button", { name: "Edit " + publish, exact: true })
      .waitFor();
    const lines = () => fs.readFileSync(log, "utf8").trim().split(/\r?\n/);
    const dispatches = lines();
    assert.deepEqual(dispatches, ["revised", "review"]);

    await field("Select " + review).check();
    await button("Add to queue").click();
    const reuse = button("Reuse #1 attempt #1");
    await reuse.click();
    await button("Undo reuse #1").click();
    await reuse.click();
    await button("Close preview").click();
    await button("Queue (1)").click();
    await reuse.click();
    await button("Include #1").waitFor({ state: "hidden" });
    await capture("reuse");
    assert.deepEqual(lines(), dispatches);
    await button("Start selected (1)").click();
    await button("Queue (0)").waitFor();
    await until("explicit reuse", () => lines().length >= 3);
    await page
      .locator('[data-task="2"][data-status="done"]')
      .getByText(/Attempt #3/)
      .waitFor();
    await button("Details " + review).click();
    await dialog("Task evidence")
      .getByText("Reused task #1 ← attempt #1")
      .waitFor();
    await button("Close details").click();
    await page.keyboard.press("Escape");
    await dialog("Task board").waitFor({ state: "hidden" });
    await button("Quit").click();
    await until("Quit cleanup", () => app.exitCode !== null);
    assert.equal(app.exitCode, 0);
    const afterReuse = lines();
    assert.deepEqual(afterReuse, ["revised", "review", "review"]);
    return {
      scale,
      runtimes,
      captures,
      graphVisits,
      excluded: 1,
      preventedStaleStart: true,
      selected: [1, 2],
      dispatches,
      afterReuse,
      unselected: 3,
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
const root = fs.mkdtempSync(join(tmpdir(), "canopy-queue-"));
try {
  const results = [];
  for (const scale of [1, 1.5]) results.push(await exercise(root, scale));
  fs.writeFileSync(
    join(evidence, "queue.json"),
    JSON.stringify(results, null, 2) + "\n",
  );
  console.log("Queue selection passed", results);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
