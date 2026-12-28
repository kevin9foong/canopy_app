import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// Git hooks export GIT_DIR and GIT_INDEX_FILE. Drop them so that the fixture
// commands cannot write to the repository under test.
for (const name of Object.keys(process.env))
  if (/^GIT_/i.test(name)) delete process.env[name];

const cargo = process.platform === "win32" ? "cargo.exe" : "cargo";

function addToolchain(checkout: string) {
  mkdirSync(join(checkout, ".tools/cargo/bin"), { recursive: true });
  writeFileSync(join(checkout, ".tools/cargo/bin", cargo), "");
}

function configured(checkout: string) {
  const env = { ...process.env };
  delete env.CARGO_HOME;
  delete env.CARGO_TARGET_DIR;
  const script =
    'import { configure } from "./tools/toolchain.ts"; configure();' +
    "const { CARGO_HOME, CARGO_TARGET_DIR } = process.env;" +
    "console.log(JSON.stringify({ CARGO_HOME, CARGO_TARGET_DIR }));";
  const output = execFileSync(
    process.execPath,
    ["--input-type=module", "-e", script],
    { cwd: checkout, env, encoding: "utf8", windowsHide: true },
  );
  return JSON.parse(output);
}

test("select a toolchain for the main checkout and linked worktrees", (t) => {
  const dir = realpathSync.native(
    mkdtempSync(join(tmpdir(), "canopy-toolchain-")),
  );
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const main = join(dir, "main");
  const linked = join(dir, "linked");
  mkdirSync(join(main, "tools"), { recursive: true });
  cpSync("tools/toolchain.ts", join(main, "tools/toolchain.ts"));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=test", "-c", "user.email=test@localhost", ...args],
      { cwd: main, stdio: "pipe", windowsHide: true },
    );
  git("init");
  git("add", "tools");
  git("-c", "commit.gpgsign=false", "commit", "-m", "fixture");
  git("worktree", "add", linked);

  assert.deepEqual(configured(linked), {}, "system Cargo without .tools");

  addToolchain(main);
  assert.deepEqual(configured(main), {
    CARGO_HOME: join(main, ".tools/cargo"),
    CARGO_TARGET_DIR: join(main, ".tools/verify-target"),
  });
  assert.deepEqual(
    configured(linked),
    {
      CARGO_HOME: join(main, ".tools/cargo"),
      CARGO_TARGET_DIR: join(linked, ".tools/verify-target"),
    },
    "shared toolchain, private build output",
  );

  addToolchain(linked);
  assert.equal(
    configured(linked).CARGO_HOME,
    join(linked, ".tools/cargo"),
    "a worktree's own toolchain wins",
  );
});
