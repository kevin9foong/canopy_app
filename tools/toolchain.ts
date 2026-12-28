import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const windows = process.platform === "win32";
const mac = process.platform === "darwin";
const env = process.env;

// Git keeps ignored files out of a linked worktree, so .tools exists only in
// the main checkout. Share its toolchain. Build output stays in this worktree.
function mainCheckout() {
  try {
    const link = readFileSync(join(root, ".git"), "utf8");
    const gitDir = resolve(root, link.match(/^gitdir: (.+)$/m)![1]);
    const common = readFileSync(join(gitDir, "commondir"), "utf8").trim();
    return dirname(resolve(gitDir, common));
  } catch {
    return root; // .git is a directory in the main checkout
  }
}
const cargo = join("cargo/bin", windows ? "cargo.exe" : "cargo");
const toolRoot = existsSync(join(root, ".tools", cargo))
  ? root
  : mainCheckout();
const local = (...parts: string[]) => join(toolRoot, ".tools", ...parts);

export function configure() {
  if (!existsSync(local(cargo))) return;
  env.CARGO_HOME = local("cargo");
  env.RUSTUP_HOME = local("rustup");
  env.CARGO_TARGET_DIR ||= join(root, ".tools/verify-target");
  const bins = [local("cargo/bin")];
  if (windows) bins.push(local("gcc/mingw64/bin"));
  env.PATH = [...new Set([...bins, ...(env.PATH || "").split(delimiter)])].join(
    delimiter,
  );
}

export function npmCommand(): [string, ...string[]] {
  const cli = local("package/bin/npm-cli.js");
  if (existsSync(cli)) return [process.execPath, cli];
  return windows ? ["cmd.exe", "/d", "/c", "npm"] : ["npm"];
}

function probe(bin: string, ...args: string[]) {
  const result = spawnSync(bin, args, {
    cwd: root,
    windowsHide: true,
    encoding: "utf8",
    timeout: 15000,
    env: {
      ...env,
      CARGO_NET_OFFLINE: "true",
      RUSTUP_AUTO_INSTALL: "0",
      npm_config_offline: "true",
      npm_config_update_notifier: "false",
      npm_config_logs_max: "0",
    },
  });
  return result.status === 0 ? result.stdout.trim() : "";
}

function children(path: string) {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
}

function webview() {
  const fixed = env.WEBVIEW2_BROWSER_EXECUTABLE_FOLDER;
  if (fixed) return existsSync(join(fixed, "msedgewebview2.exe")) && fixed;
  for (const base of [
    env["ProgramFiles(x86)"],
    env.ProgramFiles!,
    env.LOCALAPPDATA,
  ].filter(Boolean)) {
    const dir = join(base!, "Microsoft/EdgeWebView/Application");
    const version = children(dir).find((v) =>
      existsSync(join(dir, v, "msedgewebview2.exe")),
    );
    if (version) return version;
  }
}

function linker(host: string) {
  if (!host) return "";
  const override =
    env[`CARGO_TARGET_${host.toUpperCase().replaceAll("-", "_")}_LINKER`];
  if (override) return probe(windows ? "where.exe" : "which", override);
  if (!host.endsWith("-msvc"))
    return probe(windows ? "gcc" : "cc", "--version");
  // Cargo also locates Visual Studio outside a developer command prompt.
  const vswhere = join(
    env["ProgramFiles(x86)"] || env.ProgramFiles!,
    "Microsoft Visual Studio/Installer/vswhere.exe",
  );
  const arch = { x86_64: "x64", aarch64: "arm64", i686: "x86" }[
    host.split("-")[0]
  ];
  return (
    probe(
      vswhere,
      "-products",
      "*",
      "-find",
      `VC/Tools/MSVC/*/bin/Host*/${arch}/link.exe`,
    ) ||
    probe("where.exe", "link.exe")
      .split(/\r?\n/)
      .find((p) => /\\VC\\/i.test(p))
  );
}

export function doctor() {
  const checks = [];
  function check(name: string, value: unknown, hint: string, missing = "fail") {
    checks.push({
      name,
      status: value ? "pass" : missing,
      detail: value ? (value as string).split(/\r?\n/)[0] : hint,
    });
  }
  const [major, minor] = process.versions.node.split(".").map(Number);
  const supported =
    (major === 20 && minor >= 19) ||
    (major === 22 && minor >= 12) ||
    major > 22;
  check(
    "Node",
    supported && process.version,
    `${process.version} requires replacement with Node ^20.19 or >=22.12 for Vite`,
  );
  check(
    "npm",
    probe(...npmCommand(), "--version"),
    "Install npm or provide .tools/package/bin/npm-cli.js",
  );
  const rust = probe("rustc", "-vV");
  const host = rust.match(/^host: (\S+)/m)?.[1];
  check(
    "rustc",
    host && `${rust.split(/\r?\n/)[0]} (${host})`,
    "Install a Rust toolchain",
  );
  check("cargo", probe("cargo", "--version"), "Install Cargo");
  check(
    "rustfmt",
    probe("cargo", "fmt", "--version"),
    "Add the rustfmt component",
  );
  check(
    "clippy",
    probe("cargo", "clippy", "--version"),
    "Add the clippy component",
  );
  check("linker", linker(host!), "Check the Rust host linker and PATH");
  if (windows)
    check(
      "PowerShell 7",
      probe("pwsh.exe", "-NoProfile", "-Version"),
      "Install PowerShell 7 for native automation",
    );
  check(
    "platform",
    ((windows && host?.includes("-windows-")) ||
      (mac && host?.endsWith("-apple-darwin"))) &&
      process.platform,
    "Use a Windows or macOS host with a matching native Rust toolchain",
  );
  if (windows)
    check(
      "WebView2",
      webview(),
      "Install the WebView2 Runtime or set WEBVIEW2_BROWSER_EXECUTABLE_FOLDER",
    );
  else if (mac) {
    check("macOS", probe("sw_vers", "-productVersion"), "Check macOS version");
    check(
      "Swift",
      probe("xcrun", "swiftc", "--version"),
      "Install Xcode Command Line Tools",
    );
    check(
      "Bash",
      probe("/bin/bash", "--version"),
      "Native fixture needs /bin/bash",
    );
  } else
    checks.push({ name: "WebView2", status: "skip", detail: "Windows only" });

  const { dependencies, devDependencies } = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  );
  const missing = Object.keys({ ...dependencies, ...devDependencies }).filter(
    (name) => !existsSync(join(root, "node_modules", name, "package.json")),
  );
  check(
    "frontend",
    !missing.length && "Direct dependencies present",
    `Bootstrap needed for ${missing.join(", ")}`,
    "warn",
  );
  if (windows || mac) {
    const exe = resolve(
      root,
      env.CARGO_TARGET_DIR || "target",
      windows ? "debug/canopy.exe" : "debug/canopy",
    );
    check(
      "debug build",
      existsSync(exe) && exe,
      "Run bootstrap to build Canopy",
      "warn",
    );
  } else
    checks.push({
      name: "debug build",
      status: "skip",
      detail: "Windows only",
    });
  return { ok: checks.every(({ status }) => status !== "fail"), checks };
}
