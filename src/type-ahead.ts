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

/** The text that waited goes into a field, such as the one of Find. Keys
 * that are not text, such as an arrow or Enter, have no place there. */
export function intoField(field: HTMLInputElement): Typing {
  const add = (text: string) => {
    const plain = text.replace(
      /\x1b(\[[0-9;]*[ -/]*[@-~]|O.|.)|[\0-\x1f\x7f]/g,
      "",
    );
    if (!plain) return;
    const end = field.value.length;
    field.setRangeText(
      plain,
      field.selectionStart ?? end,
      field.selectionEnd ?? end,
      "end",
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };
  return { text: add, paste: add, pasteClipboard() {} };
}

/**
 * Takes the keyboard while tabs or panes change. No pane may have it then:
 * the pane that will get the keys may not exist yet, and the old pane must
 * not get them. A small terminal out of sight turns the keys into the bytes
 * that a new shell reads, and they wait here for their pane. A command waits
 * between them, as the press that it was.
 */
export function typeAhead(keys: () => Keymap) {
  const host = document.createElement("div");
  host.className = "type-ahead";
  let term: Terminal | undefined;
  let held: (((to: Typing) => void) | KeyboardEvent)[] | undefined;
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
      } else if (command) held?.push(new KeyboardEvent("keydown", event));
      else term?.input(text!);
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
    /** Keys and commands wait from now on, after what waits already. */
    start() {
      if (host.isConnected) return;
      held ??= [];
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
    /** Whether this key is one that waits. */
    has: (event: KeyboardEvent) => host.contains(event.target as Node),
    /** Give what waits to the pane that has the keyboard now, up to the next
     * command. That one is returned, and the rest waits until it ran. With
     * no pane the input is dropped: it was meant for a pane that did not
     * come. */
    finish(to?: Typing): KeyboardEvent | undefined {
      if (!held) return;
      receiver = to;
      let command: KeyboardEvent | undefined;
      while (!command && held.length) {
        const next = held.shift()!;
        if (next instanceof KeyboardEvent) command = next;
        else if (to) next(to);
      }
      if (!command) held = undefined;
      host.remove();
      return command;
    },
    /** What waits was for another window. */
    drop() {
      if (held) held = [];
    },
    dispose() {
      held = receiver = undefined;
      host.remove();
      term?.dispose();
      term = undefined;
    },
  };
}
