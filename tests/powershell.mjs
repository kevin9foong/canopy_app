export function shellReady(g) {
  if (!g.focus?.includes("xterm-helper") || g.cursor === undefined)
    return false;
  if (g.cursor.trim()) return g.column > 0;
  // A prompt may end with a newline or a wrapped trailing space.
  // The arithmetic result, not the prompt shape, proves readiness.
  return g.column >= 0 && (g.lines?.some((line) => line.trim()) ?? false);
}

export function homeResult(lines) {
  for (const line of lines) {
    const match = /^HOME=(\d+) PS=(\d+) EQ=(True|False)$/.exec(line);
    if (!match) continue;
    if (match[3] === "False") {
      throw new Error("PowerShell did not start in the home directory");
    }
    return { pid: Number(match[1]), major: Number(match[2]) };
  }
  return null;
}
