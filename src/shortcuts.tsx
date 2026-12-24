import { useLayoutEffect, useRef, useState } from "react";
import { defaults, letters, saveKeymap, type Keymap } from "./keymap";
import {
  commands,
  currentPlatform,
  shortcutLabel,
  type CommandId,
} from "./commands";
import "./shortcuts.css";
import "./palette.css";
import { isLightPalette, setLightPalette } from "./palette";

type Row = CommandId | { label: string; mac: string; other: string };
const rows: Record<string, Row[]> = {
  Workspace: [
    "board.open",
    "board.draft",
    "terminal.new",
    "window.new",
    "group.previous",
    "group.next",
    "group.move-up",
    "group.move-down",
    { label: "Go to tab 1 to 8", mac: "⌘1 – ⌘8", other: "" },
    "group.select-last",
    "sidebar.toggle",
    "app.quit",
    "settings.open",
    "help.shortcuts",
  ],
  Panes: [
    "pane.menu",
    "pane.split-right",
    "pane.split-down",
    { label: "Focus adjacent pane", mac: "⌥⌘Arrow", other: "Alt+Arrow" },
    "pane.previous",
    "pane.next",
    "pane.zoom",
    "pane.close",
    { label: "Resize focused divider", mac: "Arrow keys", other: "Arrow keys" },
  ],
  Terminal: [
    "terminal.find",
    "terminal.preview",
    "terminal.prompt-previous",
    "terminal.prompt-next",
    "terminal.copy",
    "terminal.paste",
    "terminal.select-all",
    "terminal.clear",
    "terminal.scroll-top",
    "terminal.scroll-bottom",
    "terminal.font-bigger",
    "terminal.font-smaller",
    "terminal.font-reset",
    { label: "Start or end of line", mac: "⌘← / ⌘→", other: "" },
    { label: "Delete to start of line", mac: "⌘⌫", other: "" },
  ],
};
export function ShortcutHelp({
  keys,
  screenReader,
  onScreenReader,
  onChange,
  onClose,
}: {
  keys: Keymap;
  screenReader: boolean;
  onScreenReader: (enabled: boolean) => void;
  onChange: (next: Keymap) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [failed, setFailed] = useState(false);
  const platform = currentPlatform();
  function apply(next: Keymap) {
    const saved = saveKeymap(next);
    setFailed(!saved);
    if (saved) onChange(next);
  }
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="shortcut-help"
      aria-labelledby="shortcut-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <header>
        <h2 id="shortcut-title">Keyboard shortcuts</h2>
        <button type="button" onClick={onClose} aria-keyshortcuts="Escape">
          Close <kbd>Esc</kbd>
        </button>
      </header>
      <div role="region" aria-label="Shortcut list" tabIndex={0}>
        {/* macOS has these in Settings, and its keys are not chosen here. */}
        {platform === "other" && (
          <div className="shortcut-options">
            <label className="palette-choice">
              <input
                type="checkbox"
                defaultChecked={isLightPalette()}
                onChange={(event) =>
                  setLightPalette(event.currentTarget.checked)
                }
              />
              Light palette
            </label>
            <label className="palette-choice">
              <input
                type="checkbox"
                checked={screenReader}
                onChange={(event) =>
                  onScreenReader(event.currentTarget.checked)
                }
              />
              Screen reader mode
            </label>
            <button type="button" onClick={() => apply(defaults)}>
              Reset shortcuts
            </button>
          </div>
        )}
        {failed && (
          <p role="alert">
            Couldn’t save shortcuts. Your previous keys are still active.
          </p>
        )}
        {Object.entries(rows).map(([group, items]) => (
          <section key={group}>
            <h3>{group}</h3>
            <dl>
              {items.map((row) => {
                const id = typeof row === "string" ? row : undefined;
                const label = id
                  ? commands[id].label
                  : (row as Exclude<Row, string>).label;
                const text = id
                  ? shortcutLabel(id, platform, keys)
                  : (row as Exclude<Row, string>)[platform];
                const action = id && commands[id].custom;
                if (!text) return null;
                return (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>
                      {action && platform === "other" ? (
                        <label className="shortcut-binding">
                          Ctrl+Shift+
                          <select
                            aria-label={label + " shortcut"}
                            value={keys[action]}
                            onChange={(event) =>
                              apply({
                                ...keys,
                                [action]: event.currentTarget.value,
                              })
                            }
                          >
                            {letters.map((letter) => (
                              <option
                                key={letter}
                                disabled={
                                  keys[action] !== letter &&
                                  Object.values(keys).includes(letter)
                                }
                                value={letter}
                              >
                                {letter}
                              </option>
                            ))}
                          </select>
                        </label>
                      ) : (
                        <kbd>{text}</kbd>
                      )}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </section>
        ))}
      </div>
    </dialog>
  );
}
