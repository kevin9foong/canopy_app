import { expect, test } from "vitest";
import { offer } from "./update-offer";

const found = { version: "1.2.0" };
const available = { kind: "available", version: "1.2.0" };

test("a newer release is offered", () => {
  expect(offer(found, null, null)).toEqual(available);
  expect(offer(null, null, null)).toEqual({ kind: "none" });
});

test("a skipped or postponed version stays hidden", () => {
  expect(offer(found, "1.2.0", null)).toEqual({ kind: "none" });
  expect(offer(found, null, "1.2.0")).toEqual({ kind: "none" });
});

test("a release after the skipped or postponed one is offered", () => {
  expect(offer(found, "1.1.0", null)).toEqual(available);
  expect(offer(found, "1.0.0", "1.1.0")).toEqual(available);
});
