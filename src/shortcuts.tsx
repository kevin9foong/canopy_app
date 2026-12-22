import { useLayoutEffect, useRef, useState } from "react";
import {
  defaults,
  letters,
  saveKeymap,
  type Action,
  type Keymap,
} from "./keymap";
import "./shortcuts.css";
import "./palette.css";
import { isLightPalette, setLightPalette } from "./palette";

const shortcuts: Record<string, [string, string | { action: Action }][]> = {
  Workspace: [
    ["Task board", "Ctrl+Shift+B"],
    ["Draft from selection", "Ctrl+Shift+N"],
    ["New scratch terminal", { action: "new" }],
    ["Previous group", "Ctrl+Page Up"],
    ["Next group", "Ctrl+Page Down"],
    ["Move group up", "Ctrl+Shift+Page Up"],
    ["Move group down", "Ctrl+Shift+Page Down"],
    ["Focus Quit", "Ctrl+Shift+Q"],
    ["Show shortcuts", "Ctrl+Shift+/"],
  ],
  Panes: [
    ["Pane actions", { action: "menu" }],
    ["Split right", { action: "right" }],
    ["Split down", { action: "down" }],
    ["Focus adjacent pane", "Alt+Arrow"],
    ["Zoom or restore", { action: "zoom" }],
    ["Resize focused divider", "Arrow keys"],
  ],
  Terminal: [
    ["Find terminal", "Ctrl+Shift+F"],
    ["Previous or next marked prompt", "Ctrl+Shift+↑ / ↓"],
    ["Copy selection", "Ctrl+Shift+C"],
    ["Paste", "Ctrl+Shift+V"],
    ["Increase font size", "Ctrl+="],
    ["Decrease font size", "Ctrl+-"],
    ["Reset font size", "Ctrl+0"],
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
        <div className="shortcut-options">
          <label className="palette-choice">
            <input
              type="checkbox"
              defaultChecked={isLightPalette()}
              onChange={(event) => setLightPalette(event.currentTarget.checked)}
            />
            Light palette
          </label>
          <label className="palette-choice">
            <input
              type="checkbox"
              checked={screenReader}
              onChange={(event) => onScreenReader(event.currentTarget.checked)}
            />
            Screen reader mode
          </label>
          <button type="button" onClick={() => apply(defaults)}>
            Reset shortcuts
          </button>
        </div>
        {failed && (
          <p role="alert">
            Couldn’t save shortcuts. Your previous keys are still active.
          </p>
        )}
        {Object.entries(shortcuts).map(([group, rows]) => (
          <section key={group}>
            <h3>{group}</h3>
            <dl>
              {rows.map(([label, binding]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>
                    {typeof binding === "string" ? (
                      <kbd>{binding}</kbd>
                    ) : (
                      <label className="shortcut-binding">
                        Ctrl+Shift+
                        <select
                          aria-label={label + " shortcut"}
                          value={keys[binding.action]}
                          onChange={(event) =>
                            apply({
                              ...keys,
                              [binding.action]: event.currentTarget.value,
                            })
                          }
                        >
                          {letters.map((letter) => (
                            <option
                              key={letter}
                              disabled={
                                keys[binding.action] !== letter &&
                                Object.values(keys).includes(letter)
                              }
                              value={letter}
                            >
                              {letter}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </dialog>
  );
}
