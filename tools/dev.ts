import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { ownShellEnvironment } from "./profile.ts";
import { npmCommand } from "./toolchain.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const mac = process.platform === "darwin";
// Read before configure() adds the build toolchain to this process, so that
// the terminals in the app do not get it.
const appEnvironment = mac ? ownShellEnvironment() : { ...process.env };

// A build with no custom-protocol feature loads the page from Vite. Its own
// target folder keeps it away from the debug build that the scenarios use.
const target = resolve(root, ".tools/dev-target");
const built = join(target, "debug", mac ? "canopy" : "canopy.exe");
// Run a copy, because Windows cannot replace a program that runs. macOS shows
// the name of this file in the Dock and the menu bar.
const running = resolve(
  root,
  ".tools/dev",
  mac ? "Canopy Dev" : "Canopy Dev.exe",
);

// Other checkouts and build output live in these folders.
const unwatched = new Set([".claude", ".tools", "dist", "gen", "target"]);
const inside = (path: string) => relative(root, path).split(sep);

const restarts: [string, RegExp][] = [
  [
    "launcher",
    /^(?:dev\.(?:mjs|ts)|tools\/(?:dev|toolchain|profile)\.ts|package-lock\.json)$/,
  ],
  [
    "app",
    /^(?:(?:src|orchestration\/src|scheduler\/src)\/.+\.rs|src\/shell\/.+|src\/windows\.manifest|icons\/.+|(?:.+\/)?Cargo\.toml|Cargo\.lock|build\.rs|tauri\.conf\.json)$/,
  ],
];

/** What must start again to pick up a change to this file, if anything. */
export function needsRestart(path: string) {
  const file = inside(resolve(root, path)).join("/");
  return restarts.find(([, files]) => files.test(file))?.[0];
}

function packagesAreOld() {
  const installed = join(root, "node_modules/.package-lock.json");
  return (
    !existsSync(installed) ||
    statSync(join(root, "package-lock.json")).mtimeMs >
      statSync(installed).mtimeMs
  );
}

async function run(bin: string, args: string[], env = process.env) {
  const child = spawn(bin, args, {
    cwd: root,
    env,
    stdio: ["ignore", "inherit", "inherit"],
    windowsHide: true,
  });
  const [code] = await once(child, "exit");
  if (code !== 0) throw Error(`${bin} ${args.join(" ")} failed`);
}

async function installPackages() {
  const [bin, ...args] = npmCommand();
  await run(bin, [...args, "ci", "--no-audit", "--no-fund"]);
}

const build = () =>
  run("cargo", ["build", "--no-default-features"], {
    ...process.env,
    CARGO_TARGET_DIR: target,
  });

async function serve(changed: (path: string) => void) {
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: false,
    root,
    clearScreen: false,
    optimizeDeps: { entries: ["index.html"] },
    server: {
      // The address in devUrl of tauri.conf.json.
      port: 1420,
      strictPort: true,
      watch: { ignored: (path) => unwatched.has(inside(path)[0]) },
    },
  });
  server.watcher.on("all", (_event, path) => changed(path));
  try {
    return await server.listen();
  } catch (error) {
    await server.close();
    throw error;
  }
}

export async function dev() {
  // The same folder as in run() of src/main.rs.
  const profile = join(
    mac
      ? join(appEnvironment.HOME!, "Library/Application Support")
      : appEnvironment.LOCALAPPDATA!,
    "Canopy Dev",
  );
  const signal = (name: string) => writeFileSync(join(profile, name), "");

  let app: ChildProcess;
  let building = false;
  // The app was told to quit so that the new build can take its place.
  let replacing = false;
  const told = new Set();

  function changed(path: string) {
    const what = needsRestart(path);
    if (!what || told.has(what)) return;
    told.add(what);
    console.log(
      `\n${relative(root, path)} changed. When you are ready, ${
        what === "app"
          ? "type r and press Enter to rebuild and restart"
          : "press Ctrl+C and run node dev.ts dev again"
      }. That ends the running terminals.`,
    );
  }

  function start() {
    mkdirSync(dirname(running), { recursive: true });
    mkdirSync(profile, { recursive: true });
    // macOS ends a signed program whose file was written over in place.
    rmSync(running, { force: true });
    copyFileSync(built, running);
    const loader = "WebView2Loader.dll";
    if (existsSync(join(dirname(built), loader)))
      copyFileSync(
        join(dirname(built), loader),
        join(dirname(running), loader),
      );
    rmSync(join(profile, "quit"), { force: true });
    // Ctrl+C here must not reach the app before it saves the workspace.
    app = spawn(running, [], {
      env: appEnvironment,
      detached: true,
      stdio: ["ignore", "inherit", "inherit"],
    });
    app.on("exit", (code) => {
      if (!replacing) process.exit(code ?? 1);
      replacing = false;
      start();
    });
  }

  async function restart() {
    if (building) return;
    if (packagesAreOld()) {
      console.log(
        "The packages changed. Press Ctrl+C and run node dev.ts dev again.",
      );
      return;
    }
    building = true;
    told.delete("app");
    try {
      await build();
      replacing = true;
      signal("quit");
    } catch (error) {
      console.error(
        `${(error as Error).message}. The running app stays as it was.`,
      );
    } finally {
      building = false;
    }
  }

  // Vite holds the packages open, so install them before it loads.
  if (packagesAreOld()) await installPackages();
  const server = await serve(changed);
  try {
    await build();
  } catch (error) {
    await server.close();
    throw error;
  }
  start();
  // However this process ends, the app must not stay with no page server.
  process.on("exit", () => {
    if (app.exitCode === null && !app.signalCode) signal("quit");
  });
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"])
    process.on(name, () => {
      replacing = false;
      signal("quit");
    });
  console.log(
    "Canopy Dev is running. A change to the page shows at once and keeps your terminals.\nPress Enter to reopen a closed window. Type r and press Enter to rebuild and restart. Press Ctrl+C to quit.",
  );
  createInterface({ input: process.stdin }).on("line", (line) => {
    if (line.trim() === "r") void restart();
    else signal("open");
  });
}
