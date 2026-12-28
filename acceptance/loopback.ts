import type { AddressInfo } from "node:net";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { delimiter, dirname, isAbsolute, join } from "node:path";

function launcher(cwd: string, binary: string, base: string) {
  const { SystemRoot, ProgramFiles, ProgramData, ComSpec, PATHEXT } =
    process.env;
  const env = {
    SystemRoot,
    windir: SystemRoot,
    ProgramFiles,
    ProgramData,
    ComSpec,
    PATHEXT,
    Path: [dirname(binary), join(SystemRoot!, "System32"), SystemRoot].join(
      delimiter,
    ),
    HTTP_PROXY: "http://127.0.0.1:1",
    HTTPS_PROXY: "http://127.0.0.1:1",
    ALL_PROXY: "http://127.0.0.1:1",
    NO_PROXY: "127.0.0.1",
  };
  const config = [
    'model_provider = "fixture"',
    'model = "gpt-5"',
    'sandbox_mode = "read-only"',
    'approval_policy = "on-request"',
    "check_for_update_on_startup = false",
    "[analytics]",
    "enabled = false",
    "[history]",
    'persistence = "none"',
    "[projects." + JSON.stringify(cwd) + "]",
    'trust_level = "trusted"',
    "[model_providers.fixture]",
    'name = "Canopy offline probe"',
    'wire_api = "responses"',
    "request_max_retries = 0",
    "stream_max_retries = 0",
    'base_url = "' + base,
  ].join("\n");
  return `
const { spawnSync } = require("node:child_process");
const { mkdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const env = ${JSON.stringify(env)};
let slot = "source";
try {
  mkdirSync(join(__dirname, slot));
} catch (error) {
  if (error.code !== "EEXIST") throw error;
  slot = "destination";
  mkdirSync(join(__dirname, slot));
}
const home = join(__dirname, slot);
for (const key of ["CODEX_HOME","USERPROFILE","HOME","APPDATA","LOCALAPPDATA"]) env[key] = home;
env.TEMP=env.TMP=__dirname;
writeFileSync(join(home,"config.toml"), ${JSON.stringify(config)} + slot + '/v1"', {flag:"wx"});
const child = spawnSync(${JSON.stringify(binary)}, ["--no-daemon"], { cwd: __dirname, env, stdio: "inherit" });
process.exitCode = child.status ?? 1;
`;
}

function reply(
  response: import("node:http").ServerResponse,
  id: string,
  text?: string,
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

function outcome(
  input: { type: string; call_id?: string; output?: unknown }[],
) {
  const results = input.filter(
    (item) =>
      item.type === "function_call_output" && item.call_id === "call_fixture",
  );
  if (!results.length) return "missing-result";
  if (results.length !== 1) return "multiple-results";
  const output = JSON.stringify(results[0].output ?? "");
  if (/CANOPY_APPROVAL|exited with code 0/i.test(output)) return "executed";
  if (
    /reject(ed|ion).*user|user.*(reject|declin|denied)|declined by user/i.test(
      output,
    )
  )
    return "declined";
  if (/abort|cancel|interrupt/i.test(output)) return "interrupted";
  return "unknown-result";
}

// The caller owns the fresh disposable cwd and drives both TUIs via the PTY.
export async function fixture(cwd: string, codexExe: string) {
  assert(
    isAbsolute(codexExe) &&
      /[\\/]codex\.exe$/i.test(codexExe) &&
      statSync(codexExe).isFile(),
  );
  const nonce = "CANOPY_" + randomBytes(4).toString("hex").toUpperCase();
  const requests: string[] = [];
  const auxiliary: unknown[] = [];
  const prefix = "/" + randomBytes(16).toString("hex") + "/";
  const server = createServer(async (req, res) => {
    const source = req.url === prefix + "source/v1/responses";
    const destination = req.url === prefix + "destination/v1/responses";
    if (req.method !== "POST" || !(source || destination))
      return res.writeHead(404).end();
    try {
      let body = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        body += chunk;
        assert(body.length <= 4_000_000);
      }
      const { input, text } = JSON.parse(body);
      const texts = input
        .filter(
          (item: { role: string; content: { text: string }[] }) =>
            item.role === "user",
        )
        .flatMap((item: { role: string; content: { text: string }[] }) =>
          item.content.map((part: { text: string }) => part.text),
        );
      if (
        !input.some(
          (i: { type: string }) => i.type === "function_call_output",
        ) &&
        !texts.some((t: string) =>
          ["CANOPY_FIRST", "CANOPY_CONTINUE", nonce].includes(t),
        ) &&
        text?.format &&
        /title/i.test(texts.at(-1))
      ) {
        auxiliary.push({
          title: source ? "source" : "destination",
          nonceOccurrences: body.split(nonce).length - 1,
        });
        return reply(
          res,
          "aux_" + auxiliary.length,
          JSON.stringify({ title: "Offline test" }),
        );
      }
      if (source && !requests.length && texts.at(-1) === "CANOPY_FIRST") {
        requests.push("approval");
        return reply(res, "resp_1");
      }
      if (source && requests.length === 1 && requests[0] === "approval") {
        requests.push(outcome(input));
        return reply(res, "resp_2", nonce);
      }
      if (
        destination &&
        requests.length === 2 &&
        texts.at(-1) === nonce &&
        body.split(nonce).length === 2
      ) {
        requests.push("received");
        return reply(res, "resp_3", "CANOPY_RECEIVED");
      }
    } catch {
      // Do not retain or print provider inputs.
    }
    requests.push("unexpected");
    res.writeHead(400).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const close = () =>
    new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  try {
    const base =
      "http://127.0.0.1:" + (server.address() as AddressInfo).port + prefix;
    writeFileSync(join(cwd, "launch.cjs"), launcher(cwd, codexExe, base), {
      flag: "wx",
    });
    return { requests, close, nonce, auxiliary };
  } catch (error) {
    await close();
    throw error;
  }
}
