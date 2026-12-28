import fs from "node:fs";
import { join, delimiter, dirname, isAbsolute } from "node:path";
import assert from "node:assert/strict";
export function prepareProvider(dir: string) {
  const { SystemRoot, ProgramFiles, ProgramData, ComSpec, PATHEXT } =
    process.env;
  const paths = [join(SystemRoot!, "System32"), SystemRoot];
  const home = join(dir, "codex");
  const binary = process.env.CANOPY_CODEX_EXE;
  assert(
    binary &&
      isAbsolute(binary) &&
      /[\\/]codex\.exe$/i.test(binary) &&
      fs.statSync(binary).isFile(),
    "Set CANOPY_CODEX_EXE to the installed Codex binary",
  );
  paths.unshift(dirname(binary));
  fs.mkdirSync(home);
  fs.writeFileSync(
    join(home, "config.toml"),
    [
      'model_provider = "fixture"',
      'model = "gpt-5"',
      'sandbox_mode = "read-only"',
      "check_for_update_on_startup = false",
      "[analytics]",
      "enabled = false",
      "[history]",
      'persistence = "none"',
      "[model_providers.fixture]",
      'name = "Canopy offline probe"',
      'base_url = "http://127.0.0.1:1/v1"',
      'wire_api = "responses"',
      "[projects." + JSON.stringify(dir) + "]",
      'trust_level = "trusted"',
    ].join("\n"),
  );
  const env = {
    SystemRoot,
    windir: SystemRoot,
    ProgramFiles,
    ProgramData,
    ComSpec,
    PATHEXT,
    Path: paths.join(delimiter),
    USERPROFILE: dir,
    LOCALAPPDATA: dir,
    HOME: dir,
    TEMP: dir,
    TMP: dir,
    APPDATA: dir,
    CODEX_HOME: home,
    HTTP_PROXY: "http://127.0.0.1:1",
    HTTPS_PROXY: "http://127.0.0.1:1",
  };
  // Leave WebView2's runtime discovery alone. Give only the CLI a minimal
  // environment and inherit the real console handles without piping input.
  fs.writeFileSync(
    join(dir, "cli.cjs"),
    [
      "const { spawnSync } = require('node:child_process');",
      "const env = " + JSON.stringify(env) + ";",
      "const child = spawnSync(" +
        JSON.stringify(binary) +
        ", process.argv.slice(2), { env, stdio: 'inherit' });",
      "process.exitCode = child.status ?? 1;",
    ].join("\n"),
  );
}
