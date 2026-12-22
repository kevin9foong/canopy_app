import { useLayoutEffect, useRef } from "react";
import "./shortcuts.css";
import "./palette.css";
import { isLightPalette, setLightPalette } from "./palette";

const shortcuts = {
  Workspace: [
    ["Task board", "Ctrl+Shift+B"],
    ["Draft from selection", "Ctrl+Shift+N"],
    ["New scratch terminal", "Ctrl+Shift+T"],
    ["Previous group", "Ctrl+Page Up"],
    ["Next group", "Ctrl+Page Down"],
    ["Move group up", "Ctrl+Shift+Page Up"],
    ["Move group down", "Ctrl+Shift+Page Down"],
    ["Focus Quit", "Ctrl+Shift+Q"],
    ["Show shortcuts", "Ctrl+Shift+/"],
  ],
  Panes: [
    ["Pane actions", "Ctrl+Shift+P"],
    ["Split right", "Ctrl+Shift+D"],
    ["Split down", "Ctrl+Shift+E"],
    ["Focus adjacent pane", "Alt+Arrow"],
    ["Zoom or restore", "Ctrl+Shift+Z"],
    ["Resize focused divider", "Arrow keys"],
  ],
  Terminal: [
    ["Find terminal", "Ctrl+Shift+F"],
    ["Copy selection", "Ctrl+Shift+C"],
    ["Paste", "Ctrl+Shift+V"],
    ["Increase font size", "Ctrl+="],
    ["Decrease font size", "Ctrl+-"],
    ["Reset font size", "Ctrl+0"],
  ],
};

export function ShortcutHelp({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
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
        <label className="palette-choice">
          <input
            type="checkbox"
            defaultChecked={isLightPalette()}
            onChange={(event) => setLightPalette(event.currentTarget.checked)}
          />
          Light palette
        </label>
        {Object.entries(shortcuts).map(([group, rows]) => (
          <section key={group}>
            <h3>{group}</h3>
            <dl>
              {rows.map(([action, keys]) => (
                <div key={action}>
                  <dt>{action}</dt>
                  <dd>
                    <kbd>{keys}</kbd>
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
