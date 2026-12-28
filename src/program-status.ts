import type { Terminal } from "@xterm/xterm";

/** What a terminal answers to a program that asks for the Program Status
 * Protocol. An agent then reports when it works, waits and is done:
 * https://www.superlogical.com/rex/docs/build/program-status */
export const statusReply =
  "\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\";

/** Answers that question, and says when a program starts to wait for a
 * person, or stops with an error. The runtime keeps the reports: a tab out of view has no terminal
 * here. See src/session/status.rs. */
export function programStatus(term: Terminal, stopped: () => void) {
  return term.parser.registerOscHandler(7501, (data) => {
    if (data === "?") term.input(statusReply, false);
    else if (/(^|:)\s*state\s*=\s*(blocked|error)\s*(:|$)/.test(data))
      stopped();
    // The marks of the prompts read the reports too.
    return false;
  });
}
