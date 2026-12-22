import type { Terminal } from "@xterm/xterm";

// reset() clears the screen, but xterm can still be parsing a string
// from the old stream. CAN aborts that parser before any restored rows.
export function resetTerminal(term: Terminal) {
  term.reset();
  term.write(Uint8Array.of(0x18));
}
