import { expect, test } from "vitest";
import { withModel, withOwn } from "./task-model";

const model = (id: string, efforts: string[]) => ({
  id,
  name: id,
  other: false,
  efforts,
});
const models = [
  model("small", ["low", "high"]),
  model("big", ["low", "high", "ultra"]),
  model("old", []),
];

test("another model keeps the effort only when it has it", () => {
  const low = { model: "big", effort: "low" };
  const ultra = { model: "big", effort: "ultra" };
  expect(withModel(low, "small", models)).toEqual({
    model: "small",
    effort: "low",
  });
  expect(withModel(ultra, "small", models)).toEqual({ model: "small" });
  expect(withModel(low, "old", models)).toEqual({ model: "old" });
  // Nobody knows what a model has before the agent says so.
  expect(withModel(low, "small", [])).toEqual({
    model: "small",
    effort: "low",
  });
});

test("the agent fills in only what a person did not choose", () => {
  const own = { model: "big", effort: "high" };
  expect(withOwn({}, own)).toEqual(own);
  expect(withOwn({ effort: "low" }, own)).toEqual({ ...own, effort: "low" });
  expect(withOwn({ model: "old" }, { model: "old", effort: "" })).toEqual({
    model: "old",
  });
  expect(withOwn({}, undefined)).toEqual({});
});
