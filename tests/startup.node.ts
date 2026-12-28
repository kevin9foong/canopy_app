import type { Page } from "playwright-core";
import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { waitForWebView, waitForPrompt } from "./startup.ts";

const owner = join("private-profile", "Canopy", "owner");
const workspace = join("private-profile", "Canopy", "workspace.json");
const webview = join("private-profile", "webview");
const url = "http://127.0.0.1:45678";
const unrelated = { type: "page", url: "https://private-target.invalid/page" };

function fixture() {
  let elapsed = 0;
  const files = new Set();
  const requests: (string | [string, number])[] = [];
  const options: Parameters<typeof waitForWebView>[0] = {
    owner,
    webview,
    port: 45678,
    pid: 42,
    alive: () => true,
    exists: (path: string) => files.has(path),
    now: () => 31000 + elapsed,
    pause: async (ms: number) => {
      assert(ms > 0);
      elapsed += ms;
      assert(elapsed <= 20000, "startup exceeded its deadline");
    },
    request: async (address: string) => {
      requests.push(address);
      throw Error("private-error");
    },
    inspect: (pid: number) => {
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
    if (requests.length === 3)
      targets.push({ type: "page", url: "http://tauri.localhost/" });
    return Response.json(targets);
  };
  await waitForWebView(options);
  assert.equal(requests.length, 3);
  for (const [address, time] of requests as [string, number][]) {
    assert.equal(address, url + "/json/list");
    assert(time >= 500);
  }
});

test("detect process exit while retrying CDP", async () => {
  const { options, files, requests, elapsed } = fixture();
  files.add(owner);
  options.alive = () => !requests.length;
  await assert.rejects(waitForWebView(options), /exited/);
  assert.equal(requests.length, 1);
  assert(elapsed() < 20000);
});

function refused(): never {
  throw Error("private-error", { cause: { code: "ECONNREFUSED" } });
}

test("a late app target cannot extend the startup deadline", async () => {
  const { options, files, requests, elapsed } = fixture();
  files.add(owner);
  options.request = async (address) => {
    requests.push(address);
    if (elapsed() < 19900) refused();
    await options.pause!(100);
    return Response.json([{ type: "page", url: "http://tauri.localhost/" }]);
  };
  await assert.rejects(
    waitForWebView(options),
    /"cdp":"timeout","httpSeen":true/,
  );
  assert.equal(elapsed(), 20000);
  assert.equal(requests.length, 200);
});

for (const [cdp, present, httpSeen, request] of [
  ["untried", [], false],
  ["transport-error", [owner, webview], false],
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
    () =>
      Response.json([{ type: "page", url: "http://tauri.localhost/" }], {
        status: 503,
      }),
  ],
  ["invalid-json", [owner], true, () => new Response("private-invalid")],
  ["invalid-response", [owner], true, () => Response.json([{ url: 42 }])],
  ["other-target", [owner, workspace], true, () => Response.json([unrelated])],
  [
    "refused",
    [owner],
    true,
    (attempt: number) => (attempt === 1 ? Response.json([]) : refused()),
  ],
] as const) {
  test(`report only safe startup stages at 20 seconds when CDP is ${cdp}, httpSeen=${httpSeen}`, async () => {
    const { options, files, requests, elapsed } = fixture();
    for (const path of present) files.add(path);
    if (request) {
      options.request = async (address) => request(requests.push(address));
    }
    await assert.rejects(waitForWebView(options), ({ message }) => {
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

test("unrelated pages and workers cannot satisfy startup", async () => {
  const { options, files, requests } = fixture();
  files.add(owner);
  options.request = async (address) => {
    requests.push(address);
    if (requests.length === 1)
      return Response.json([
        { type: "page", url: "https://example.invalid/tauri.localhost" },
      ]);
    if (requests.length === 2)
      return Response.json([
        { type: "worker", url: "http://tauri.localhost/" },
      ]);
    return Response.json([{ type: "page", url: "http://tauri.localhost/" }]);
  };
  await waitForWebView(options);
  assert.equal(requests.length, 3);
});

test("concurrent reopen records initial responses and disk markers without paths", async () => {
  const { options, files, requests, elapsed } = fixture();
  files.add(owner);
  files.add(join("private-profile", "Canopy", "destroyed"));
  options.profile = "right";
  options.reopen = true;
  options.request = async (address) => {
    requests.push(address);
    return requests.length === 1 ? Response.json([]) : refused();
  };
  await assert.rejects(waitForWebView(options), ({ message }) => {
    assert.match(message, /^Concurrent WebView2 unavailable /);
    assert.doesNotMatch(message, /private-|127\.0|https?:/);
    const info = JSON.parse(message.slice(message.indexOf("{")));
    assert.deepEqual(info.counts, { "no-target": 1, refused: 199 });
    assert.equal(info.profile, "right");
    assert.equal(info.reopen, true);
    assert.equal(info.destroyed, true);
    assert.equal(info.startupError, false);
    assert.equal(info.open, false);
    assert.equal(info.httpSeen, true);
    return true;
  });
  assert.equal(elapsed(), 20000);
});

test("concurrent prompt polls independently of paint and requires keyboard focus", async () => {
  const doc = {
    visibilityState: "visible",
    hasFocus: () => true,
    activeElement: {
      classList: { contains: (() => false) as (name: string) => boolean },
    },
    querySelector: (): { parentElement: { textContent: string } } | null => ({
      parentElement: { textContent: "private prompt" },
    }),
  };
  const run = (fn: (doc: Document) => unknown) =>
    fn(doc as unknown as Document);
  const page = {
    waitForFunction: async (
      fn: (doc: typeof document) => unknown,
      _arg: unknown,
      options: { timeout: number },
    ) => {
      assert.deepEqual(options, { polling: 100, timeout: 8000 });
      assert.equal(run(fn), false);
      doc.querySelector = () => ({ parentElement: { textContent: "CNP> " } });
      assert.equal(run(fn), false);
      doc.activeElement.classList.contains = (name: string) =>
        name === "xterm-helper-textarea";
      assert.equal(run(fn), true);
      doc.querySelector = () => null;
      assert.equal(run(fn), false);
    },
  };
  await waitForPrompt(page as unknown as Page, "left", 0, "before");
  doc.querySelector = () => ({
    parentElement: { textContent: "private window" },
  });
  await assert.rejects(
    waitForPrompt(
      {
        waitForFunction: async () => {
          throw Error("private browser");
        },
        evaluate: async (fn: (doc: Document) => unknown) => run(fn),
      } as unknown as Page,
      "right",
      1,
      "after",
    ),
    ({ message }) => {
      assert.doesNotMatch(message, /private/);
      assert.deepEqual(JSON.parse(message.slice(message.indexOf("{"))), {
        label: "right",
        probe: 1,
        phase: "after",
        state: {
          visible: true,
          focused: true,
          input: true,
          cursor: true,
          prompt: false,
        },
      });
      return true;
    },
  );
});
