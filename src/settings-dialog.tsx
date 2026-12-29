import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { currentPlatform } from "./commands";
import { fontWidth, installedFonts, knownFonts } from "./installed-fonts";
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
import { useLightPalette } from "./palette";
import { colourThemes } from "./terminal-themes";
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
  // The settings before the last reset, until the dialog closes.
  const [before, setBefore] = useState<Settings>();
  const mac = currentPlatform() === "mac";
  const width = useMemo(fontWidth, []);
  const fonts = useMemo(
    () => (width ? installedFonts(knownFonts, width) : []),
    [width],
  );
  // The note waits until the person stops typing the name.
  const [missing, setMissing] = useState("");
  useEffect(() => {
    const name = settings.font;
    const absent = !!name && !!width && !installedFonts([name], width).length;
    if (!absent) return setMissing("");
    const timer = window.setTimeout(() => setMissing(name), 400);
    return () => window.clearTimeout(timer);
  }, [settings.font, width]);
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
  // The window is light or dark now. Each kind keeps its own colours.
  const light = useLightPalette();
  // An option that is on or off applies at once, so it is a switch. It sits
  // at the right, where each other control is.
  const toggle = (
    key: "cursorBlink" | "optionIsMeta" | "screenReader" | "keepAwake",
    label: string,
    description?: string,
  ) => (
    <label className="settings-row">
      {label}
      <input
        type="checkbox"
        role="switch"
        className="settings-switch"
        aria-describedby={description}
        checked={settings[key]}
        onChange={(event) => change({ [key]: event.currentTarget.checked })}
      />
    </label>
  );
  // A window that follows the computer shows the colours of both kinds, so
  // that a person chooses the ones for the night in the day.
  const colours = (key: "lightColours" | "darkColours", label: string) => (
    <div className="settings-row">
      <label htmlFor={"settings-" + key}>{label}</label>
      <select
        id={"settings-" + key}
        value={settings[key]}
        onChange={(event) => change({ [key]: event.currentTarget.value })}
      >
        <option value="">Canopy</option>
        {colourThemes
          .filter((theme) => theme.light === (key === "lightColours"))
          .map((theme) => (
            <option key={theme.id} value={theme.id}>
              {theme.name}
            </option>
          ))}
      </select>
    </div>
  );
  const changed = (Object.keys(defaultSettings) as (keyof Settings)[]).some(
    (key) => settings[key] !== defaultSettings[key],
  );
  // The button takes its reset back, so it stays in use and keeps the
  // keyboard.
  const undo = !changed && before;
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
      <header className="dialog-header">
        <h2 id="settings-title" className="dialog-title">
          Settings
        </h2>
        <button
          type="button"
          className="dialog-close"
          onClick={onClose}
          aria-keyshortcuts="Escape"
        >
          Close <kbd>Esc</kbd>
        </button>
      </header>
      <div role="region" aria-label="Settings list" tabIndex={-1}>
        <section>
          <h3>Appearance</h3>
          <div className="theme-choices" role="radiogroup" aria-label="Theme">
            {themes.map((theme) => (
              <label key={theme}>
                <input
                  type="radio"
                  name="settings-theme"
                  checked={settings.theme === theme}
                  onChange={() => change({ theme })}
                />
                <span className={"theme-swatch " + theme} aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
                {themeNames[theme]}
              </label>
            ))}
          </div>
          {settings.theme === "system" ? (
            <>
              {colours("lightColours", "Light mode colours")}
              {colours("darkColours", "Dark mode colours")}
            </>
          ) : (
            colours(light ? "lightColours" : "darkColours", "Colours")
          )}
          <div className="settings-row">
            <label htmlFor="settings-font">Font</label>
            <input
              id="settings-font"
              key={resets}
              type="text"
              list="settings-fonts"
              defaultValue={settings.font}
              placeholder="JetBrains Mono (built in)"
              autoComplete="off"
              spellCheck={false}
              aria-describedby={missing ? "settings-font-note" : undefined}
              onChange={(event) => change({ font: event.currentTarget.value })}
            />
            <datalist id="settings-fonts">
              {fonts.map((font) => (
                <option key={font} value={font} />
              ))}
            </datalist>
          </div>
          {missing && (
            <p id="settings-font-note" className="settings-note">
              “{missing}” is not installed. Canopy uses the built-in font.
            </p>
          )}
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
            <span id="settings-cursor">Cursor</span>
            <span
              className="settings-segments"
              role="radiogroup"
              aria-labelledby="settings-cursor"
            >
              {cursors.map((cursor) => (
                <label key={cursor}>
                  <input
                    type="radio"
                    name="settings-cursor"
                    checked={settings.cursor === cursor}
                    onChange={() => change({ cursor })}
                  />
                  <i className={"cursor-shape " + cursor} aria-hidden="true" />
                  {cursorNames[cursor]}
                </label>
              ))}
            </span>
          </div>
          {toggle("cursorBlink", "Blink the cursor")}
        </section>
        {mac && (
          <section>
            <h3>Power</h3>
            {toggle("keepAwake", "Keep Mac awake", "settings-power")}
            <p id="settings-power">
              Covers scheduled tasks, entire task chains and running terminal
              commands. To close the lid, connect power, an external display, a
              keyboard and a mouse.
            </p>
          </section>
        )}
        {mac && (
          <section>
            <h3>Keyboard</h3>
            {toggle("optionIsMeta", "Use Option as Meta")}
            <p>
              Option then sends Esc before the key, as shells and editors expect
              for Meta. It no longer types symbols.
            </p>
          </section>
        )}
        <section>
          <h3>Accessibility</h3>
          {toggle("screenReader", "Screen reader mode")}
          <p>
            A screen reader can read the rows and the new output of the active
            pane.
          </p>
        </section>
        {failed && (
          <p role="alert">
            Could not save the settings. They apply until this window closes.
          </p>
        )}
        <button
          type="button"
          className="settings-reset"
          disabled={!changed && !undo}
          onClick={() => {
            setBefore(settings);
            change(undo || defaultSettings);
            setResets(resets + 1);
          }}
        >
          {undo ? "Undo reset" : "Reset to defaults"}
        </button>
      </div>
    </dialog>
  );
}
