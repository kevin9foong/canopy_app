import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { configure, npmCommand } from "./toolchain.ts";
import versionFile from "./release-version.cjs";

const repo = "kevin9foong/canopy_app";
const remote = `https://github.com/${repo}`;
const target = "aarch64-apple-darwin";
const read = (file: string) => readFileSync(file, "utf8").trim();
const gh = (...args: string[]) =>
  execFileSync("gh", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();
const api = (path: string, ...args: string[]) =>
  JSON.parse(
    gh(
      "api",
      "-H",
      "X-GitHub-Api-Version: 2026-03-10",
      `repos/${repo}/${path}`,
      ...args,
    ),
  );
const release = (...args: string[]) => gh("release", ...args, "--repo", repo);

type WorkflowRun = { status: string; conclusion: string | null };
type Asset = {
  id: number;
  url: string;
  name: string;
  state: string;
  size: number;
};
async function waitFor<T>(
  runId: number,
  check: (run: WorkflowRun, path: string) => T,
) {
  const deadline = Date.now() + 2 * 60 * 60 * 1000;
  const path = `actions/runs/${runId}`;
  while (Date.now() < deadline) {
    const run = api(path);
    if (run.status === "completed" && run.conclusion !== "success")
      throw Error(`GitHub release workflow ended with ${run.conclusion}`);
    const result = check(run, path);
    if (result) return result;
    if (run.status === "completed")
      throw Error("Missing Windows build details");
    await sleep(15000);
  }
  throw Error("Timed out waiting for GitHub Actions");
}

function build(
  dir: string,
  tag: string,
  commit: string,
  signing: NodeJS.ProcessEnv,
) {
  function run(cmd: string, args: string[], env = process.env) {
    execFileSync(cmd, args, { cwd: dir, stdio: "inherit", env });
  }
  run("git", ["init", "-q"]);
  run("git", ["fetch", "--depth=1", remote, `refs/tags/${tag}`]);
  const fetched = execFileSync("git", ["rev-parse", "FETCH_HEAD^{commit}"], {
    cwd: dir,
    encoding: "utf8",
  }).trim();
  if (fetched !== commit) throw Error("Release tag moved");
  run("git", ["checkout", "--detach", commit]);
  if ("v" + versionFile.readVersion(read(join(dir, "Cargo.toml"))) !== tag)
    throw Error("Cargo version differs from release tag");
  const npm = npmCommand();
  run(npm[0], [...npm.slice(1), "ci", "--no-audit", "--no-fund"]);
  const identity = process.env.APPLE_SIGNING_IDENTITY || "-";
  const args = [
    "build",
    "--config",
    "tauri.release.conf.json",
    "--target",
    target,
  ];
  if (identity !== "-")
    args.push(
      "--config",
      JSON.stringify({ bundle: { macOS: { hardenedRuntime: true } } }),
    );
  const bundle = join(process.env.CARGO_TARGET_DIR!, target, "release/bundle");
  // Never pick up a signed archive left behind by an earlier version.
  rmSync(bundle, { recursive: true, force: true });
  run(join(dir, "node_modules/.bin/tauri"), [...args, "--", "--locked"], {
    ...process.env,
    ...signing,
    APPLE_SIGNING_IDENTITY: identity,
    CI: "true",
  });

  const archive = join(bundle, "macos/Canopy.app.tar.gz");
  const dmg = join(bundle, "dmg", `Canopy_${tag.slice(1)}_aarch64.dmg`);
  return { archive, dmg, signature: read(archive + ".sig") };
}

function draft(id: string, tag: string): Asset[] {
  const data = api(`releases/${id}`);
  if (!data.draft || data.tag_name !== tag)
    throw Error(`Expected a draft for ${tag}`);
  return data.assets.filter((a: Asset) => a.state === "uploaded" && a.size > 0);
}

function publish(
  dir: string,
  tag: string,
  id: string,
  { archive, dmg, signature }: ReturnType<typeof build>,
) {
  const assets = draft(id, tag);
  const manifest = JSON.parse(
    release("download", tag, "--pattern", "latest.json", "--output", "-"),
  );
  const windows = manifest.platforms?.["windows-x86_64"];
  const base = `${remote}/releases/download/${tag}/`;
  if (manifest.version?.replace(/^v/, "") !== tag.slice(1))
    throw Error(`Expected updater version ${tag}, got ${manifest.version}`);
  // tauri-action uses GitHub's asset API URL. A tag download URL also
  // identifies the installer, but neither may refer to a different asset.
  const installer = assets.find(
    (a) => a.name === `Canopy_${tag.slice(1)}_x64-setup.exe`,
  );
  if (!installer) throw Error("Missing Windows installer");
  if (
    !windows?.signature?.trim() ||
    !windows.url ||
    (windows.url !== installer.url && windows.url !== base + installer.name)
  )
    throw Error("Invalid Windows updater entry for " + installer.name);
  const nsis = manifest.platforms["windows-x86_64-nsis"];
  if (
    nsis &&
    (nsis.url !== windows.url || nsis.signature !== windows.signature)
  )
    throw Error("Windows NSIS updater does not match the installer");
  if (!signature) throw Error("Missing Mac updater signature");
  const mac = { signature, url: base + basename(archive) };
  // A retried draft may still advertise an older universal build.
  for (const key of Object.keys(manifest.platforms))
    if (key.startsWith("darwin-")) delete manifest.platforms[key];
  manifest.platforms["darwin-aarch64"] = mac;
  manifest.platforms["darwin-aarch64-app"] = mac;
  const latest = join(dir, "latest.json");
  writeFileSync(latest, JSON.stringify(manifest, null, 2));
  release("upload", tag, dmg, archive, archive + ".sig", "--clobber");
  release("upload", tag, latest, "--clobber");
  const uploaded = draft(id, tag);
  if (!uploaded.some((a) => a.id === installer.id && a.name === installer.name))
    throw Error("Missing Windows installer");
  for (const file of [dmg, archive, archive + ".sig", latest])
    if (!uploaded.some((a) => a.name === basename(file)))
      throw Error(`Missing ${basename(file)}`);
  release(
    "edit",
    tag,
    "--draft=false",
    tag.includes("-") ? "--prerelease" : "--latest",
  );
  console.log(`Published ${remote}/releases/tag/${tag}`);
}

async function main() {
  const [version = "", ...extra] = process.argv.slice(2);
  if (
    extra.length ||
    (version &&
      !/^(major|minor|patch|\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?)$/.test(version))
  )
    throw Error("Usage: npm run release:local -- [major|minor|patch|1.2.3]");
  if (process.platform !== "darwin") throw Error("Run release:local on macOS");
  const signing: NodeJS.ProcessEnv = {};
  for (const name of [
    "TAURI_SIGNING_PRIVATE_KEY",
    "TAURI_SIGNING_PRIVATE_KEY_PASSWORD",
  ]) {
    if (
      process.env[name] === undefined ||
      (name.endsWith("_KEY") && !process.env[name])
    )
      throw Error(`Set ${name} before starting a release`);
    signing[name] = process.env[name];
    delete process.env[name];
  }
  configure();
  process.env.CARGO_TARGET_DIR = resolve(".tools/release-target");
  execFileSync("rustup", ["target", "add", target], { stdio: "inherit" });
  // Keep concurrent local invocations from sharing bundle files.
  const lock = resolve(".tools/release-local.lock");
  mkdirSync(resolve(".tools"), { recursive: true });
  mkdirSync(lock);
  try {
    await dispatch(version, signing);
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

export async function dispatch(version: string, signing: NodeJS.ProcessEnv) {
  const { workflow_run_id: runId, html_url } = api(
    "actions/workflows/release.yml/dispatches",
    "-f",
    "ref=main",
    "-f",
    "inputs[local_mac]=true",
    "-f",
    `inputs[version]=${version}`,
  );
  console.log(`Waiting for the release tag at ${html_url}`);
  const [, tag, commit, id] = await waitFor(runId, (_, path) =>
    api(path + "/jobs")
      .jobs.map((job: { name: string }) =>
        /^Build windows-2022 (v\d+\.\d+\.\d+(?:-[\w.-]+)?) ([a-f0-9]{40}) (\d+)$/.exec(
          job.name,
        ),
      )
      .find(Boolean),
  );
  console.log(
    `Building ${tag} locally. To retry, run npm run release:local -- ${tag.slice(1)}`,
  );
  const dir = mkdtempSync(join(tmpdir(), "canopy-release-"));
  try {
    const mac = build(dir, tag, commit, signing);
    console.log("Waiting for Windows");
    await waitFor(runId, (run) => run.conclusion === "success");
    // The workflow's concurrency lock ends when Windows finishes.
    const runs = api("actions/workflows/release.yml/runs?per_page=1");
    if (runs.workflow_runs[0]?.id !== runId)
      throw Error("Another release started. Leaving this draft unpublished.");
    publish(dir, tag, id, mac);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
