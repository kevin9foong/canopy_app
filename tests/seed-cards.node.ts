import assert from "node:assert/strict";
import test from "node:test";
import { seedCards } from "./seed-cards.ts";

test("seed every card once within the setup budget", async () => {
  const batches: number[][] = [];
  await seedCards(
    101,
    (first, last) => batches.push([first, last]),
    () => 0,
  );
  assert.deepEqual(batches, [
    [1, 50],
    [51, 100],
    [101, 101],
  ]);
});

test("reject a late final batch even if the timer callback is delayed", async () => {
  let time = 0;
  await assert.rejects(
    seedCards(
      100,
      () => (time += 90_000),
      () => time,
    ),
    /timeout after 180000ms, 100\/100 cards confirmed/,
  );
});

test("a hung batch times out without starting another batch", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const starts: number[] = [];
  const stalled = Promise.withResolvers<void>();
  const result = seedCards(
    1000,
    (first) => {
      starts.push(first);
      if (first === 1) {
        t.mock.timers.tick(60_000);
        return;
      }
      stalled.resolve();
      return new Promise(() => {});
    },
    Date.now,
  );
  await stalled.promise;
  t.mock.timers.tick(120_000);
  await assert.rejects(
    result,
    /timeout after 180000ms, 50\/1000 cards confirmed/,
  );
  assert.deepEqual(starts, [1, 51]);
});

test("save errors propagate", async () => {
  await assert.rejects(
    seedCards(1000, async () => {
      throw Error("Unexpected board size");
    }),
    /Unexpected board size/,
  );
});
