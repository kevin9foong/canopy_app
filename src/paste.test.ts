import { expect, test } from "vitest";
import type { Client } from "./client";
import { hasPendingInput, sendInput } from "./input";
import { pasteable, pastedLines, pasteReads } from "./paste";

test("a paste of several lines runs them only without bracketed paste", () => {
  expect(pastedLines("rm -rf build\nnpm run deploy\n", false)).toBe(
    "rm -rf build\nnpm run deploy",
  );
  expect(pastedLines("a\r\nb", false)).toBe("a\r\nb");
  expect(pastedLines("a\r\nb", true)).toBeUndefined();
  // One line runs as it does when a person types it.
  for (const one of ["npm test", "npm test\n", "\n  npm test  \r\n\n", "\n"])
    expect(pastedLines(one, false)).toBeUndefined();
});

function clipboard() {
  let resolve!: (value: string) => void;
  let reject!: (reason: Error) => void;
  const pending = new Promise<string>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { load: () => pending, resolve, reject };
}

function shell() {
  const writes: string[] = [];
  const client: Client = async (request) => {
    if (request.kind !== "input") throw Error("Unexpected request");
    writes.push(request.data);
    return { kind: "ok" };
  };
  return { client, writes };
}

// Drain the promise queue without waiting on the provider or counting microtasks.
function nextTurn() {
  return new Promise<void>((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      port2.close();
      resolve();
    };
    port2.postMessage(null);
  });
}

test("a pasted control character becomes a space, and text stays as it is", () => {
  // One pass is enough: no removal can join two halves to a new mark.
  for (const text of [
    "a\x1b[201~echo owned\n",
    "a\x1b[20\x1b[201~1~echo owned\n",
    "a\x9b201~echo owned\n",
  ])
    expect(pasteable(text)).not.toMatch(/[\x1b\x9b]/);
  expect(pasteable("a\x1b[201~b")).toBe("a [201~b");
  expect(pasteable("\x00\x03\x04\x15\x7f")).toBe("     ");
  const plain = "\tif x:\r\n  東京 é 👩‍💻 [201~\n";
  expect(pasteable(plain)).toBe(plain);
});

test("blur releases every pending paste and the following key before clipboard completion", async () => {
  const reads = pasteReads();
  const { client, writes } = shell();
  const first = clipboard();
  const second = clipboard();
  const a = reads.read(first.load);
  const b = reads.read(second.load);
  const sent = Promise.all([
    sendInput(client, a),
    sendInput(client, b),
    sendInput(client, "k"),
  ]);
  await nextTurn();
  expect(writes).toEqual([]);
  reads.cancel();
  reads.cancel();
  await nextTurn();
  expect(writes).toEqual(["k"]);
  expect(hasPendingInput(client)).toBe(false);
  await expect(Promise.all([a, b])).resolves.toEqual(["", ""]);
  await sent;

  const fresh = clipboard();
  const resumed = sendInput(client, reads.read(fresh.load));
  first.resolve("stale");
  second.reject(Error("late denial"));
  await nextTurn();
  expect(hasPendingInput(client)).toBe(true);
  fresh.resolve("fresh");
  await nextTurn();
  expect(writes).toEqual(["k", "fresh"]);
  await resumed;
});

test("out-of-order clipboard completions preserve paste and key order", async () => {
  const reads = pasteReads();
  const { client, writes } = shell();
  const first = clipboard();
  const second = clipboard();
  const sent = Promise.all([
    sendInput(client, reads.read(first.load)),
    sendInput(client, "k"),
    sendInput(client, reads.read(second.load)),
  ]);
  second.resolve("two");
  await nextTurn();
  expect(writes).toEqual([]);
  first.resolve("one");
  await nextTurn();
  expect(writes).toEqual(["one", "k", "two"]);
  await sent;
});

test("an active clipboard failure reaches the caller", async () => {
  const reads = pasteReads();
  const source = clipboard();
  const failure = Error("denied");
  const result = reads.read(source.load);
  source.reject(failure);
  await expect(Promise.race([result, nextTurn()])).rejects.toBe(failure);
});
