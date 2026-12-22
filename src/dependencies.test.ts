import { expect, it } from "vitest";
import type { CardV1, DraftV1 } from "./board-api";
import { dependencyEdges, neighborhood } from "./dependencies";

function card(id: number, overrides: Partial<DraftV1> = {}): CardV1 {
  return {
    id,
    revision: 1,
    state: "Draft",
    reason: "",
    draft: {
      title: "Task " + id,
      instruction: "Review",
      project: "FormSG",
      cwd: "",
      provider: "codex",
      mode: "new",
      session: "",
      dependencies: [],
      inputs: [],
      workspace: null,
      checks: [],
      retries: 0,
      timeoutSeconds: 60,
      ...overrides,
    },
  };
}

it("groups repeated links by source while retaining ordered reasons", () => {
  const { draft } = card(10, {
    dependencies: [7, 2, 7],
    inputs: [
      { name: "plan", source: 7, output: "proposal" },
      { name: "notes", source: 7, output: "review" },
    ],
    workspace: 7,
    mode: "continue",
    session: "7",
  });
  expect([...dependencyEdges(draft)]).toEqual([
    [
      7,
      [
        "Prerequisite",
        "Input plan from proposal",
        "Input notes from review",
        "Workspace",
        "Continue session",
      ],
    ],
    [2, ["Prerequisite"]],
  ]);
});

it.each(["existing", "resume"])(
  "ignores numeric %s session IDs and references in instruction text",
  (mode) => {
    const { draft } = card(2, {
      mode,
      session: "1",
      instruction: "Read {{1.output}}",
    });
    expect(dependencyEdges(draft).size).toBe(0);
  },
);

it("keeps missing sources visible alongside resolved incoming links", () => {
  const source = card(9);
  const target = card(3, { dependencies: [42], workspace: 9 });
  expect(neighborhood([target, source], 3)).toStrictEqual({
    incoming: [
      { id: 42, card: undefined, labels: ["Prerequisite"] },
      { id: 9, card: source, labels: ["Workspace"] },
    ],
    outgoing: [],
  });
});

it("shows direct cross-project consumers once each in board order", () => {
  const review = card(8, {
    project: "Highway",
    inputs: [{ name: "plan", source: 1, output: "proposal" }],
    workspace: 1,
  });
  const followup = card(3, { mode: "continue", session: "1" });
  const cards = [review, card(1), card(5, { dependencies: [8] }), followup];
  expect(neighborhood(cards, 1)).toEqual({
    incoming: [],
    outgoing: [
      {
        id: 8,
        card: review,
        labels: ["Input plan from proposal", "Workspace"],
      },
      { id: 3, card: followup, labels: ["Continue session"] },
    ],
  });
});

it("keeps both directions of a cycle separate without changing board data", () => {
  const a = card(1, { workspace: 2 });
  const b = card(2, { dependencies: [1] });
  const cards = [a, b];
  const before = structuredClone(cards);
  const links = neighborhood(cards, 1);
  expect(links).toEqual({
    incoming: [{ id: 2, card: b, labels: ["Workspace"] }],
    outgoing: [{ id: 2, card: b, labels: ["Prerequisite"] }],
  });
  links.incoming[0].labels.push("local change");
  expect(neighborhood(cards, 1).incoming[0].labels).toEqual(["Workspace"]);
  expect(cards).toEqual(before);
});

it("returns only immediate neighbors deep in a 10,000-card chain", () => {
  const cards = Array.from({ length: 10000 }, (_, i) =>
    card(i + 1, { dependencies: i ? [i] : [] }),
  );
  const { incoming, outgoing } = neighborhood(cards, 9000);
  expect(incoming.map((link) => link.id)).toEqual([8999]);
  expect(outgoing.map((link) => link.id)).toEqual([9001]);
});
