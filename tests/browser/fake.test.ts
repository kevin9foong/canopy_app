import { expect, test } from "vitest";
import { createFixture } from "./fake";

test("idle poll sleeps until the virtual deadline and output follows byte offsets", async () => {
  const { client, sleep, controls } = createFixture();
  const read = (after: number | null) => client({ kind: "read", after });
  expect(await read(null)).toMatchObject({ reset: true, seq: 8 });
  const calls: string[] = [];
  const poll = sleep(25).then(() => calls.push("awake"));
  controls.output("B", 25);
  controls.output("A", 24);
  controls.output("C", 25);
  controls.advance(24);
  expect(await read(8)).toMatchObject({ bytes: [65], reset: false, seq: 9 });
  expect(calls).toEqual([]);
  controls.advance(1);
  await poll;
  expect(calls).toEqual(["awake"]);
  expect(await read(9)).toMatchObject({ bytes: [66, 67], seq: 11 });
  await client({ kind: "input", data: "é" });
  expect(await read(11)).toMatchObject({ bytes: [195, 169], seq: 13 });
  expect(await read(13)).toMatchObject({ bytes: [], reset: false });
  expect(await read(14)).toMatchObject({ reset: true, seq: 13 });
});

test("invalid time cannot mutate the schedule or another fixture", async () => {
  const { controls, client } = createFixture();
  for (const ms of [-1, NaN, Infinity, 0.5]) {
    expect(() => controls.advance(ms)).toThrow(RangeError);
    expect(() => controls.output("bad", ms)).toThrow(RangeError);
  }
  controls.advance(10);
  expect(await client({ kind: "read", after: 8 })).toMatchObject({ bytes: [] });
  expect(createFixture().controls.inspect()).toEqual({
    now: 0,
    cols: 80,
    sequence: 8,
    requests: [],
  });
});

test("a lost connection rejects IPC while a closed shell reports ended", async () => {
  const { controls, client } = createFixture();
  const read = () => client({ kind: "read", after: null });
  controls.end();
  expect(await read()).toEqual({ kind: "ended" });
  controls.disconnect();
  await expect(read()).rejects.toThrow("disconnected");
  await expect(client({ kind: "input", data: "x" })).rejects.toThrow(
    "disconnected",
  );
});
