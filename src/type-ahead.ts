import { Terminal } from "@xterm/xterm";
import { currentPlatform, matchCommand } from "./commands";
import type { Keymap } from "./keymap";
import { macTextKey } from "./keys";
import { loadSettings } from "./settings";

/** The ways that input of a person reaches a pane. */
export type Typing = {
  text(data: string): void;
  paste(text: string): void;
  /** Read the clipboard and paste its text. */
  pasteClipboard(): void;
};

/**
 * Takes the keyboard while tabs or panes change. No pane may have it then:
 * the pane that will get the keys may not exist yet, and the old pane must
 * not get them. A small terminal out of sight turns the keys into the bytes
 * that a new shell reads, and they wait here for their pane.
 */
export function typeAhead(keys: () => Keymap) {
  const host = document.createElement("div");
  host.className = "type-ahead";
  let term: Terminal | undefined;
  let held: ((to: Typing) => void)[] | undefined;
  let receiver: Typing | undefined;
  // The text of an input method can come just after the keyboard moved on.
  const take = (input: (to: Typing) => void) => {
    if (held) held.push(input);
    else if (receiver) input(receiver);
  };
  host.addEventListener(
    "keydown",
    (event) => {
      if (event.isComposing) return;
      const mac = currentPlatform() === "mac";
      const command = matchCommand(event, currentPlatform(), keys());
      // The webview answers Cmd+V with a paste event.
      if (command === "terminal.paste" && event.metaKey) return;
      const text = mac ? macTextKey(event) : undefined;
      if (!command && !text) return;
      event.preventDefault();
      event.stopPropagation();
      if (command === "terminal.paste") {
        if (!event.repeat) take((to) => to.pasteClipboard());
      } else if (!command) term?.input(text!);
    },
    true,
  );
  host.addEventListener(
    "paste",
    (event) => {
      event.preventDefault();
      event.stopPropagation();
      const text = event.clipboardData?.getData("text/plain");
      if (text !== undefined) take((to) => to.paste(text));
    },
    true,
  );
  return {
    start() {
      if (held) return;
      held = [];
      receiver = undefined;
      document.body.append(host);
      if (!term) {
        term = new Terminal({ cols: 2, rows: 1, scrollback: 0 });
        term.onData((data) => take((to) => to.text(data)));
        term.open(host);
      }
      term.options.macOptionIsMeta = loadSettings().optionIsMeta;
      term.focus();
    },
    /** Give what waits to the pane that has the keyboard now. With no pane
     * it is dropped: it was meant for a pane that did not come. */
    finish(to?: Typing) {
      if (!held) return;
      const waiting = held;
      held = undefined;
      receiver = to;
      if (to) for (const input of waiting) input(to);
      host.remove();
    },
    dispose() {
      held = receiver = undefined;
      host.remove();
      term?.dispose();
      term = undefined;
    },
  };
}
