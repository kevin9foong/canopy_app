import { useLayoutEffect, useRef, useState } from "react";
import { defaults, letters, saveKeymap, type Keymap } from "./keymap";
import { commands, currentPlatform, shortcutLabel } from "./commands";
import { otherWords, rows } from "./shortcut-rows";
import "./shortcuts.css";
import "./palette.css";

export function ShortcutHelp({
  keys,
  about = "",
  onChange,
  onGuide,
  onClose,
}: {
  keys: Keymap;
  /** The words that the list starts with: what the person has open. */
  about?: string;
  onChange: (next: Keymap) => void;
  /** Opens the guide in the browser. */
  onGuide?: () => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState(about);
  const platform = currentPlatform();
  function apply(next: Keymap) {
    const saved = saveKeymap(next);
    setFailed(!saved);
    if (saved) onChange(next);
  }
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  // The rows that have each typed word in their name, in that of their group or
  // in the other words for them.
  const found = Object.entries(rows).flatMap(([group, items]) => {
    const shown = items.flatMap((row) => {
      const id = typeof row === "string" ? row : undefined;
      const { label } = typeof row === "string" ? commands[row] : row;
      const text =
        typeof row === "string"
          ? shortcutLabel(row, platform, keys)
          : row[platform];
      const other = typeof row === "string" ? otherWords[row] : row.words;
      const names = `${group} ${label} ${other ?? ""}`.toLowerCase();
      return text && words.every((word) => names.includes(word))
        ? [{ label, text, action: id && commands[id].custom }]
        : [];
    });
    return shown.length ? [{ group, shown }] : [];
  });
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    // What the person types takes the place of the words.
    element.querySelector("input")!.select();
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
      <header className="dialog-header">
        <h2 id="shortcut-title" className="dialog-title">
          Keyboard shortcuts
        </h2>
        <input
          className="shortcut-find"
          aria-label="Find a shortcut"
          placeholder="Find a shortcut"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => {
            // The dialog keeps its height, so the field stays where it is.
            const box = dialog.current!;
            box.style.minHeight ||= `min(${box.offsetHeight}px, 94vh)`;
            setQuery(event.currentTarget.value);
          }}
        />
        <button
          type="button"
          className="dialog-close"
          onClick={onClose}
          aria-keyshortcuts="Escape"
        >
          Close <kbd>Esc</kbd>
        </button>
      </header>
      <div role="region" aria-label="Shortcut list" tabIndex={0}>
        {failed && (
          <p role="alert">
            Could not save shortcuts. Your previous keys are still active.
          </p>
        )}
        <p role="status" className="shortcut-none">
          {!found.length &&
            `No shortcut has “${query.trim()}”. Settings (${shortcutLabel("settings.open", platform, keys)}) has the theme and the font. For more actions, right-click a tab or a pane.${onGuide ? " The guide has the rest." : ""}`}
        </p>
        <div className="shortcut-groups">
          {found.map(({ group, shown }) => (
            <section key={group}>
              <h3>{group}</h3>
              <dl>
                {shown.map(({ label, text, action }) => (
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
                ))}
              </dl>
            </section>
          ))}
        </div>
        <div className="shortcut-options">
          {onGuide && (
            <button type="button" onClick={onGuide}>
              Canopy Guide
            </button>
          )}
          {/* The keys of macOS are not chosen here. */}
          {platform === "other" && (
            <button type="button" onClick={() => apply(defaults)}>
              Reset shortcuts
            </button>
          )}
        </div>
      </div>
    </dialog>
  );
}
