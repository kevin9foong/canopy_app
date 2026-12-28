import type { Installed } from "../tests/harness.ts";
import type { AddressInfo } from "node:net";
import type { ChildProcess } from "node:child_process";
import type { Browser } from "playwright-core";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";

function reply(
  response: import("node:http").ServerResponse,
  id: string,
  text: string | null,
) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  const emit = (data: unknown) =>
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

const cards: [string, string, number?][] = [
  ["Request approval", "Request the offline approval."],
  ["Produce finding", "Return the offline finding."],
  ["Review finding", "Review the finding.", 2],
  ["Excluded follow-up", "Publish the finding."],
];

export async function terminal({ exe, cwd, env, port, output }: Installed) {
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
  const requests: number[] = [];
  let waiting = false;
  let failure: unknown;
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
        .filter((i: { role: string }) => i.role === "user")
        .flatMap((i: { content: { text: string }[] }) =>
          i.content.map((p) => p.text),
        );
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
        assert.deepEqual(JSON.parse(prompt.split("\n").at(-1)), {
          "#2 Produce finding": finding,
        });
      } else assert(prompt === cards[id - 1][1]);
      requests.push(id);
      // Keep the source in flight until the approval is visible on the board.
      if (id === 2) await until("Visible approval", () => waiting);
      reply(res, "resp_" + id, id === 1 ? null : id === 2 ? finding : ack!);
    } catch (error) {
      failure ??= error;
      res.writeHead(400).end();
    }
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  let app!: ChildProcess, browser!: Browser;
  async function until<T>(label: string, check: () => T | Promise<T>) {
    const end = Date.now() + 30000;
    while (Date.now() < end) {
      if (failure) throw failure;
      const value = await check();
      if (value) return value as Exclude<typeof value, false | "">;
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
        CANOPY_CODEX_LOCAL_PORT: String((http.address() as AddressInfo).port),
      },
      windowsHide: true,
      stdio: "ignore",
    });
    await once(app, "spawn");
    const url = "http://127.0.0.1:" + port;
    const isApp = (location: string) =>
      /^https?:\/\/tauri\.localhost\//.test(location);
    await until("Installed WebView", () =>
      fetch(url + "/json/list", { signal: AbortSignal.timeout(1200) })
        .then((r) => r.json())
        .then((items) => items.some((t: { url: string }) => isApp(t.url)))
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
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const tasks = () =>
      page.getByRole("dialog", { name: "Tasks", exact: true });
    const panel = (name: string) =>
      tasks().getByRole("complementary", { name, exact: true });
    const card = (id: number) => tasks().locator('[data-task="' + id + '"]');
    const state = async (id: number, ...expected: string[]) =>
      until("Card " + id + " " + expected.join("/"), async () => {
        const current = await card(id).getAttribute("data-status");
        return expected.includes(current!) && current;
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
          (await page.locator(".xterm-rows").textContent())!.replace(/\s/g, ""),
        )?.[1],
      ),
    );
    assert(shellPid !== app.pid && process.kill(shellPid, 0));
    await page.keyboard.press("Control+Shift+b");
    await tasks().getByText("No tasks in Canopy yet").waitFor();
    async function add(index: number) {
      const [title, instruction, source] = cards[index];
      const dir = join(cwd, "task-" + (index + 1));
      mkdirSync(dir);
      await button("New task").click();
      const form = panel("New task");
      await form.getByRole("radio", { name: "Codex" }).check({ force: true });
      await form.getByLabel("What should the agent do?").fill(instruction);
      await form.getByLabel("Folder").fill(dir);
      await form.getByLabel("Name", { exact: true }).fill(title);
      if (source)
        await form
          .getByRole("checkbox", { name: cards[source - 1][0] })
          .check();
      await button("Save task").click();
      await card(index + 1).waitFor();
    }
    for (const index of [0, 1, 2]) await add(index);
    assert.deepEqual<number[]>(requests, []);
    await button("Run 3 tasks").click();
    // This one is not in the run, so it must not start.
    await add(3);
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
    assert(process.kill(shellPid, 0) && process.kill(app.pid!, 0));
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
        .then((items) => items.some((t: { url: string }) => isApp(t.url)))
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
    if (!(await tasks().isVisible()))
      await page.keyboard.press("Control+Shift+b");
    await tasks().waitFor();
    await state(1, "waiting");
    await state(2, "done");
    await state(3, "done");
    await state(1, "waiting");
    const screenshots: string[] = [];
    async function capture(name: string) {
      const file = "managed-" + name + ".png";
      await page.screenshot({
        path: join(output, file),
        mask: [page.getByText(/[a-z]:[\\/]/i)],
        maskColor: "#555964",
      });
      screenshots.push(file);
    }
    await capture("waiting");
    const history = (id: number) =>
      page.evaluate(
        (id: number) =>
          window.__TAURI_INTERNALS__
            .invoke("progress_action", { action: { kind: "details", id } })
            .then((progress) => progress.history),
        id,
      );
    async function inspect(id: number, expected?: string) {
      const [record, ...others] = await history(id);
      assert.equal(others.length, 0);
      if (!expected) return assert.equal(record, undefined);
      assert.equal(record.status, "done");
      const output = record.outputs.find(
        (o: { name: string }) => o.name === "output",
      );
      assert.equal(output.text, expected);
      assert(record.session && record.turn);
      await card(id).locator(".step-card").click();
      await panel(cards[id - 1][0])
        .getByRole("region", { name: "Result" })
        .waitFor();
      return { ...record, attempt: record.id };
    }
    const source = await inspect(2, finding);
    const receiver = await inspect(3, ack);
    await capture("receiver");
    assert.notEqual(source.session, receiver.session);
    await inspect(4);
    await button("1 needs you").click();
    await button("Decline command").click();
    await button("Decline command").waitFor({ state: "hidden" });
    const stopped = await state(1, "interrupted");
    await panel("Request approval")
      .getByText("Operator declined command. Codex confirmed interruption.", {
        exact: true,
      })
      .waitFor();
    await capture("interruption");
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
      sourceAttempt: source.attempt,
      receiverAttempt: receiver.attempt,
      distinctSessions: true,
      nonceOccurrences: 1,
      earlierResultPassedOn: true,
      excludedAttempts: 0,
      handoffWhileDetached: true,
      approvalWhileIndependentWorkCompleted: true,
      stopped,
      operatorDeclineConfirmed: true,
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
