import assert from "node:assert/strict";
import childProcess from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { dispatch } from "../tools/release-local.ts";

// Exercise the complete dispatch-to-publish sequence without GitHub or signing keys.
async function simulate(
  t: import("node:test").TestContext,
  version: string,
  failure?: string,
  useDownloadUrl = false,
) {
  const tag = "v" + version;
  const commit = "a".repeat(40);
  const target = mkdtempSync(join(tmpdir(), "canopy-test-"));
  const previous = process.env.CARGO_TARGET_DIR;
  process.env.CARGO_TARGET_DIR = target;
  const installer = "Canopy_" + version + "_x64-setup.exe";
  const prefix =
    "https://github.com/kevin9foong/canopy_app/releases/download/" + tag + "/";
  const apiUrl =
    "https://api.github.com/repos/kevin9foong/canopy_app/releases/assets/";
  const windows = {
    url: useDownloadUrl ? prefix + installer : apiUrl + 77,
    signature: "windows",
  };
  if (failure === "wrong asset") windows.url = apiUrl + 78;
  const assets = [installer, "latest.json"];
  let manifest!: { platforms: Record<string, typeof windows> }, edit!: string[];
  let built = false;
  t.mock.method(
    childProcess,
    "execFileSync",
    (cmd: string, args: string[], options: { cwd: string }) => {
      if (cmd === "git") {
        if (args[0] === "rev-parse")
          return failure === "moved" ? "b".repeat(40) : commit;
        if (args[0] === "checkout")
          writeFileSync(
            join(options.cwd, "Cargo.toml"),
            `name = "canopy"\nversion = "${version}"`,
          );
        return;
      }
      if (args.includes("ci")) return;
      if (basename(cmd) === "tauri") {
        assert.ok(args.includes("aarch64-apple-darwin"));
        assert.ok(args.includes("--locked"));
        const bundle = join(
          target,
          "aarch64-apple-darwin/release/bundle/macos",
        );
        mkdirSync(bundle, { recursive: true });
        writeFileSync(join(bundle, "Canopy.app.tar.gz.sig"), "mac");
        built = true;
        return;
      }
      assert.equal(cmd, "gh");
      const path = args[3];
      if (args[0] === "api") {
        if (path.endsWith("dispatches")) {
          assert.ok(args.includes("inputs[local_mac]=true"));
          assert.ok(args.includes("ref=main"));
          return JSON.stringify({ workflow_run_id: 99, html_url: "test" });
        }
        if (path.endsWith("/99/jobs"))
          return JSON.stringify({
            jobs: [{ name: `Build windows-2022 ${tag} ${commit} 42` }],
          });
        if (path.endsWith("/runs/99"))
          return JSON.stringify(
            built
              ? {
                  status: "completed",
                  conclusion: failure === "windows" ? "failure" : "success",
                }
              : { status: "in_progress" },
          );
        if (path.endsWith("runs?per_page=1"))
          return JSON.stringify({
            workflow_runs: [{ id: failure === "superseded" ? 100 : 99 }],
          });
        assert.ok(path.endsWith("releases/42"));
        return JSON.stringify({
          draft: failure !== "published",
          tag_name: tag,
          assets: assets.map((name, index) => ({
            name,
            id: manifest && failure === "replaced" ? index + 80 : index + 77,
            url: apiUrl + (index + 77),
            state: "uploaded",
            size: 100,
          })),
        });
      }
      assert.equal(args[2], tag);
      if (args[1] === "download")
        return JSON.stringify({
          version,
          platforms: {
            "windows-x86_64": failure === "metadata" ? {} : windows,
            "windows-x86_64-nsis":
              failure === "nsis" ? { ...windows, url: apiUrl + 78 } : windows,
            "darwin-x86_64": {},
            "darwin-x86_64-app": {},
            "darwin-universal": {},
          },
        });
      if (args[1] === "upload") {
        if (path.endsWith("latest.json"))
          manifest = JSON.parse(readFileSync(path, "utf8"));
        else if (failure !== "upload")
          assets.push(...args.slice(3, 6).map((file) => basename(file)));
        return "";
      }
      assert.equal(args[1], "edit");
      edit = args;
      return "";
    },
  );
  syncBuiltinESMExports();
  try {
    await dispatch(version, {});
    assert.deepEqual(manifest.platforms["windows-x86_64"], windows);
    assert.deepEqual(manifest.platforms["windows-x86_64-nsis"], windows);
    const macKeys = ["darwin-aarch64", "darwin-aarch64-app"];
    assert.deepEqual(
      Object.keys(manifest.platforms)
        .filter((key) => key.startsWith("darwin-"))
        .sort(),
      macKeys,
    );
    assert.ok(assets.includes(`Canopy_${version}_aarch64.dmg`));
    for (const key of macKeys)
      assert.deepEqual(manifest.platforms[key], {
        signature: "mac",
        url: prefix + "Canopy.app.tar.gz",
      });
    assert.ok(edit.includes("--draft=false"));
    assert.ok(
      edit.includes(version.includes("-") ? "--prerelease" : "--latest"),
    );
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    if (previous === undefined) delete process.env.CARGO_TARGET_DIR;
    else process.env.CARGO_TARGET_DIR = previous;
    rmSync(target, { recursive: true, force: true });
    if (failure) assert.equal(edit, undefined);
  }
}
for (const version of ["2.2.0", "2.2.0-rc.1"])
  test("publishes " + version + " with an Apple silicon update", (t) =>
    simulate(t, version),
  );
test("accepts the tagged download URL for the same installer", (t) =>
  simulate(t, "2.2.0", undefined, true));
for (const [failure, reason] of Object.entries({
  moved: /tag moved/,
  windows: /ended with failure/,
  published: /Expected a draft/,
  metadata: /Invalid Windows/,
  "wrong asset": /Invalid Windows/,
  nsis: /Windows NSIS/,
  replaced: /Windows installer/,
  upload: /Missing Canopy/,
  superseded: /Another release/,
}))
  test("does not publish on " + failure, (t) =>
    assert.rejects(simulate(t, "2.2.0", failure), reason),
  );
