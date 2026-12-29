import type { Terminal } from "@xterm/xterm";
import { screenText } from "./preview-text";

export type TerminalDetails = {
  prompt?: string;
  result?: string;
  cut?: boolean;
};

export type ReadTurn = (agent: boolean) => TerminalDetails;

// Only read the selected pane. Never record keystrokes or persist scrollback.
export function terminalDetails(
  term: Terminal,
  agent: boolean,
  command?: { prompt?: number; start: number; end?: number },
): TerminalDetails {
  const buffer = term.buffer.active;
  const read = (start: number, end: number) =>
    screenText(
      Array.from({ length: end - start }, (_, i) => {
        const row = buffer.getLine(start + i);
        return {
          text: row?.translateToString(true) ?? "",
          wrapped: !!row?.isWrapped,
        };
      }),
    ).trim();

  const limit = 2000;
  if (!agent) {
    if (!command || buffer.type !== "normal") return {};
    const { prompt, start, end } = command;
    const from = Math.max(0, start, (end ?? 0) - limit);
    return {
      prompt:
        prompt !== undefined && start - prompt <= limit
          ? read(prompt, start)
          : undefined,
      result: end === undefined ? undefined : read(from, end),
      cut: from > start,
    };
  }

  // Claude Code and Codex draw the next input field like a submitted
  // prompt. Stop before that field, including its wrapped lines.
  let end = buffer.baseY + buffer.cursorY;
  while (end > 0 && buffer.getLine(end)?.isWrapped) end--;
  const lines = read(Math.max(0, end - limit), end).split("\n");
  let at = lines.length - 1;
  while (at >= 0 && !/^[❯›]\s+\S/.test(lines[at])) at--;
  const turn = lines.slice(at + 1);
  const first = turn.findIndex((line) => /^\s*[⏺●•]\s+\S/.test(line));
  const prompt =
    at < 0
      ? undefined
      : [lines[at].slice(1), ...turn.slice(0, first < 0 ? undefined : first)]
          .join("\n")
          .split(/\n(?:\s*\n|─{3})/)[0]
          .trim();
  const result =
    first < 0
      ? undefined
      : turn
          .slice(first)
          .join("\n")
          .split(/\n(?:─{3}|✻ |  Worked for |Token usage:|[❯›](?:\s|$))/)[0]
          .replace(/^\s*[⏺●•]\s+/, "")
          .trim();
  return { prompt, result };
}
