import { Terminal } from "@xterm/xterm";
import { expect, test, vi } from "vitest";
import { programStatus, statusReply } from "./program-status";

const write = (term: Terminal, data: string) =>
  new Promise<void>((done) => term.write(data, done));

test("the terminal answers a program that asks if it can report", async () => {
  const term = new Terminal({ allowProposedApi: true });
  const sent: string[] = [];
  term.onData((data) => sent.push(data));
  programStatus(term, () => {});
  await write(term, "\x1b]7501;?\x1b\\");
  expect(sent).toEqual([statusReply]);
  // Nothing of a report goes back to the program.
  await write(term, "\x1b]7501;state=blocked:msg=cHdk\x07");
  expect(sent).toHaveLength(1);
});

test("only a program that waits for a person or failed asks for attention", async () => {
  const term = new Terminal({ allowProposedApi: true });
  const stopped = vi.fn();
  programStatus(term, stopped);
  await write(
    term,
    "\x1b]7501;state=working:app=blocked\x07\x1b]7501;state=done\x07",
  );
  expect(stopped).not.toHaveBeenCalled();
  await write(term, "\x1b]7501;app=codex:state=blocked:kind=permission\x07");
  expect(stopped).toHaveBeenCalledTimes(1);
  await write(term, "\x1b]7501;state=error:app=codex\x07");
  expect(stopped).toHaveBeenCalledTimes(2);
});
