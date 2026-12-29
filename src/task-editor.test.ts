import { expect, test, vi } from "vitest";
import type { CardV1, DraftV1 } from "./board-api";
import {
  agentAfter,
  draftFrom,
  isFromPrompt,
  isSaved,
  nameFrom,
  nameOf,
} from "./task-editor";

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
  ignored: [],
  passOn: " ",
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

test("a task after a command starts with the last agent", () => {
  const card = (id: number, provider: string, after: number[] = []) =>
    ({
      id,
      draft: draftFrom({ ...form, provider, after }, "Canopy"),
    }) as CardV1;
  const agents = ["claude", "codex", "shell"];
  const chain = [card(1, "codex"), card(2, "shell", [1]), card(3, "claude")];
  expect(agentAfter(1, chain, agents)).toBe("codex");
  expect(agentAfter(2, chain, agents)).toBe("codex");
  // With no agent in the chain, the last one of the project.
  const alone = [card(1, "codex"), card(2, "codex"), card(3, "shell")];
  expect(agentAfter(3, alone, agents)).toBe("codex");
  expect(agentAfter(3, [alone[2]], agents)).toBe("claude");
  // Windows without the local Codex runs only commands.
  expect(agentAfter(2, chain, ["shell"])).toBe("shell");
  expect(agentAfter(undefined, chain, agents)).toBe("claude");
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

test("a task says what it takes and what it passes on", () => {
  const usual = draftFrom(form, "Canopy");
  expect(usual.passOn).toBeUndefined();
  expect(usual.ignores).toBeUndefined();
  const own = { ...form, ignored: [2, 9], passOn: " The failing tests\n" };
  const old = {
    ...usual,
    inputs: [{ name: "01", source: 2, output: "output" }],
  };
  expect(draftFrom(own, "Canopy", old)).toMatchObject({
    dependencies: [2],
    inputs: [],
    passOn: "The failing tests",
    ignores: [2],
  });
  const both = draftFrom({ ...own, after: [2, 3] }, "Canopy");
  expect(both.ignores).toEqual([2]);
  // There is nothing to leave out, and a later chain starts as usual.
  const first = draftFrom({ ...own, after: [] }, "Canopy");
  expect(first.ignores).toBeUndefined();
  const command = draftFrom({ ...own, provider: "shell" }, "Canopy");
  expect(command.passOn).toBeUndefined();
  expect(command.ignores).toBeUndefined();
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

test("an agent gets the model and effort of its task, and a command gets none", () => {
  const choice = { model: "sonnet", effort: "low" };
  expect(draftFrom({ ...form, choice }, "Canopy")).toMatchObject(choice);
  const command = draftFrom({ ...form, provider: "shell", choice }, "Canopy");
  expect([command.model, command.effort]).toEqual([undefined, undefined]);
  // A task of an earlier version has neither, and has no change.
  const { model: _, effort: __, ...earlier } = draftFrom(form, "Canopy");
  expect(isSaved(draftFrom(form, "Canopy"), earlier)).toBe(true);
  expect(isSaved(draftFrom({ ...form, choice }, "Canopy"), earlier)).toBe(
    false,
  );
});
