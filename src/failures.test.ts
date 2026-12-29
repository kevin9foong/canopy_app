import { expect, test } from "vitest";
import {
  failed,
  fileFailed,
  imageFailed,
  projectFailed,
  windowLost,
} from "./failures";

test("a failure says what failed, why, and what to do", () => {
  const what = "Could not open a new tab";
  for (const [reason, said] of [
    [
      "window limit reached",
      "Canopy cannot open more windows. Close one, then try again.",
    ],
    [
      "Could not start /bin/fish in /code/app",
      "Could not start /bin/fish in /code/app.",
    ],
    ["Project folder changed: /code/app", "Project folder changed: /code/app."],
    ["unknown pane", "It is closed."],
    [
      "unknown session 4 in this window",
      "It is closed or in another window now.",
    ],
    ["unknown window", "That window is closed."],
    ["session ended", "Its terminal ended."],
    [
      "different repository assignments",
      "That tab is in another project or folder now.",
    ],
    ["Unknown project folder", "The project no longer has that folder."],
    [
      "session launch busy",
      "Another terminal is still starting. Try again in a moment.",
    ],
    // The words of the code say nothing to a person.
    ["invalid split layout", "Try again."],
    [Error("Permission denied (os error 13)"), "Permission denied."],
    [undefined, "Try again."],
  ] as const)
    expect(failed(what, reason)).toBe(`${what}. ${said}`);
  expect(failed(what, "session limit reached (32)")).toBe(
    "32 terminals are open, which is the most Canopy can run. Close one, then try again.",
  );
});

test("each sentence of the runtime that says what to do reaches the person", () => {
  const files = import.meta.glob<string>("./{projects,session,launch}.rs", {
    query: "?raw",
    import: "default",
    eager: true,
  });
  const sentences = Object.values(files).flatMap((text) =>
    [...text.matchAll(/"([^"\\\n]+\. [A-Z][^"\\\n]+)"/g)].map(([, said]) =>
      said.replace(/\{[^}]*\}/g, "/code/app"),
    ),
  );
  expect(sentences).not.toEqual([]);
  for (const said of sentences)
    expect(failed("Could not open a new tab", said)).toContain(said);
});

test("a terminal whose window did not open says how to get it back", () => {
  for (const [platform, way] of [
    ["mac", "click Canopy in the Dock"],
    ["other", "start Canopy again"],
  ] as const)
    expect(windowLost(platform)).toBe(
      `The window did not open. Its terminal still runs: ${way} to open the window.`,
    );
});

test("a project that has the name of another one asks for a new name", () => {
  expect(projectFailed("project name already exists", "Atlas")).toBe(
    "A project named “Atlas” already exists. Choose another name.",
  );
  expect(projectFailed("Cannot access folder /gone", "Atlas")).toBe(
    "Cannot access folder /gone.",
  );
  expect(projectFailed("project limit reached", "Atlas")).toMatch(
    /Delete one, then try again\.$/,
  );
  expect(projectFailed("runtime shutting down", "Atlas")).toBe(
    "Could not save the project. Try again.",
  );
});

test("a file that does not open says where Canopy looked", () => {
  for (const [path, reason, said] of [
    [
      "docs/plan.md",
      "/code/app/docs/plan.md not found",
      "It is not in /code/app/docs. Ask the agent for its full path.",
    ],
    [
      "/plan.md",
      "/plan.md not found",
      "It is not in /. Check that it was not moved or deleted.",
    ],
    [
      "C:\\a\\b.md",
      "C:\\a\\b.md not found",
      "It is not in C:\\a. Check that it was not moved or deleted.",
    ],
    ["notes.md", "/code/notes.md is not a file", "It is not a file."],
    ["big.md", "/code/big.md is larger than 2 MB", "It is larger than 2 MB."],
    [
      "a.md",
      "the folder of this pane is not known",
      "Canopy does not know the folder of this pane. Ask the agent for the full path.",
    ],
    [
      "//host/a.md",
      "Preview does not open network paths",
      "Preview does not open network paths.",
    ],
    ["a.md", "Permission denied (os error 13)", "Permission denied."],
  ])
    expect(fileFailed(path, reason)).toBe(
      `Could not open ${path.split(/[\\/]/).pop()}. ${said}`,
    );
});

test("missing images only name an agent when it is known", () => {
  for (const gone of [
    "Claude Code does not run in this pane",
    "no program runs in this pane",
  ])
    expect(imageFailed(2, gone)).toBe(
      "Could not find image 2 in this pane. Paste it again in the original session.",
    );
  expect(imageFailed(2, "image 2 not found")).toBe(
    "Could not find image 2 in this pane. Paste it again in the original session.",
  );
  expect(imageFailed(2, "Codex image not found")).toBe(
    "Could not find image 2 in this Codex prompt. Paste it again.",
  );
  expect(imageFailed(2, "ambiguous Codex image")).toBe(
    "More than one image could match image 2. Paste it again in Codex.",
  );
  expect(imageFailed(2, "Command pasted_image not found")).toBe(
    "Restart Canopy to open pasted images.",
  );
});
