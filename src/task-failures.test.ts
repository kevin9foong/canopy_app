import { expect, test } from "vitest";
import { taskFailed, whyTask } from "./task-failures";

test("a failure says what did not work and what to do", () => {
  const save = (reason: unknown) =>
    taskFailed("Could not save the task", reason);
  // A reason for a developer is not shown.
  expect(save("missing task or stale revision")).toBe(
    "Could not save the task. Try again.",
  );
  expect(whyTask("missing task or stale revision")).toBe("");
  // The words of SQLite have a cause that a person can do something about.
  expect(whyTask(Error("database is locked"))).toBe(
    "Another program uses the task data. Try again in a moment.",
  );
  expect(save(Error("These tasks would wait for each other"))).toBe(
    "Could not save the task. These tasks would wait for each other.",
  );
  // The queue already says which task cannot run.
  expect(
    taskFailed(
      "Could not run the tasks",
      "“Fix it” cannot run: The folder /work/gone does not exist. Choose another one",
    ),
  ).toBe(
    "“Fix it” cannot run: The folder /work/gone does not exist. Choose another one.",
  );
});
