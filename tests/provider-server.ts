import type { AddressInfo } from "node:net";
import type { ChildProcess } from "node:child_process";
// Exercise the installed App Server. Only the Responses endpoint is simulated.
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const root = mkdtempSync(join(tmpdir(), "canopy-server-"));
const cwd = join(root, "project");
const home = join(root, "home");
mkdirSync(cwd);
mkdirSync(home);
let mode = "success";
const requests: string[] = [];
const unique =
  "canopy-" + randomUUID() + "\n東京 🌿 $skill /status {{01.output}}";
let deliveries = 0;
let endpointError: unknown;
const http = createServer((request, response) => {
  if (request.method !== "POST" || request.url !== "/v1/responses") {
    response.writeHead(404).end();
    return;
  }
  const scenario = mode;
  let body = "";
  request.setEncoding("utf8");
  request.on("data", (chunk) => {
    body += chunk;
  });
  request.on("end", () => {
    try {
      const input = JSON.parse(body).input;
      if (scenario === "destination") {
        const texts = input
          .filter(
            (item: { role: string; content: { text: string }[] }) =>
              item.role === "user",
          )
          .flatMap((item: { role: string; content: { text: string }[] }) =>
            item.content.map((part: { text: string }) => part.text),
          );
        assert.equal(texts.filter((text: string) => text === unique).length, 1);
        assert.equal(body.split(unique.split("\n")[0]).length, 2);
        deliveries++;
      } else if (scenario !== "hold" || requests.length < 4) {
        assert(
          input.some(
            (item: { role: string; content: { text: string }[] }) =>
              item.role === "user" &&
              item.content.some(
                (part: { text: string }) =>
                  part.text === "Reply with CANOPY_ACK.",
              ),
          ),
        );
      }
      requests.push(scenario);
    } catch (error) {
      endpointError = error;
    }
  });
  if (mode === "hold") return;
  if (mode === "failure") {
    response.writeHead(400, { "content-type": "application/json" }).end(
      JSON.stringify({
        error: {
          message: "offline fixture rejected",
          type: "invalid_request_error",
          code: "invalid_request",
        },
      }),
    );
    return;
  }
  response.writeHead(200, { "content-type": "text/event-stream" });
  const emit = (data: unknown) =>
    response.write("data: " + JSON.stringify(data) + "\n\n");
  const id = "resp_fixture_" + requests.length;
  const text = scenario === "source" ? unique : "CANOPY_ACK";
  emit({ type: "response.created", response: { id, status: "in_progress" } });
  const item =
    mode === "approval"
      ? {
          type: "function_call",
          name: "exec_command",
          id: "fc_1",
          call_id: "call_fixture",
          arguments: JSON.stringify({ cmd: "Write-Output CANOPY_APPROVAL" }),
        }
      : {
          type: "message",
          id: "msg_" + requests.length,
          role: "assistant",
          phase: "final_answer",
          content: [{ type: "output_text", text, annotations: [] }],
        };
  if (mode === "approval") {
    mode = "hold";
    emit({
      type: "response.output_item.added",
      output_index: 0,
      item: { ...item, arguments: "" },
    });
  } else {
    emit({
      type: "response.output_item.added",
      output_index: 0,
      item: { ...item, content: [] },
    });
    emit({
      type: "response.output_text.delta",
      item_id: item.id,
      output_index: 0,
      content_index: 0,
      delta: text,
    });
  }
  emit({ type: "response.output_item.done", output_index: 0, item });
  emit({
    type: "response.completed",
    response: { id, status: "completed", output: [item] },
  });
  response.end();
});
http.listen(0, "127.0.0.1");
await once(http, "listening");
let child!: ChildProcess;
const observed = [];
const cases: {
  name: string;
  binding: Record<string, unknown>;
  events: unknown[];
  expected: string;
}[] = [];
const messages: Record<string, any>[] = [];
async function waitFor<T>(label: string, test: () => T) {
  const end = Date.now() + 12000;
  while (Date.now() < end) {
    if (endpointError) throw endpointError;
    const found = test();
    if (found) return found;
    if (child.exitCode !== null)
      throw Error("App Server exited during " + label);
    await delay(15);
  }
  throw Error(
    "Timed out: " +
      label +
      "; events: " +
      [...new Set(messages.map((m) => m.method).filter(Boolean))].join(","),
  );
}
let nextId = 0;
function send(message: unknown) {
  child.stdin!.write(JSON.stringify(message) + "\n");
}
async function rpc(method: string, params: unknown) {
  const id = ++nextId;
  send({ id, method, params });
  const reply = await waitFor(method, () =>
    messages.find((m) => m.id === id && !m.method),
  );
  if (reply.error)
    throw Error(
      method +
        " " +
        reply.error.code +
        " " +
        reply.error.message.replaceAll(root, "[temp]").slice(0, 160),
    );
  return reply.result;
}
async function start(approvalPolicy = "on-request") {
  const result = await rpc("thread/start", {
    cwd,
    modelProvider: "fixture",
    model: "gpt-5",
    sandbox: "read-only",
    approvalPolicy,
  });
  assert(result.thread.id);
  return result.thread.id;
}
async function turn(threadId: string, scenario: string, expected: string) {
  mode = scenario;
  const count = requests.length;
  const { turn } = await rpc("turn/start", {
    threadId,
    input: [
      { type: "text", text: "Reply with CANOPY_ACK.", text_elements: [] },
    ],
  });
  const turnId = turn.id;
  await waitFor("local " + scenario, () => requests.length > count);
  if (scenario === "approval") {
    const question = await waitFor("command approval", () =>
      messages.find(
        (m) =>
          m.method === "item/commandExecution/requestApproval" &&
          m.params.threadId === threadId &&
          m.params.turnId === turnId,
      ),
    );
    assert(question.params.itemId);
    send({ id: question.id, result: { decision: "cancel" } });
  }
  if (scenario === "hold") await rpc("turn/interrupt", { threadId, turnId });
  const done = await waitFor("turn completion", () =>
    messages.find(
      (m) =>
        m.method === "turn/completed" &&
        m.params.threadId === threadId &&
        m.params.turn.id === turnId,
    ),
  );
  assert.equal(done.params.turn.status, expected);
  assert(Object.hasOwn(done.params.turn, "error"));
  const final = messages.find(
    (m) =>
      m.method === "item/completed" &&
      m.params.threadId === threadId &&
      m.params.turnId === turnId &&
      m.params.item.type === "agentMessage",
  )?.params.item;
  if (expected === "completed") {
    assert(final?.id?.trim());
    assert.equal(final?.text, "CANOPY_ACK");
    assert.equal(final.phase, "final_answer");
    assert.equal(done.params.turn.error, null);
  } else assert(!final);
  if (expected === "failed") assert(done.params.turn.error);
  const events = [];
  const record = (method: string, params: unknown) =>
    events.push({ attempt: "a", message: { method, params } });
  if (scenario === "approval") {
    events.push({
      attempt: "a",
      message: {
        id: 1,
        method: "item/commandExecution/requestApproval",
        params: { threadId: "s", turnId: "t", itemId: "command" },
      },
    });
    cases.push({
      name: "observed approval request",
      binding: { provider: "codex", session: "s", turn: "t", attempt: "a" },
      events: [...events],
      expected: "approval",
    });
  }
  if (final)
    record("item/completed", {
      threadId: "s",
      turnId: "t",
      item: { id: "i", type: final.type, phase: final.phase, text: final.text },
    });
  record("turn/completed", {
    threadId: "s",
    turn: {
      id: "t",
      status: done.params.turn.status,
      error: done.params.turn.error ? { message: "fixture failure" } : null,
    },
  });
  cases.push({
    name: "observed " + scenario,
    binding: { provider: "codex", session: "s", turn: "t", attempt: "a" },
    events,
    expected: expected === "completed" ? "succeeded" : expected,
  });
  observed.push({
    scenario,
    status: expected,
    final: final?.text,
    phase: final?.phase,
    error: !!done.params.turn.error,
  });
  console.log("turn", scenario, expected);
}
async function handoff() {
  const session = await start();
  const destination = await start();
  assert.notEqual(session, destination);
  const attempt = randomUUID();
  mode = "source";
  const { turn: source } = await rpc("turn/start", {
    threadId: session,
    input: [
      { type: "text", text: "Reply with CANOPY_ACK.", text_elements: [] },
    ],
  });
  const finished = (threadId: string, id: number) =>
    waitFor("bound terminal turn", () =>
      messages.find(
        (m) =>
          m.method === "turn/completed" &&
          m.params.threadId === threadId &&
          m.params.turn.id === id,
      ),
    );
  await finished(session, source.id);
  let resumed = false;
  if (process.argv.includes("--scheduled")) {
    const restored = await rpc("thread/resume", {
      threadId: session,
      cwd,
      modelProvider: "fixture",
      sandbox: "read-only",
      approvalPolicy: "on-request",
    });
    assert.equal(restored.thread.id, session);
    assert.equal(requests.length, 1);
    resumed = true;
  }
  const binding = {
    provider: "codex",
    session,
    turn: source.id,
    attempt,
  };
  const events = messages
    .filter(
      (m) =>
        m.params?.threadId === session &&
        (m.params.turnId === source.id || m.params.turn?.id === source.id),
    )
    .map((message) => ({ attempt: binding.attempt, message }));
  // Only the Rust test can produce the next input. Never persist wire data.
  const lines = createInterface({ input: process.stdin });
  const reply = once(lines, "line", { signal: AbortSignal.timeout(12000) });
  console.log(JSON.stringify({ binding, destination, events }));
  const [line] = await reply;
  lines.close();
  const next = JSON.parse(line);
  assert.deepEqual(next, {
    threadId: destination,
    input: [{ type: "text", text: unique, text_elements: [] }],
  });
  mode = "destination";
  const { turn: target } = await rpc("turn/start", next);
  const done = await finished(destination, target.id);
  assert.equal(done.params.turn.status, "completed");
  assert.equal(done.params.turn.error, null);
  await waitFor("two provider requests", () => requests.length >= 2);
  assert.deepEqual(requests, ["source", "destination"]);
  assert.equal(deliveries, 1);
  assert.equal(
    messages.filter(
      (m) => m.method === "turn/started" && m.params.threadId === destination,
    ).length,
    1,
  );
  console.log(
    JSON.stringify({
      distinctThreads: true,
      turnId: target.id,
      ...(resumed && {
        observations: messages.filter(
          (m) =>
            m.params?.threadId === destination &&
            (m.params.turnId === target.id || m.params.turn?.id === target.id),
        ),
      }),
      resumed,
      deliveries,
      sha256: createHash("sha256").update(unique).digest("hex"),
    }),
  );
}
try {
  writeFileSync(
    join(home, "config.toml"),
    [
      'model_provider = "fixture"',
      'model = "gpt-5"',
      'sandbox_mode = "read-only"',
      "check_for_update_on_startup = false",
      "[analytics]",
      "enabled = false",
      "[model_providers.fixture]",
      'name = "Offline fixture"',
      'base_url = "http://127.0.0.1:' +
        (http.address() as AddressInfo).port +
        '/v1"',
      'wire_api = "responses"',
      "request_max_retries = 0",
      "stream_max_retries = 0",
      "[projects." + JSON.stringify(cwd) + "]",
      'trust_level = "trusted"',
    ].join("\n"),
  );
  const { SystemRoot, ProgramData, ProgramFiles, ComSpec, PATHEXT } =
    process.env;
  child = spawn(
    process.env.CANOPY_CODEX_EXE || "codex.exe",
    ["app-server", "--listen", "stdio://"],
    {
      cwd,
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
      env: {
        SystemRoot,
        ProgramData,
        ProgramFiles,
        ComSpec,
        PATHEXT,
        Path: process.env.Path,
        CODEX_HOME: home,
        HOME: home,
        USERPROFILE: home,
        LOCALAPPDATA: home,
        APPDATA: home,
        TEMP: root,
        TMP: root,
        HTTP_PROXY: "http://127.0.0.1:1",
        HTTPS_PROXY: "http://127.0.0.1:1",
        NO_PROXY: "127.0.0.1",
      },
    },
  );
  await once(child, "spawn");
  createInterface({ input: child.stdout! }).on("line", (line) =>
    messages.push(JSON.parse(line)),
  );
  await rpc("initialize", {
    clientInfo: { name: "canopy_test", version: "0.1.0" },
    capabilities: { experimentalApi: true },
  });
  send({ method: "initialized", params: {} });
  if (process.argv.includes("--handoff")) {
    await handoff();
  } else {
    const threadId = await start();
    await turn(threadId, "success", "completed");
    const objective = "Verify fixture only";
    await rpc("thread/goal/set", {
      threadId,
      objective,
      status: "paused",
      origin: "user",
    });
    const { goal } = await rpc("thread/goal/get", { threadId });
    assert.equal(goal.threadId, threadId);
    assert.equal(goal.objective, objective);
    assert.equal(goal.status, "paused");
    console.log("Matching goal paused");
    observed.push({ scenario: "goal", objective, status: goal.status });
    cases.push({
      name: "observed paused read after prompt",
      binding: { ...cases[0].binding, objective, goalRequest: 42 },
      events: [
        ...cases[0].events,
        {
          attempt: "a",
          message: {
            id: 42,
            result: { goal: { threadId: "s", objective, status: goal.status } },
          },
        },
      ],
      expected: "paused",
    });
    await turn(await start(), "hold", "interrupted");
    await turn(await start(), "failure", "failed");
    await turn(await start("untrusted"), "approval", "interrupted");
    assert.deepEqual(requests, ["success", "hold", "failure", "approval"]);
    mode = "hold";
    const goalThread = await start();
    const active = await rpc("thread/goal/set", {
      threadId: goalThread,
      objective,
      status: "active",
      origin: "user",
    });
    assert.equal(active.goal.status, "active");
    const started = await waitFor("automatic goal turn", () =>
      messages.find(
        (m) => m.method === "turn/started" && m.params.threadId === goalThread,
      ),
    );
    await waitFor("automatic goal request", () => requests.length === 5);
    await rpc("thread/goal/set", {
      threadId: goalThread,
      status: "paused",
      origin: "user",
    });
    const paused = (await rpc("thread/goal/get", { threadId: goalThread }))
      .goal;
    assert.equal(paused.status, "paused");
    assert.equal(paused.objective, objective);
    assert.equal(paused.threadId, goalThread);
    const interrupted = () =>
      messages.find(
        (m) =>
          m.method === "turn/completed" &&
          m.params.threadId === goalThread &&
          m.params.turn.id === started.params.turn.id,
      );
    if (!interrupted())
      await rpc("turn/interrupt", {
        threadId: goalThread,
        turnId: started.params.turn.id,
      });
    assert.equal(
      (await waitFor("goal interrupt", interrupted)).params.turn.status,
      "interrupted",
    );
    assert.equal(
      messages.filter(
        (m) => m.method === "turn/started" && m.params.threadId === goalThread,
      ).length,
      1,
    );
    assert.equal(requests.length, 5);
    observed.push({
      scenario: "active goal",
      automaticTurns: 1,
      reread: paused.status,
    });
    const fixture = "tests/fixtures/providers/observed.json";
    if (process.argv.includes("--record"))
      writeFileSync(fixture, JSON.stringify(cases, null, 2) + "\n");
    else assert.deepEqual(cases, JSON.parse(readFileSync(fixture, "utf8")));
    console.log(JSON.stringify(observed));
  }
} finally {
  if (child?.pid && child.exitCode === null) {
    child.stdin!.end();
    const timeout = setTimeout(() => child.kill(), 3000);
    await once(child, "exit");
    clearTimeout(timeout);
  }
  http.closeAllConnections();
  http.close();
  rmSync(root, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 200,
  });
}
