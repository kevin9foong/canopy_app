import type { Platform } from "./commands";

// Where the list of terminals shows: a tab strip above the panes, or the
// sidebar. Hiding or showing the sidebar records the choice.
export type Navigation = "tabs" | "sidebar";
export const navigationKey = "canopy.navigation.v1";

export function loadNavigation(platform: Platform): Navigation {
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(navigationKey);
  } catch {
    // Storage can be unavailable. Fall back to the platform default.
  }
  if (stored === "tabs" || stored === "sidebar") return stored;
  return platform === "mac" ? "tabs" : "sidebar";
}

export function saveNavigation(value: Navigation) {
  try {
    window.localStorage.setItem(navigationKey, value);
  } catch {
    // The choice still applies until the window closes.
  }
}

/** The place in `names` that typed letters lead to, or -1. One letter goes to
 * the next name and, pressed again, to the one after it. More letters stay
 * where they are while the name still fits. The start of a name comes first,
 * then the start of a word in it, then any part of it. */
export function findName(names: string[], typed: string, at: number) {
  const plain = (text: string) => text.normalize("NFC").toLowerCase();
  const letters = [...plain(typed)];
  const same = letters.every((letter) => letter === letters[0]);
  const text = same ? letters[0] : letters.join("");
  const from = same ? at + 1 : Math.max(at, 0);
  const order = names.map((_, i) => (from + i) % names.length);
  const by = (fits: (name: string) => boolean) =>
    order.find((i) => fits(plain(names[i]).trim()));
  return (
    by((name) => name.startsWith(text)) ??
    by((name) =>
      name.split(/[^\p{L}\p{N}]+/u).some((w) => w.startsWith(text)),
    ) ??
    by((name) => name.includes(text)) ??
    -1
  );
}

/** Letters that come within this time of each other are one name. */
const LETTERS_PAUSE = 1000;
let letters = { list: undefined as Element | undefined, text: "", time: 0 };

/** The item of a list that a key goes to: an arrow, Home, End, or the letters
 * of its name. `around` makes the arrows go from one end to the other. */
export function itemFor(
  event: React.KeyboardEvent<HTMLElement>,
  all: HTMLElement[],
  [back, forward]: [string, string],
  around = false,
): HTMLElement | undefined {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const at = all.indexOf(document.activeElement as HTMLElement);
  const { key } = event;
  if (key.length === 1 && !event.nativeEvent.isComposing) {
    const list = event.currentTarget;
    const going =
      letters.list === list &&
      letters.text &&
      event.timeStamp - letters.time < LETTERS_PAUSE;
    // Space opens an item. It is a letter only inside a name.
    if (key === " " && !going) return;
    const text = (going ? letters.text : "") + key;
    const found =
      all[
        findName(
          all.map((item) => item.textContent!),
          text,
          at,
        )
      ];
    letters = { list, text, time: event.timeStamp };
    return found;
  }
  if (event.shiftKey) return;
  letters.text = "";
  if (key === "Home") return all[0];
  if (key === "End") return all[all.length - 1];
  const step = key === back ? -1 : key === forward ? 1 : 0;
  if (!step || (at < 0 && !around)) return;
  return around ? all[(at + step + all.length) % all.length] : all[at + step];
}

/** Shows the letters beside the list, by a rule in workspace.css. */
function showLetters(list: HTMLElement, text: string) {
  const { style } = list.closest<HTMLElement>(".workspace")!;
  if (text) style.setProperty("--typed", JSON.stringify(text));
  else style.removeProperty("--typed");
}

/** The letters end when the keyboard leaves the list, but not when the person
 * looks at another app. */
function endLetters(event: FocusEvent) {
  const list = event.currentTarget as HTMLElement;
  if (
    list.contains(event.relatedTarget as Node | null) ||
    list.contains(document.activeElement)
  )
    return;
  list.removeEventListener("focusout", endLetters);
  showLetters(list, "");
  letters.list = undefined;
}

/** The keys of a list of tabs, in the strip and in the sidebar. Escape leaves.
 * A tab opens only when the person asks for it, with Enter, Space or a click.
 * After letters only Enter opens, or the rest of a name that has a space would
 * go to the program in the tab. */
export function listKeys(
  event: React.KeyboardEvent<HTMLElement>,
  items: string,
  arrows: [string, string],
  leave: () => void,
) {
  const list = event.currentTarget;
  const all = [...list.querySelectorAll<HTMLElement>(items)];
  const space =
    event.key === " " &&
    letters.list === list &&
    all.includes(document.activeElement as HTMLElement);
  // A space goes on with the name, however long the person looked at the list.
  if (space && letters.text) letters.time = event.timeStamp;
  const next = itemFor(event, all, arrows);
  if (letters.list === list) {
    showLetters(list, letters.text);
    list.addEventListener("focusout", endLetters);
  }
  if (next) next.focus();
  else if (!space) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      return;
    if (event.key === "Escape") leave();
    else if (!arrows.includes(event.key)) return;
  }
  // The list itself does not scroll.
  event.preventDefault();
}
