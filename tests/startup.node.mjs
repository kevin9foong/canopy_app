import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { waitForRelease } from "./startup.mjs";

const owner = join("private-profile", "Canopy", "owner");
const workspace = join("private-profile", "Canopy", "workspace.json");
const webview = join("private-profile", "webview");
const url = "http://127.0.0.1:45678";
const unrelated = { url: "https://private-target.invalid/page" };

function fixture() {
  let elapsed = 0;
  const files = new Set();
  const requests = [];
  const options = {
    owner,
    webview,
    url,
    pid: 42,
    alive: () => true,
    exists: (path) => files.has(path),
    now: () => 31000 + elapsed,
    pause: async (ms) => {
      assert(ms > 0);
      elapsed += ms;
      assert(elapsed <= 20000, "startup exceeded its deadline");
    },
    request: async (address) => {
      requests.push(address);
      throw Error("private-error");
    },
    inspect: (pid) => {
      assert.equal(pid, 42);
      return "startup-error";
    },
  };
  return { options, files, requests, elapsed: () => elapsed };
}

test("poll CDP only after ownership and wait for the app target", async () => {
  const { options, requests, elapsed } = fixture();
  options.exists = (path) => path === owner && elapsed() >= 500;
  options.request = async (address) => {
    requests.push([address, elapsed()]);
    if (requests.length === 1) throw Error("not listening yet");
    const targets = [unrelated];
    if (requests.length === 3) targets.push({ url: "http://tauri.localhost/" });
    return Response.json(targets);
  };
  await waitForRelease(options);
  assert.equal(requests.length, 3);
  for (const [address, time] of requests) {
    assert.equal(address, url + "/json/list");
    assert(time >= 500);
  }
});

test("detect process exit while retrying CDP", async () => {
  const { options, files, requests, elapsed } = fixture();
  files.add(owner);
  options.alive = () => !requests.length;
  await assert.rejects(waitForRelease(options), /exited/);
  assert.equal(requests.length, 1);
  assert(elapsed() < 20000);
});

function refused() {
  throw Error("private-error", { cause: { code: "ECONNREFUSED" } });
}

test("a late app target cannot extend the startup deadline", async () => {
  const { options, files, requests, elapsed } = fixture();
  files.add(owner);
  options.request = async (address) => {
    requests.push(address);
    if (elapsed() < 19900) refused();
    await options.pause(100);
    return Response.json([{ url: "http://tauri.localhost/" }]);
  };
  await assert.rejects(
    waitForRelease(options),
    /"cdp":"timeout","httpSeen":true/,
  );
  assert.equal(elapsed(), 20000);
  assert.equal(requests.length, 200);
});

for (const [cdp, present, httpSeen, request] of [
  ["untried", [], false],
  ["unreachable", [owner, webview], false],
  ["refused", [owner, workspace, webview], false, refused],
  [
    "timeout",
    [owner],
    false,
    () => {
      throw new DOMException("private-error", "TimeoutError");
    },
  ],
  [
    "http-error",
    [owner],
    true,
    () => Response.json([{ url: "http://tauri.localhost/" }], { status: 503 }),
  ],
  ["invalid-json", [owner], true, () => new Response("private-invalid")],
  ["invalid-list", [owner], true, () => Response.json([{ url: 42 }])],
  ["no-app", [owner, workspace], true, () => Response.json([unrelated])],
  [
    "refused",
    [owner],
    true,
    (attempt) => (attempt === 1 ? Response.json([]) : refused()),
  ],
]) {
  test(`report only safe startup stages at 20 seconds when CDP is ${cdp}, httpSeen=${httpSeen}`, async () => {
    const { options, files, requests, elapsed } = fixture();
    for (const path of present) files.add(path);
    if (request) {
      options.request = async (address) => request(requests.push(address));
    }
    await assert.rejects(waitForRelease(options), ({ message }) => {
      assert.match(message, /^Release WebView2 unavailable /);
      assert.doesNotMatch(message, /private-|127\.0\.0\.1|https?:/);
      assert.deepEqual(JSON.parse(message.slice(message.indexOf("{"))), {
        owner: files.has(owner),
        webview: files.has(webview),
        workspace: files.has(workspace),
        cdp,
        httpSeen,
        window: "startup-error",
      });
      return true;
    });
    assert.equal(elapsed(), 20000);
    assert.equal(requests.length, cdp === "untried" ? 0 : 200);
  });
}
