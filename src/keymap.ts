export type Action = "new" | "menu" | "right" | "down" | "zoom";
export type Keymap = Readonly<Record<Action, string>>;

export const defaults: Keymap = Object.freeze({
  new: "T",
  menu: "P",
  right: "D",
  down: "E",
  zoom: "Z",
});
const actions = Object.keys(defaults) as Action[];
export const letters: readonly string[] = Object.freeze([
  "D",
  "E",
  "T",
  "Z",
  "P",
  "H",
  "K",
  "L",
  "Y",
  "G",
  "M",
]);
export const storageKey = "canopy.shortcuts.v1";

function valid(value: unknown): value is Keymap {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  if (Object.keys(value).length !== actions.length) return false;
  if (!actions.every((action) => Object.hasOwn(value, action))) return false;
  const values = Object.values(value);
  return (
    values.every((key) => letters.includes(key)) &&
    new Set(values).size === actions.length
  );
}

export function parseKeymap(raw: string | null): Keymap {
  if (!raw) return defaults;
  try {
    const value: unknown = JSON.parse(raw);
    return valid(value) ? value : defaults;
  } catch {
    return defaults;
  }
}

export function loadKeymap(): Keymap {
  try {
    return parseKeymap(window.localStorage.getItem(storageKey));
  } catch {
    return defaults;
  }
}

export function saveKeymap(keys: Keymap): boolean {
  try {
    if (!valid(keys)) return false;
    if (actions.every((action) => keys[action] === defaults[action])) {
      window.localStorage.removeItem(storageKey);
    } else {
      window.localStorage.setItem(storageKey, JSON.stringify(keys));
    }
    return true;
  } catch {
    return false;
  }
}
