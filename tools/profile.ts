import type { AddressInfo } from "node:net";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const assigned = new Set();
async function allocatePort() {
  for (let n = 0; n < 10; n++) {
    const listener = createServer().listen(0, "127.0.0.1");
    await once(listener, "listening");
    const { port } = listener.address() as AddressInfo;
    await new Promise((resolve) => listener.close(resolve));
    if (!assigned.has(port)) {
      assigned.add(port);
      return port;
    }
  }
  throw Error("No distinct WebView port");
}

export async function createProfile(
  root: string,
  label: string,
  { debug = true } = {},
) {
  if (!/^[a-z0-9_-]+$/i.test(label)) throw Error("Invalid profile label");
  const output = resolve(root, label);
  await mkdir(output);
  const base = await mkdtemp(join(tmpdir(), "canopy isolated-"));
  const dir = join(base, "profile"),
    cwd = join(base, "fixture");
  let port: number | undefined;
  const dispose = async () => {
    assigned.delete(port);
    await rm(base, {
      recursive: true,
      force: true,
      maxRetries: 15,
      retryDelay: 150,
    });
  };
  try {
    for (const path of [
      dir,
      cwd,
      join(dir, "tmp"),
      join(dir, "local"),
      join(dir, "roaming"),
    ])
      await mkdir(path);
    await copyFile(
      process.execPath,
      join(cwd, process.platform === "darwin" ? "node" : "node.exe"),
    );
    await copyFile("tests/probe.cjs", join(cwd, "p.cjs"));
    const env = platformEnvironment();
    Object.assign(env, {
      CANOPY_TEST: dir,
      CANOPY_ISOLATED: "1",
      HOME: dir,
      LOCALAPPDATA: join(dir, "local"),
      APPDATA: join(dir, "roaming"),
      TEMP: join(dir, "tmp"),
      TMP: join(dir, "tmp"),
      CODEX_HOME: join(dir, "codex"),
      CLAUDE_CONFIG_DIR: join(dir, "claude"),
      WEBVIEW2_USER_DATA_FOLDER: join(dir, "webview"),
    });
    if (debug) {
      port = await allocatePort();
      env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS =
        "--remote-debugging-port=" + port;
    }
    return { dir, cwd, output, port, env, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

// What macOS gives an app that a person opens from Finder. Their login shell
// makes the rest from their own startup files, as it does in the built app.
export function ownShellEnvironment(env = process.env) {
  const own: NodeJS.ProcessEnv = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" };
  for (const key of [
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "TMPDIR",
    "SSH_AUTH_SOCK",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "__CF_USER_TEXT_ENCODING",
  ])
    if (env[key]) own[key] = env[key];
  return own;
}

export function platformEnvironment() {
  if (process.platform === "darwin")
    return { PATH: process.env.PATH, LANG: "en_US.UTF-8" };
  // Inherit only platform discovery settings. No account or API environment.
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    "SystemRoot",
    "windir",
    "SystemDrive",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "ProgramW6432",
    "ProgramData",
    "CommonProgramFiles",
    "CommonProgramFiles(x86)",
    "ComSpec",
    "PATHEXT",
    "Path",
    "OS",
    "PROCESSOR_ARCHITECTURE",
    "NUMBER_OF_PROCESSORS",
    "PUBLIC",
    "ALLUSERSPROFILE",
    "WEBVIEW2_BROWSER_EXECUTABLE_FOLDER",
    // WebView2 requires the Windows account's real profile at startup.
    // The child shell receives a disposable USERPROFILE in debug builds.
    "USERPROFILE",
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}
