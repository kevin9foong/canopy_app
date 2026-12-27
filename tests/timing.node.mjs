import assert from "node:assert/strict";
import test from "node:test";
import { installTiming } from "./timing.mjs";

const base = "http://ipc.localhost/";
const url = base + "session_terminal";
const input = { kind: "input", data: "synthetic input" };
const read = { after: 3 };
// A frame as ReplyV1::packed in src/session.rs writes it.
const packed = (bytes, reset = false) =>
  Uint8Array.from([reset ? 1 : 0, 30, 0, 100, 0, 9, 0, 0, 0, ...bytes]);
const empty = {
  inputStart: null,
  inputAck: null,
  firstOutput: null,
  resetCount: 0,
  readCount: 0,
};

function fixture() {
  let now = 100;
  const calls = [];
  const fetch = (address, options) => {
    const pending = Promise.withResolvers();
    calls.push({ address, options, ...pending });
    return pending.promise;
  };
  const target = { performance: { now: () => now }, fetch };
  const trace = installTiming(target);
  function send(request, id = "pane") {
    const options = (body) => ({ method: "POST", body: JSON.stringify(body) });
    return request === read
      ? target.fetch(base + "session_output", options({ id, ...read }))
      : target.fetch(url, options({ id, request }));
  }
  async function frame(bytes, reset = false, id = "pane") {
    const response = send(read, id);
    const value = packed(bytes, reset);
    calls.at(-1).resolve(new Response(value));
    assert.deepEqual(
      new Uint8Array(await (await response).arrayBuffer()),
      value,
    );
  }
  trace.begin("pane");
  return {
    trace,
    target,
    fetch,
    calls,
    send,
    frame,
    tick: (ms) => (now += ms),
  };
}

test("measure fetch acknowledgement and first parsed output without recording terminal data", async () => {
  const { trace, calls, send, frame, tick } = fixture();
  const unrelated = send(input, "other");
  calls.at(-1).resolve(Response.json(null));
  await unrelated;
  tick(2);
  const ack = send(input);
  tick(4);
  calls.at(-1).resolve(Response.json(null));
  await ack;
  tick(1);
  await frame([1], true, "other");
  await frame([]);
  const pending = send(read);
  calls.at(-1).resolve(new Response(packed([65])));
  const response = await pending;
  tick(5);
  assert.equal(new Uint8Array(await response.arrayBuffer()).at(-1), 65);
  tick(3);
  await frame([66], true);
  assert.deepEqual(trace.finish(), {
    inputStart: 2,
    inputAck: 6,
    firstOutput: 12,
    firstReset: 15,
    resetCount: 1,
    readCount: 3,
  });
});

test("late acknowledgements and frame parsing cannot enter a new sample for the same pane", async () => {
  const { trace, calls, send, tick } = fixture();
  const ack = send(input);
  const pending = send(read);
  calls[1].resolve(new Response(packed([1], true)));
  const response = await pending;
  tick(5);
  trace.begin("pane");
  calls[0].resolve(Response.json(null));
  await ack;
  await response.arrayBuffer();
  assert.deepEqual(trace.finish(), empty);
});

test("disposing restores fetch while pending reads still reach the caller", async () => {
  const { trace, target, fetch, calls, send } = fixture();
  const pending = send(read);
  const sample = trace.finish();
  const before = { ...sample };
  trace.dispose();
  assert.equal(target.fetch, fetch);
  const value = packed([7], true);
  calls[0].resolve(new Response(value));
  assert.deepEqual(new Uint8Array(await (await pending).arrayBuffer()), value);
  assert.deepEqual(sample, before);
});

test("malformed bodies pass through unchanged and rejected input gets no acknowledgement", async () => {
  const { trace, target, calls, send, tick } = fixture();
  const options = { method: "POST", body: "{" };
  const forwarded = target.fetch(url, options);
  assert.equal(calls[0].address, url);
  assert.deepEqual(calls[0].options, options);
  calls[0].resolve(Response.json("ok"));
  assert.equal(await (await forwarded).json(), "ok");
  tick(3);
  const failed = send(input);
  const error = new Error("offline");
  calls[1].reject(error);
  await assert.rejects(failed, (reason) => reason === error);
  assert.deepEqual(trace.finish(), { ...empty, inputStart: 3 });
});

test("switch time and destination reset stay ordered on one clock", async () => {
  const { trace, target, calls, tick, frame } = fixture();
  tick(2);
  const pending = target.fetch("http://ipc.localhost/pane_action", {
    method: "POST",
    body: JSON.stringify({ action: { kind: "select", id: "pane" } }),
  });
  tick(17);
  calls[0].resolve(Response.json({}));
  await pending;
  tick(4);
  await frame([1], true);
  assert.deepEqual(trace.finish(), {
    ...empty,
    switchStart: 2,
    switchAck: 19,
    firstReset: 23,
    firstOutput: 23,
    readCount: 1,
    resetCount: 1,
  });
});

test("background output and unrelated pane actions cannot stand in for the expected echo", async () => {
  const { trace, calls, target, send, tick, frame } = fixture();
  trace.begin("pane", 100, 23);
  const unrelated = target.fetch("http://ipc.localhost/pane_action", {
    method: "POST",
    body: JSON.stringify({ action: { kind: "resize" } }),
  });
  calls[0].resolve(Response.json({}));
  await unrelated;
  const ack = send(input);
  calls[1].resolve(Response.json(null));
  await ack;
  tick(1);
  await frame([65]);
  tick(3);
  await frame([...Buffer.from("ECHO2")]);
  tick(2);
  await frame([...Buffer.from("3")]);
  assert.deepEqual(trace.finish(), {
    ...empty,
    readCount: 3,
    inputStart: 0,
    inputAck: 0,
    firstOutput: 1,
    echoFrame: 6,
  });
});

test("an empty reset breaks a partial echo but later fragments still combine", async () => {
  const { trace, calls, send, tick, frame } = fixture();
  trace.begin("pane", 100, 23);
  const ack = send(input);
  calls[0].resolve(Response.json(null));
  await ack;
  tick(1);
  await frame([...Buffer.from("ECHO2")]);
  tick(1);
  await frame([], true);
  tick(1);
  await frame([...Buffer.from("3")]);
  tick(1);
  await frame([...Buffer.from("ECHO2")]);
  tick(1);
  await frame([...Buffer.from("3")]);
  assert.deepEqual(trace.finish(), {
    ...empty,
    inputStart: 0,
    inputAck: 0,
    firstOutput: 1,
    firstReset: 2,
    resetCount: 1,
    readCount: 5,
    echoFrame: 5,
  });
});

test("a hidden page rejects the run but keeps partial measurements and restores fetch", async () => {
  const { metrics } = await import("./metrics.mjs");
  const { runInNewContext } = await import("node:vm");
  const { target: pageWindow, fetch, trace } = fixture();
  pageWindow.canopyTiming = trace;
  const info = {
    noisyIds: [1, 2, 3, 4],
    cleanIds: Array.from({ length: 16 }, (_, i) => 5 + i),
    cardCount: 1000,
  };
  let capture;
  const page = {
    async evaluate(fn, args) {
      const scope = {
        window: pageWindow,
        document: {
          hidden: true,
          addEventListener() {},
          removeEventListener() {},
        },
        requestAnimationFrame(callback) {
          capture = callback;
          return 1;
        },
        cancelAnimationFrame() {},
        args,
      };
      const started = runInNewContext("(" + fn.toString() + ")(args)", scope);
      capture(0);
      await started;
      pageWindow.bench92.timing.push({ id: 1, ms: 7 });
      pageWindow.bench92.stop();
    },
  };
  await assert.rejects(metrics({ page, info }), /WebView hidden/);
  assert.equal(pageWindow.fetch, fetch);
  assert.equal(pageWindow.bench92.timing[0].ms, 7);
});
