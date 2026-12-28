import assert from "node:assert/strict";
import test from "node:test";
import { needsRestart } from "../tools/dev.ts";

test("a change that the running app cannot pick up needs a rebuild", () => {
  for (const path of [
    "src/main.rs",
    "src/session/control.rs",
    "src/shell/zsh/zshenv",
    "src/windows.manifest",
    "scheduler/src/store.rs",
    "orchestration/Cargo.toml",
    "Cargo.toml",
    "Cargo.lock",
    "build.rs",
    "tauri.conf.json",
    "icons/icon.icns",
  ])
    assert.equal(needsRestart(path), "app", path);
});

test("a change to the launcher or its packages needs a new start", () => {
  for (const path of ["dev.mjs", "dev.ts", "tools/dev.ts", "package-lock.json"])
    assert.equal(needsRestart(path), "launcher", path);
});

test("the page and the tests need no restart", () => {
  for (const path of [
    "src/board.tsx",
    "src/update.ts",
    "index.html",
    "tests/handoff.rs",
    "scheduler/tests/queue.rs",
    "GUIDE.md",
  ])
    assert.equal(needsRestart(path), undefined, path);
});
