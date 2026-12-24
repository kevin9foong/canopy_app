import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { currentPlatform } from "./commands";
import {
  cursors,
  defaultSettings,
  fontSizes,
  loadSettings,
  settingsEvent,
  saveSettings,
  themes,
  type Settings,
} from "./settings";
import "./shortcuts.css";
import "./settings-dialog.css";

const themeNames = { dark: "Dark", light: "Light", system: "Match system" };
const cursorNames = { block: "Block", bar: "Bar", underline: "Underline" };

/** Terminal settings. Each change applies at once to every open terminal. */
export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [settings, setSettings] = useState(loadSettings);
  const [failed, setFailed] = useState(false);
  // The font field keeps what the person types. A reset replaces it.
  const [resets, setResets] = useState(0);
  const mac = currentPlatform() === "mac";
  const change = (patch: Partial<Settings>) => {
    setFailed(!saveSettings({ ...loadSettings(), ...patch }));
  };
  // The settings can change under an open dialog, from another window.
  useEffect(() => {
    const update = () => setSettings(loadSettings());
    window.addEventListener(settingsEvent, update);
    return () => window.removeEventListener(settingsEvent, update);
  }, []);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  const changed = (Object.keys(defaultSettings) as (keyof Settings)[]).some(
    (key) => settings[key] !== defaultSettings[key],
  );
  return (
    <dialog
      ref={dialog}
      className="shortcut-help settings"
      aria-labelledby="settings-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <header>
        <h2 id="settings-title">Settings</h2>
        <button type="button" onClick={onClose} aria-keyshortcuts="Escape">
          Close <kbd>Esc</kbd>
        </button>
      </header>
      <div role="region" aria-label="Settings list" tabIndex={-1}>
        <section>
          <h3>Appearance</h3>
          <div className="settings-row">
            <label htmlFor="settings-theme">Theme</label>
            <select
              id="settings-theme"
              value={settings.theme}
              onChange={(event) =>
                change({
                  theme: event.currentTarget.value as Settings["theme"],
                })
              }
            >
              {themes.map((theme) => (
                <option key={theme} value={theme}>
                  {themeNames[theme]}
                </option>
              ))}
            </select>
          </div>
          <div className="settings-row">
            <label htmlFor="settings-font">Font</label>
            <input
              id="settings-font"
              key={resets}
              type="text"
              defaultValue={settings.font}
              placeholder="JetBrains Mono (built in)"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => change({ font: event.currentTarget.value })}
            />
          </div>
          <div className="settings-row" role="group" aria-label="Font size">
            Font size
            <span className="settings-stepper">
              <button
                type="button"
                aria-label="Smaller font"
                disabled={settings.fontSize <= fontSizes.min}
                onClick={() => change({ fontSize: settings.fontSize - 1 })}
              >
                −
              </button>
              <output aria-live="polite">{settings.fontSize}</output>
              <button
                type="button"
                aria-label="Larger font"
                disabled={settings.fontSize >= fontSizes.max}
                onClick={() => change({ fontSize: settings.fontSize + 1 })}
              >
                +
              </button>
            </span>
          </div>
          <div className="settings-row">
            <label htmlFor="settings-cursor">Cursor</label>
            <select
              id="settings-cursor"
              value={settings.cursor}
              onChange={(event) =>
                change({
                  cursor: event.currentTarget.value as Settings["cursor"],
                })
              }
            >
              {cursors.map((cursor) => (
                <option key={cursor} value={cursor}>
                  {cursorNames[cursor]}
                </option>
              ))}
            </select>
          </div>
          <label className="settings-check">
            <input
              type="checkbox"
              checked={settings.cursorBlink}
              onChange={(event) =>
                change({ cursorBlink: event.currentTarget.checked })
              }
            />
            Blink the cursor
          </label>
        </section>
        {mac && (
          <section>
            <h3>Keyboard</h3>
            <label className="settings-check">
              <input
                type="checkbox"
                checked={settings.optionIsMeta}
                onChange={(event) =>
                  change({ optionIsMeta: event.currentTarget.checked })
                }
              />
              Use Option as Meta
            </label>
            <p>
              Option then sends Esc before the key, as shells and editors expect
              for Meta. It no longer types symbols.
            </p>
          </section>
        )}
        <section>
          <h3>Accessibility</h3>
          <label className="settings-check">
            <input
              type="checkbox"
              checked={settings.screenReader}
              onChange={(event) =>
                change({ screenReader: event.currentTarget.checked })
              }
            />
            Screen reader mode
          </label>
          <p>
            The active pane gives its rows and its new output to assistive
            technology.
          </p>
        </section>
        {failed && (
          <p role="alert">
            Couldn’t save the settings. They apply until this window closes.
          </p>
        )}
        <button
          type="button"
          className="settings-reset"
          disabled={!changed}
          onClick={() => {
            change(defaultSettings);
            setResets(resets + 1);
          }}
        >
          Reset to defaults
        </button>
      </div>
    </dialog>
  );
}
