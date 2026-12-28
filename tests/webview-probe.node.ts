import assert from "node:assert/strict";
import test from "node:test";
import { isCanopyPage, probeWebView } from "./webview-probe.ts";

const app = { type: "page", url: "http://tauri.localhost/" };
const other = { type: "page", url: "https://tauri.localhost.invalid/private" };

test("match the exact Canopy hostname on HTTP and HTTPS pages", () => {
  assert.equal(isCanopyPage(app.url), true);
  assert.equal(isCanopyPage("https://tauri.localhost/index.html#pane"), true);
  for (const url of [
    other.url,
    "http://tauri.localhost:8080/",
    "https://tauri.localhost@other.invalid/",
    "https://other.invalid/?next=http://tauri.localhost/",
    "file://tauri.localhost/index.html",
    "tauri.localhost",
  ]) {
    assert.equal(isCanopyPage(url), false, url);
  }
});

test("probe the local target list once with a deadline and no redirects", async () => {
  const calls: { url: string; options: RequestInit }[] = [];
  const result = await probeWebView(45678, async (url, options) => {
    calls.push({ url, options });
    return Response.json([other, app]);
  });
  assert.equal(result, "ready");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://127.0.0.1:45678/json/list");
  assert.equal(calls[0].options.redirect, "manual");
  assert.ok(calls[0].options.signal instanceof AbortSignal);
});

test("distinguish empty lists, unrelated targets and Canopy pages", async () => {
  for (const [targets, expected] of [
    [[], "no-target"],
    [[other], "other-target"],
    [[{ ...app, type: "worker" }], "other-target"],
    [[null, app], "invalid-response"],
  ]) {
    assert.equal(
      await probeWebView(45678, async () => Response.json(targets)),
      expected,
    );
  }
});

test("reject malformed responses and ignore targets in HTTP errors", async () => {
  for (const response of [
    Response.json(app),
    Response.json([null]),
    Response.json([{ url: app.url }]),
    Response.json([{ type: "page", url: 42 }]),
  ]) {
    assert.equal(
      await probeWebView(45678, async () => response),
      "invalid-response",
    );
  }
  assert.equal(
    await probeWebView(45678, async () => new Response("private-invalid")),
    "invalid-json",
  );
  const error = Response.json([app], { status: 503 });
  assert.equal(await probeWebView(45678, async () => error), "http-error");
});

test("report only safe categories for fetch failures", async () => {
  const secret = "private-profile https://private.invalid/";
  const cause = Object.assign(new Error(secret), { code: "ECONNREFUSED" });
  for (const [error, expected] of [
    [new TypeError(secret, { cause }), "refused"],
    [cause, "refused"],
    [new DOMException(secret, "AbortError"), "timeout"],
    [new DOMException(secret, "TimeoutError"), "timeout"],
    [new Error(secret), "transport-error"],
  ]) {
    const result = await probeWebView(45678, async () => {
      throw error;
    });
    assert.equal(result, expected);
  }
});
