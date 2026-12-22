import { expect, test } from "vitest";
import type { Client } from "./client";
import { hasPendingInput, sendInput, watchInput } from "./input";

test("a delayed write wakes only the replacement renderer", async () => {
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const client: Client = async () => {
    await gate;
    return { kind: "ok" };
  };
  const wakes: string[] = [];
  const remove = watchInput(client, () => wakes.push("old"));
  const sent = sendInput(client, "x");
  await Promise.resolve();
  const stop = watchInput(client, () => wakes.push("new"));
  remove();
  resume();
  await sent;
  stop();
  await sendInput(client, "y");
  expect(wakes).toEqual(["new"]);
});

test("a paste stays on its shell and finishes before new input after a switch", async () => {
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const chunks: string[] = [];
  const first: Client = async (request) => {
    if (request.kind !== "input") throw Error("Unexpected request");
    chunks.push(request.data);
    await gate;
    return { kind: "ok" };
  };
  const second: Client = async (request) => {
    expect(request).toEqual({ kind: "input", data: "other" });
    return { kind: "ok" };
  };
  const start = "\x1b[200~" + "a".repeat(8185);
  const end = "🌲\x1b[201~";
  const paste = sendInput(first, start + end);
  await sendInput(second, "other");
  const after = sendInput(first, "next");
  expect(hasPendingInput(first)).toBe(true);
  expect(hasPendingInput(second)).toBe(false);
  expect(chunks).toEqual([start]);
  resume();
  await Promise.all([paste, after]);
  expect(hasPendingInput(first)).toBe(false);
  expect(chunks).toEqual([start, end, "next"]);
});
