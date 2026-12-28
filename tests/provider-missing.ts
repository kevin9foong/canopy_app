import type { Desktop } from "./harness.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export async function probeMissing({
  page,
  grid,
  prompt,
  send,
  until,
  dir,
}: Omit<Desktop, "capture">) {
  const expectLine = (line: string) =>
    until(line, async () => (await grid()).lines.includes(line));

  // cmd also searches the current directory. Restrict both search locations
  // inside a batch file so the interactive shell gets its environment back.
  mkdirSync(join(dir, "empty-bin"));
  writeFileSync(
    join(dir, "missing.cmd"),
    [
      "@echo off",
      "setlocal EnableExtensions DisableDelayedExpansion",
      'pushd "%~dp0empty-bin" || exit /b 1',
      'set "PATH=."',
      'set "ERRORLEVEL="',
      "codex --version",
      "echo codex-exit=%ERRORLEVEL%",
      "claude --version",
      "echo claude-exit=%ERRORLEVEL%",
      "popd",
      "endlocal",
      "",
    ].join("\r\n"),
    { flag: "wx" },
  );
  await prompt();
  await send(".\\missing.cmd");
  await expectLine("codex-exit=9009");
  await expectLine("claude-exit=9009");
  await prompt();
  await send("echo shell-ok");
  await expectLine("shell-ok");
  await prompt();

  // Independent transport control. Only this local reader receives Enter.
  writeFileSync(
    join(dir, "literal.cjs"),
    String.raw`
const { stdin } = process;
stdin.setRawMode(true);
let input = "";
stdin.on("data", (chunk) => {
  input += chunk;
  if (!input.endsWith("\x12")) return;
  stdin.setRawMode(false);
  stdin.pause();
  console.log(input === "/help\r$canopy-probe\r\x12" ? "literal-ok" : "literal-mismatch");
});
console.log("literal-ready");
`,
    { flag: "wx" },
  );
  await send(".\\node.exe literal.cjs");
  await expectLine("literal-ready");
  await send("/help");
  await send("$canopy-probe");
  await page.keyboard.press("Control+r");
  await expectLine("literal-ok");
  await prompt();
  return {
    missing: { codex: 9009, claude: 9009 },
    shellUsable: true,
    rawInput: ["/help", "$canopy-probe", "Ctrl+R"],
  };
}
