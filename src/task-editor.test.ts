import { expect, test, vi } from "vitest";
import type { DraftV1 } from "./board-api";
import { draftFrom, isSaved, nameOf } from "./task-editor";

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
  expect(nameOf("x".repeat(80))).toHaveLength(60);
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
  expect(draftFrom(command, "Canopy").title).toBe("open [Image #2]");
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

test("a form knows whether it has what is saved", () => {
  const saved = draftFrom({ ...form, images: [] }, "Canopy");
  const again = draftFrom({ ...form, images: [] }, "Canopy", saved);
  expect(isSaved(again, saved)).toBe(true);
  expect(isSaved(again, { ...saved, images: undefined })).toBe(true);
  expect(isSaved({ ...again, title: "Another name" }, saved)).toBe(false);
  // The rules of a task from an earlier version change with a save.
  expect(isSaved(again, { ...saved, mode: "resume" })).toBe(false);
});
