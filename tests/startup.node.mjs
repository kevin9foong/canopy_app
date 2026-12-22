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
    return { json: async () => targets };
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

for (const [cdp, present] of [
  ["untried", []],
  ["unreachable", [owner, webview]],
  ["no-app", [owner, workspace]],
]) {
  test(`report only safe startup stages at 20 seconds when CDP is ${cdp}`, async () => {
    const { options, files, requests, elapsed } = fixture();
    for (const path of present) files.add(path);
    if (cdp === "no-app") {
      options.request = async () => ({ json: async () => [unrelated] });
    }
    await assert.rejects(waitForRelease(options), ({ message }) => {
      assert.match(message, /^Release WebView2 unavailable /);
      assert.doesNotMatch(message, /private-|127\.0\.0\.1|https?:/);
      assert.deepEqual(JSON.parse(message.slice(message.indexOf("{"))), {
        owner: files.has(owner),
        webview: files.has(webview),
        workspace: files.has(workspace),
        cdp,
        window: "startup-error",
      });
      return true;
    });
    assert.equal(elapsed(), 20000);
    if (cdp === "untried") assert.equal(requests.length, 0);
  });
}
