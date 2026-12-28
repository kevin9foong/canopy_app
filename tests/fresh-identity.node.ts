import assert from "node:assert/strict";
import test from "node:test";
import { freshIdentity } from "./fresh-identity.ts";

const identity = "PID=31 TOKEN=x SIZE=90x27";
const marker = "FRESH-1";
const echo = "CNP>echo FRESH-1&node p.cjs";

test("a fresh result can replace a stale PID row without increasing the count", () => {
  const before = [identity, echo, marker];
  assert.equal(freshIdentity(before, marker), undefined);
  const after = [...before.slice(1), identity];
  assert.equal(freshIdentity(after, marker), identity);
});

test("reject echoed, clipped, duplicate and nonadjacent markers", () => {
  for (const lines of [
    [echo, identity],
    ["RESH-1", identity],
    ["FRESH-10", identity],
    [marker, identity, marker, identity],
    [marker, "", identity],
    [identity],
  ]) {
    assert.equal(freshIdentity(lines, marker), undefined);
  }
});

test("wait for a complete identity on the very next row", () => {
  for (const line of [
    "PID=a TOKEN=x SIZE=90x27",
    "PID=31 TOKEN= SIZE=90x27",
    "PID=31 TOKEN=x SIZE=90x",
    identity + " extra",
    " " + identity,
  ]) {
    assert.equal(freshIdentity([marker, line, identity], marker), undefined);
  }
});

test("27 rows retain all detached evidence at each of three reopens", () => {
  // cls&echo START-x clears its own command. cmd leaves a blank before each prompt.
  const rows = ["START-x", "", "CNP>"];
  const expected = ["START-x"];
  const grid = () => rows.slice(-27);
  function command(input: string, ...output: string[]) {
    rows[rows.length - 1] += input;
    rows.push(...output, "", "CNP>");
  }
  for (let i = 1; i <= 3; i++) {
    const detached = [1, 2, 3].map((n) => `DETACHED-${i}-${n}`);
    command(`node p.cjs ${i}`, ...detached);
    expected.push(...detached);
    assert.deepEqual(
      grid().filter((line) => /^(START-|DETACHED-)/.test(line)),
      expected,
    );
    const fresh = `FRESH-${i}`;
    assert.equal(freshIdentity(grid(), fresh), undefined);
    command(`echo ${fresh}&node p.cjs`, fresh, identity);
    assert.equal(freshIdentity(grid(), fresh), identity);
  }
  assert.ok(rows.length > 27);
});
