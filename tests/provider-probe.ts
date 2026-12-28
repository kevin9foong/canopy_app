import type { Desktop } from "./harness.ts";
// Caller owns the disposable cmd profile, isolated Codex home and offline config.
// Only send shell commands at a verified cmd prompt. Keep grid text in memory.
export async function probeProvider({
  page,
  grid,
  prompt,
  send,
  until,
}: Omit<Desktop, "capture" | "dir" | "prompt"> & {
  prompt: () => Promise<unknown>;
}) {
  await prompt();
  await send(".\\node.exe cli.cjs --version");
  const version = await until(
    "Codex CLI version",
    async () =>
      (await grid()).lines
        .join("\n")
        .match(/^codex-cli (\d+\.\d+\.\d+[\w.-]*)$/m)?.[1],
  );
  await prompt();
  await send(".\\node.exe cli.cjs --no-daemon");

  const composer = (label: string, matches: (lines: string[]) => unknown) =>
    until(label, async () => {
      const { lines, focus } = await grid();
      return (
        focus?.includes("xterm-helper") &&
        matches(lines.filter((line: string) => /^\s*›(?: |$)/u.test(line)))
      );
    });
  await until("Codex interactive header", async () => {
    const { lines } = await grid();
    if (lines.some((line: string) => /^error[: ]/i.test(line.trim())))
      throw Error("CLI startup failed");
    return lines.some((line: string) => line.includes("OpenAI Codex"));
  });
  const empty = await composer(
    "Codex composer",
    (rows: string[]) => rows.length === 1 && rows[0].trim(),
  );

  const slash = "/status";
  const skill = "$skill";
  for (const input of [slash, skill]) {
    await page.keyboard.type(input, { delay: 60 });
    await composer(input + " in composer", (rows: string[]) =>
      rows.some((line: string) => line.trim() === "› " + input),
    );
    await page.keyboard.press("Control+u");
    await composer(
      "Ctrl+U cleared " + input,
      (rows: string[]) =>
        rows.length === 1 &&
        (rows[0].trim() === empty || rows[0].trim() === "›"),
    );
  }

  await page.keyboard.press("Control+d");
  const exit = await until("Codex exit or repeat shortcut hint", async () => {
    const { lines } = await grid();
    if (lines.filter(Boolean).at(-1) === "CNP>") return "shell";
    if (
      lines.some((line: string) => /ctrl\s*\+\s*d.*(?:again|exit)/i.test(line))
    )
      return "repeat";
  });
  if (exit === "repeat") await page.keyboard.press("Control+d");
  await prompt();
  return { version, slash, skill, shortcuts: ["Ctrl+U", "Ctrl+D"] };
}
