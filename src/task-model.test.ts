import { expect, test } from "vitest";
import { withModel } from "./task-model";

const model = (id: string, efforts: string[]) => ({
  id,
  name: id,
  other: false,
  efforts,
});
const models = [
  model("", ["low", "high"]),
  model("big", ["low", "high", "ultra"]),
  model("old", []),
];

test("another model keeps the effort only when it has it", () => {
  const ultra = { model: "big", effort: "ultra" };
  expect(withModel({ model: "big", effort: "low" }, "", models)).toEqual({
    effort: "low",
  });
  expect(withModel(ultra, "", models)).toEqual({});
  expect(withModel({ effort: "low" }, "old", models)).toEqual({ model: "old" });
  // Nobody knows what a model has before the agent says so.
  expect(withModel({ model: "big", effort: "low" }, "", [])).toEqual({
    effort: "low",
  });
});

test("a model of Codex comes with its own effort", () => {
  const codex = [...models, { ...model("small", ["low"]), effort: "low" }];
  const own = { model: "small", effort: "low" };
  expect(withModel({}, "small", codex)).toEqual(own);
  expect(withModel({ effort: "ultra" }, "small", codex)).toEqual(own);
});
