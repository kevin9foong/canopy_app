import { realpathSync } from "node:fs";

// A hosted TEMP can use 8.3 aliases. Set-Location expands these in $PWD.
export function fixtureDirectory(path: string) {
  return realpathSync.native(path);
}

export function shellReady(g: {
  lines?: string[];
  cursor?: string;
  column?: number | null;
  focus?: string;
}) {
  if (!g.focus?.includes("xterm-helper") || g.cursor === undefined)
    return false;
  if (g.cursor.trim()) return g.column! > 0;
  // A prompt may end with a newline or a wrapped trailing space.
  // The arithmetic result, not the prompt shape, proves readiness.
  return (
    g.column! >= 0 && (g.lines?.some((line: string) => line.trim()) ?? false)
  );
}

export function homeResult(lines: string[]) {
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

export function locationResult(lines: string[], stage: string, pid: number) {
  if (stage !== "BEFORE" && stage !== "AFTER") {
    throw new Error("Invalid PowerShell location probe stage");
  }
  const pattern =
    stage === "BEFORE"
      ? /^BEFORE=(\d+) OK=(True|False) EQ=(True|False)$/
      : /^AFTER=(\d+) EQ=(True|False)$/;
  for (const line of lines) {
    const match = pattern.exec(line);
    if (!match) continue;
    if (Number(match[1]) !== pid) {
      throw new Error("PowerShell location probe PID mismatch");
    }
    if (stage === "BEFORE" && match[2] === "False") {
      throw new Error("PowerShell directory change failed");
    }
    if (match.at(-1) === "False") {
      throw new Error("PowerShell working directory mismatch");
    }
    return true;
  }
  return false;
}
