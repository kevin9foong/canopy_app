// Offline shape probe only. Schema support does not establish runtime behavior.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Schema = {
  title?: string;
  type: string | string[];
  properties: Record<string, Schema>;
  required: string[];
  oneOf: Schema[];
  anyOf: Schema[];
  items: Schema;
  enum: string[];
  $ref?: string;
};
function check({
  definitions: root,
}: {
  definitions: Record<string, Schema> & { v2: Record<string, Schema> };
}) {
  const v2 = root.v2;
  const methods: string[] = [];
  function method(group: string, name: string, ref: string) {
    const entry = root[group].oneOf.find((e: Schema) =>
      e.properties.method.enum.includes(name),
    );
    assert(entry, name);
    assert.equal(entry.properties.params.$ref, "#/definitions/" + ref, name);
    if (group !== "ServerNotification")
      assert(entry.required.includes("id"), name);
    methods.push(name);
  }
  function required(schema: Schema, ...keys: string[]) {
    for (const key of keys) {
      assert(
        schema.required?.includes(key) && schema.properties[key],
        (schema.title ?? "object") + " requires " + key,
      );
    }
    return schema.properties;
  }
  function ref(field: Schema, type: string) {
    assert.equal(field.$ref, "#/definitions/v2/" + type);
  }
  function nullableRef(field: Schema, type: string) {
    ref(
      field.anyOf.find((option: Schema) => option.$ref)!,
      type,
    );
    assert(field.anyOf.some((option: Schema) => option.type === "null"));
  }
  for (const [name, type] of Object.entries({
    "thread/start": "ThreadStart",
    "thread/resume": "ThreadResume",
    "turn/start": "TurnStart",
    "turn/interrupt": "TurnInterrupt",
    "thread/goal/set": "ThreadGoalSet",
    "thread/goal/get": "ThreadGoalGet",
  }))
    method("ClientRequest", name, "v2/" + type + "Params");
  for (const [name, type] of Object.entries({
    "turn/started": "TurnStarted",
    "turn/completed": "TurnCompleted",
    "item/completed": "ItemCompleted",
    error: "Error",
    "thread/goal/updated": "ThreadGoalUpdated",
  }))
    method("ServerNotification", name, "v2/" + type + "Notification");

  assert(v2.ThreadStartParams.properties.cwd.type.includes("string"));
  required(v2.ThreadResumeParams, "threadId");
  for (const response of [v2.ThreadStartResponse, v2.ThreadResumeResponse])
    ref(required(response, "thread").thread, "Thread");
  required(v2.Thread, "id");
  const input = required(v2.TurnStartParams, "threadId", "input").input;
  ref(input.items, "UserInput");
  required(
    v2.UserInput.oneOf.find((e: Schema) =>
      e.properties.type.enum.includes("text"),
    )!,
    "text",
    "type",
  );
  ref(required(v2.TurnStartResponse, "turn").turn, "Turn");
  required(v2.TurnInterruptParams, "threadId", "turnId");
  assert.equal(v2.TurnInterruptResponse.type, "object");
  for (const event of [
    v2.TurnStartedNotification,
    v2.TurnCompletedNotification,
  ])
    ref(required(event, "turn", "threadId").turn, "Turn");
  const turn = required(v2.Turn, "id", "status", "items");
  ref(turn.status, "TurnStatus");
  ref(turn.items.items, "ThreadItem");
  nullableRef(turn.error, "TurnError");
  ref(
    required(v2.ErrorNotification, "threadId", "turnId", "error", "willRetry")
      .error,
    "TurnError",
  );
  required(v2.TurnError, "message");
  assert.deepEqual(v2.TurnStatus.enum.toSorted(), [
    "completed",
    "failed",
    "inProgress",
    "interrupted",
  ]);
  ref(
    required(v2.ItemCompletedNotification, "item", "threadId", "turnId").item,
    "ThreadItem",
  );
  const message = v2.ThreadItem.oneOf.find((e: Schema) =>
    e.properties.type.enum.includes("agentMessage"),
  );
  nullableRef(required(message!, "id", "text", "type").phase, "MessagePhase");
  const phases = v2.MessagePhase.oneOf.flatMap((e: Schema) => e.enum);
  assert(phases.includes("final_answer"));

  const set = required(v2.ThreadGoalSetParams, "threadId");
  assert(set.objective.type.includes("string"));
  nullableRef(set.status, "ThreadGoalStatus");
  required(v2.ThreadGoalGetParams, "threadId");
  ref(required(v2.ThreadGoalSetResponse, "goal").goal, "ThreadGoal");
  nullableRef(v2.ThreadGoalGetResponse.properties.goal, "ThreadGoal");
  ref(
    required(v2.ThreadGoalUpdatedNotification, "threadId", "goal").goal,
    "ThreadGoal",
  );
  ref(
    required(v2.ThreadGoal, "threadId", "objective", "status").status,
    "ThreadGoalStatus",
  );
  assert.deepEqual(v2.ThreadGoalStatus.enum.toSorted(), [
    "active",
    "blocked",
    "budgetLimited",
    "complete",
    "paused",
    "usageLimited",
  ]);

  for (const type of ["CommandExecution", "FileChange", "Permissions"]) {
    const stem = type + "RequestApproval";
    method(
      "ServerRequest",
      "item/" + type[0].toLowerCase() + type.slice(1) + "/requestApproval",
      stem + "Params",
    );
    required(root[stem + "Params"], "threadId", "turnId", "itemId");
    const response = root[stem + "Response"];
    if (type === "Permissions") {
      required(root[stem + "Params"], "permissions");
      required(response, "permissions");
    } else {
      const decision = type + "ApprovalDecision";
      assert.equal(
        required(response, "decision").decision.$ref,
        "#/definitions/" + decision,
      );
      for (const value of ["accept", "decline", "cancel"])
        assert(
          root[decision].oneOf.some((e: Schema) => e.enum?.includes(value)),
          decision + " " + value,
        );
    }
  }
  return {
    methods,
    phases,
    turnStatuses: v2.TurnStatus.enum,
    goalStatuses: v2.ThreadGoalStatus.enum,
  };
}

const home = mkdtempSync(join(tmpdir(), "canopy-schema-"));
try {
  function codex(...args: string[]) {
    const run = spawnSync(process.env.CANOPY_CODEX_EXE || "codex.exe", args, {
      cwd: home,
      env: { ...process.env, CODEX_HOME: home },
      encoding: "utf8",
      windowsHide: true,
      timeout: 30000,
    });
    assert.equal(
      run.status,
      0,
      "Codex " +
        args[0] +
        " failed " +
        ((run.error as NodeJS.ErrnoException)?.code ?? run.status),
    );
    return run.stdout.trim();
  }
  const version = codex("--version");
  assert.match(version, /^codex-cli \d+\.\d+\.\d+[\w.-]*$/);
  codex(
    "app-server",
    "generate-json-schema",
    "--experimental",
    "--out",
    "schema",
  );
  const file = "codex_app_server_protocol.schemas.json";
  const data = readFileSync(join(home, "schema", file));
  const sha256 = createHash("sha256").update(data).digest("hex");
  console.log(
    JSON.stringify({
      version,
      experimental: true,
      file,
      sha256,
      ...check(JSON.parse(data.toString())),
    }),
  );
} finally {
  rmSync(home, { recursive: true, force: true, maxRetries: 3 });
}
