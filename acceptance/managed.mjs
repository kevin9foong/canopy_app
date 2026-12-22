import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";

function reply(response, id, text) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  const emit = (data) =>
    response.write("data: " + JSON.stringify(data) + "\n\n");
  emit({ type: "response.created", response: { id, status: "in_progress" } });
  const item = text
    ? {
        type: "message",
        id: "msg_" + id,
        role: "assistant",
        phase: "final_answer",
        content: [{ type: "output_text", text, annotations: [] }],
      }
    : {
        type: "function_call",
        name: "exec_command",
        id: "fc_1",
        call_id: "call_fixture",
        arguments: JSON.stringify({
          cmd: "Write-Output CANOPY_APPROVAL",
          sandbox_permissions: "require_escalated",
          justification: "Offline test. Decline this request.",
        }),
      };
  emit({
    type: "response.output_item.added",
    output_index: 0,
    item: { ...item, ...(text ? { content: [] } : { arguments: "" }) },
  });
  if (text)
    emit({
      type: "response.output_text.delta",
      item_id: item.id,
      output_index: 0,
      content_index: 0,
      delta: text,
    });
  emit({ type: "response.output_item.done", output_index: 0, item });
  emit({
    type: "response.completed",
    response: { id, status: "completed", output: [item] },
  });
  response.end();
}

const cards = [
  ["Request approval", "Request the offline approval."],
  ["Produce finding", "Return the offline finding."],
  ["Review finding", "Review {{finding}}.", 2],
  ["Excluded follow-up", "Publish {{finding}}.", 3],
];

export async function terminal({ exe, cwd, env, port, output }) {
  const binary = process.env.CANOPY_CODEX_EXE;
  assert(
    binary &&
      isAbsolute(binary) &&
      /[\\/]codex\.exe$/i.test(binary) &&
      statSync(binary).isFile(),
  );
  const nonce = randomUUID();
  const finding = nonce + "\n東京 🌿 $skill /status {{finding}}";
  const ack = "Finding reviewed";
  const requests = [];
  let waiting = false;
  let failure;
  const http = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/v1/responses")
      return res.writeHead(404).end();
    try {
      assert(!req.headers.authorization && !req.headers["x-api-key"]);
      let body = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        body += chunk;
        assert(body.length <= 4000000);
      }
      const { input } = JSON.parse(body);
      const texts = input
        .filter((i) => i.role === "user")
        .flatMap((i) => i.content.map((p) => p.text));
      const prompt = texts.at(-1);
      const id =
        cards.findIndex(
          ([, instruction]) =>
            prompt === instruction || prompt?.startsWith(instruction + "\n\n"),
        ) + 1;
      assert(
        id && id <= 3 && !requests.includes(id),
        "Unexpected or duplicate turn",
      );
      assert.equal(body.split(nonce).length - 1, id === 3 ? 1 : 0);
      if (id === 3) {
        assert(requests.includes(2));
        assert.deepEqual(JSON.parse(prompt.split("\n").at(-1)), { finding });
      } else assert(prompt === cards[id - 1][1]);
      requests.push(id);
      // Keep the source in flight until the approval is visible on the board.
      if (id === 2) await until("Visible approval", () => waiting);
      reply(res, "resp_" + id, id === 1 ? null : id === 2 ? finding : ack);
    } catch (error) {
      failure ??= error;
      res.writeHead(400).end();
    }
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  let app, browser;
  async function until(label, check) {
    const end = Date.now() + 30000;
    while (Date.now() < end) {
      if (failure) throw failure;
      const value = await check();
      if (value) return value;
      await delay(100);
    }
    throw Error(label + " timed out, requested cards " + requests.join(","));
  }
  try {
    app = spawn(exe, ["--shell", "cmd.exe", "--cwd", cwd], {
      cwd,
      env: {
        ...env,
        CANOPY_MANAGED_CODEX_EXE: binary,
        CANOPY_CODEX_LOCAL_PORT: String(http.address().port),
      },
      windowsHide: true,
      stdio: "ignore",
    });
    await once(app, "spawn");
    const url = "http://127.0.0.1:" + port;
    const isApp = (location) => /^https?:\/\/tauri\.localhost\//.test(location);
    await until("Installed WebView", () =>
      fetch(url + "/json/list", { signal: AbortSignal.timeout(1200) })
        .then((r) => r.json())
        .then((items) => items.some((t) => isApp(t.url)))
        .catch(() => false),
    );
    await delay(650);
    browser = await chromium.connectOverCDP(url, { timeout: 10000 });
    let page = await until("Canopy", () =>
      browser
        .contexts()
        .flatMap((c) => c.pages())
        .find((p) => isApp(p.url())),
    );
    page.setDefaultTimeout(12000);
    await page.bringToFront();
    const button = (name) => page.getByRole("button", { name, exact: true });
    const field = (name) => page.getByLabel(name, { exact: true });
    const combo = (name) => page.getByRole("combobox", { name, exact: true });
    const card = (id) => page.locator('.task-choice[data-task="' + id + '"]');
    const state = async (id, ...expected) =>
      until("Card " + id + " " + expected.join("/"), async () => {
        const current = await card(id).getAttribute("data-status");
        return expected.includes(current) && current;
      });
    await page.waitForFunction(
      () =>
        document.querySelector(".xterm-helper-textarea:focus") &&
        document
          .querySelector(".xterm-cursor")
          ?.parentElement?.textContent.trimEnd() === "CNP>",
    );
    await page.keyboard.type(".\\node.exe p.cjs");
    await page.keyboard.press("Enter");
    const shellPid = await until("Shell PID", async () =>
      Number(
        /PID=(\d+)TOKEN=/.exec(
          (await page.locator(".xterm-rows").textContent()).replace(/\s/g, ""),
        )?.[1],
      ),
    );
    assert(shellPid !== app.pid && process.kill(shellPid, 0));
    await page.keyboard.press("Control+Shift+b");
    await page.getByText("0 of 0 tasks").waitFor();
    for (const [index, [title, instruction, source]] of cards.entries()) {
      const dir = join(cwd, "task-" + (index + 1));
      mkdirSync(dir);
      await button("New task").click();
      await field("Title").fill(title);
      await field("Working directory").fill(dir);
      await combo("Provider").selectOption("codex");
      await page
        .getByRole("textbox", { name: "Instruction", exact: true })
        .fill(instruction);
      if (source) {
        await button("Add input").click();
        await field("Input name").fill("finding");
        await combo("Source task").selectOption(String(source));
        await field("Named output").fill("output");
      }
      await button("Save draft").click();
      await card(index + 1).waitFor();
    }
    for (const [title] of cards.slice(0, 3))
      await field("Select " + title).check();
    await button("Dependency graph").click();
    const graph = page.getByRole("dialog", { name: "Dependency graph" });
    await combo("Explore task").selectOption("3");
    await graph
      .locator("[data-graph-current]")
      .getByText("Review finding")
      .waitFor();
    for (const [id, title] of [
      [2, "Produce finding"],
      [4, "Excluded follow-up"],
    ]) {
      const edge = graph.getByRole("button", {
        name: "Explore #" + id,
        exact: true,
      });
      await edge.getByText(title, { exact: true }).waitFor();
      await edge
        .getByText("Input finding from output", { exact: true })
        .waitFor();
    }
    await graph.screenshot({ path: join(output, "managed-graph.png") });
    await button("Explore #4").click();
    await graph
      .locator("[data-graph-current]")
      .getByText("Excluded follow-up")
      .waitFor();
    await button("Close graph").click();
    assert.equal(await field("Select Excluded follow-up").isChecked(), false);
    assert.deepEqual(requests, []);
    await button("Add to queue").click();
    await combo("Concurrency").selectOption("1");
    assert.deepEqual(
      await page
        .locator("li[data-queued]")
        .evaluateAll((rows) => rows.map((r) => Number(r.dataset.queued))),
      [1, 2, 3],
    );
    assert.deepEqual(requests, []);
    const preview = page.getByRole("dialog", { name: "Queue preview" });
    assert.equal(
      await preview.getByText("Managed Codex", { exact: false }).count(),
      3,
    );
    await preview.screenshot({
      path: join(output, "managed-preview.png"),
      mask: [preview.locator(".queue-cwd")],
      maskColor: "#555964",
    });
    await button("Start selected (3)").click();
    await state(1, "waiting");
    await until("Independent source started", () => requests.includes(2));
    assert.deepEqual(requests, [1, 2]);
    execFileSync(
      "pwsh.exe",
      ["-NoProfile", "-File", "tests/window.ps1", String(app.pid), "close"],
      { windowsHide: true, timeout: 12000 },
    );
    await until("WebView detached", () => page.isClosed());
    await browser.close();
    waiting = true;
    await until("Handoff while detached", () => requests.includes(3));
    assert(process.kill(shellPid, 0) && process.kill(app.pid, 0));
    execFileSync(exe, ["--shell", "cmd.exe", "--cwd", cwd], {
      cwd,
      env,
      windowsHide: true,
      timeout: 15000,
      stdio: "ignore",
    });
    await until("Reopened WebView", () =>
      fetch(url + "/json/list", { signal: AbortSignal.timeout(1200) })
        .then((r) => r.json())
        .then((items) => items.some((t) => isApp(t.url)))
        .catch(() => false),
    );
    browser = await chromium.connectOverCDP(url, { timeout: 10000 });
    page = await until("Reopened page", () =>
      browser
        .contexts()
        .flatMap((c) => c.pages())
        .find((p) => isApp(p.url())),
    );
    await page.bringToFront();
    page.setDefaultTimeout(12000);
    await page
      .locator(".xterm-rows")
      .filter({ hasText: "CNP>" })
      .first()
      .waitFor({ state: "attached" });
    const board = page.getByRole("dialog", { name: "Task board" });
    if (!(await board.isVisible())) await button("Board").click();
    await board.waitFor();
    await state(1, "waiting");
    await state(2, "done");
    await state(3, "done");
    await state(1, "waiting");
    const screenshots = ["managed-graph.png", "managed-preview.png"];
    async function capture(name) {
      const file = "managed-" + name + ".png";
      await page.screenshot({
        path: join(output, file),
        mask: [page.getByText(/[a-z]:[\\/]/i)],
        maskColor: "#555964",
      });
      screenshots.push(file);
    }
    await capture("waiting");
    async function inspect(id, expected, source) {
      await button("Details " + cards[id - 1][0]).click();
      const panel = page.getByRole("dialog", { name: "Task evidence" });
      await panel.waitFor();
      const article = panel.locator("article[data-attempt]");
      assert.equal(await article.count(), expected ? 1 : 0);
      let record;
      if (expected) {
        assert.equal(await article.getByRole("status").innerText(), "done");
        assert.equal(
          await article.locator('pre[aria-label="output"]').textContent(),
          expected,
        );
        const [session, turn] = await article.locator("dd").allTextContents();
        assert(session && turn && session !== "—" && turn !== "—");
        record = {
          session,
          turn,
          attempt: Number(await article.getAttribute("data-attempt")),
        };
        if (source) {
          await article
            .getByText("finding ← attempt #" + source.attempt)
            .waitFor();
          await capture("receiver");
        }
      } else await panel.getByText("No attempts recorded.").waitFor();
      await button("Close details").click();
      await panel.waitFor({ state: "hidden" });
      return record;
    }
    const source = await inspect(2, finding);
    const receiver = await inspect(3, ack, source);
    assert.notEqual(source.session, receiver.session);
    await inspect(4);
    await button("Edit Request approval").click();
    await field("Title").fill("Revised pending request");
    await button("Save draft").click();
    await button("Edit Revised pending request").waitFor();
    assert(
      await button("Decline command").isVisible(),
      "Lost pending request after revision",
    );
    await button("Decline command").click();
    await button("Decline command").waitFor({ state: "hidden" });
    await button("Details Revised pending request").click();
    const declined = page.getByRole("dialog", { name: "Task evidence" });
    await declined
      .getByText("Operator declined command. Codex confirmed interruption.", {
        exact: true,
      })
      .waitFor();
    const stopped = await declined
      .locator("article")
      .getByRole("status")
      .innerText();
    assert.equal(stopped, "interrupted");
    await capture("interruption");
    await button("Close details").click();
    await state(2, "done");
    await state(3, "done");
    await inspect(4);
    await capture("declined");
    await page.keyboard.press("Control+Shift+b");
    assert(process.kill(shellPid, 0));
    await button("Quit").click();
    await until("Quit", () => app.exitCode !== null);
    assert.equal(app.exitCode, 0);
    if (failure) throw failure;
    assert.deepEqual(requests, [1, 2, 3]);
    return {
      runtimePid: app.pid,
      shellPid,
      requests,
      exploredExcludedWithoutSelection: true,
      sourceAttempt: source.attempt,
      receiverAttempt: receiver.attempt,
      distinctSessions: true,
      nonceOccurrences: 1,
      exactNamedInput: true,
      excludedAttempts: 0,
      handoffWhileDetached: true,
      approvalWhileIndependentWorkCompleted: true,
      stopped,
      operatorDeclineConfirmed: true,
      revisedWhileWaiting: true,
      screenshots,
    };
  } finally {
    failure ??= Error("Harness closed");
    if (app?.pid && app.exitCode === null && app.signalCode === null) {
      const exited = once(app, "exit");
      app.kill();
      await exited;
    }
    await browser?.close().catch(() => {});
    http.close();
    http.closeAllConnections();
  }
}
