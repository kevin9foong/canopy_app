import { expect, test, vi } from "vitest";
import type { DraftV1 } from "./board-api";
import { draftFrom, isFromPrompt, nameFrom, nameOf } from "./task-editor";

vi.stubGlobal("document", {
  documentElement: { dataset: { platform: "mac" } },
});

const form = {
  title: " ",
  instruction: "\n  Fix the login test  \nThen stop.",
  images: [{ number: 1, path: "/profile/task-images/1.png" }],
  provider: "claude",
  cwd: " /work ",
  after: [2],
};

test("a task takes its name from the first line of the prompt", () => {
  expect(draftFrom(form, "Canopy").title).toBe("Fix the login test");
  expect(nameOf("x".repeat(200))).toHaveLength(120);
  const goal =
    "Fix the export of the reports page so that it keeps the filters, for ";
  expect(nameOf(goal + "CSV")).not.toBe(nameOf(goal + "XLSX"));
});

test("a shorter name of an earlier version is still from the prompt", () => {
  const instruction = "x".repeat(200);
  const saved = { ...draftFrom({ ...form, instruction }, "Canopy") };
  expect(isFromPrompt(saved)).toBe(true);
  expect(isFromPrompt({ ...saved, title: "x".repeat(59) + "…" })).toBe(true);
  expect(isFromPrompt({ ...saved, title: "Tidy up" })).toBe(false);
});

test("an agent and a command keep the images", () => {
  expect(draftFrom(form, "Canopy").images).toEqual(form.images);
  const command = draftFrom({ ...form, provider: "shell" }, "Canopy");
  expect(command.images).toEqual(form.images);
});

test("the name of a command has the number of an image, not its path", () => {
  const images = [{ number: 2, path: "/my profile/2.png" }];
  const instruction = "open /my\\ profile/2.png";
  const command = { ...form, instruction, images, provider: "shell" };
  const draft = draftFrom(command, "Canopy");
  expect(draft.title).toBe("open [Image #2]");
  // So the form still knows this name as one that nobody typed.
  expect(nameFrom(draft)).toBe(draft.title);
});

test("saving an old task keeps its inputs and gives it a fresh session", () => {
  const old: DraftV1 = {
    ...draftFrom(form, "Canopy"),
    mode: "resume",
    session: "abc",
    workspace: 4,
    checks: ["stdout contains:ok"],
    retries: 2,
    timeoutSeconds: 300,
    inputs: [
      { name: "01", source: 2, output: "output" },
      { name: "02", source: 3, output: "output" },
    ],
  };
  const agent = draftFrom(form, "Canopy", old);
  expect(agent).toMatchObject({ mode: "new", session: "", workspace: null });
  expect(agent.inputs.map((i) => i.name)).toEqual(["01"]);
  expect(agent.checks).toEqual([]);
  expect(agent.retries).toBe(0);
  expect(agent.timeoutSeconds).toBe(14400);
  const command = draftFrom({ ...form, provider: "shell" }, "Canopy", old);
  expect(command).toMatchObject({ checks: old.checks, inputs: [], retries: 2 });
});
