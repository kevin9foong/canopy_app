import { expect, test } from "vitest";
import { taskFailed, whyTask } from "./task-failures";

test("a failure says what did not work and what to do", () => {
  const save = (reason: unknown) =>
    taskFailed("Could not save the task", reason);
  // A reason for a developer is not shown.
  expect(save("database is locked")).toBe(
    "Could not save the task. Try again.",
  );
  expect(whyTask("database is locked")).toBe("");
  expect(save(Error("These tasks would wait for each other"))).toBe(
    "Could not save the task. These tasks would wait for each other.",
  );
  // The queue already says which task cannot run.
  expect(
    taskFailed(
      "Could not run the tasks",
      "“Fix it” cannot run: Choose a folder that exists, by its full path",
    ),
  ).toBe("“Fix it” cannot run: Choose a folder that exists, by its full path.");
});
