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
 * where they are while the name still fits, and so does one that is left when
 * the person takes others back. The start of a name comes first, then the start
 * of a word in it, then any part of it. */
export function findName(
  names: string[],
  typed: string,
  at: number,
  back = false,
) {
  const plain = (text: string) => text.normalize("NFC").toLowerCase();
  const letters = [...plain(typed)];
  const same = letters.every((letter) => letter === letters[0]);
  const text = same ? letters[0] : letters.join("");
  const from = same && !back ? at + 1 : Math.max(at, 0);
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
let letters = {
  list: undefined as Element | undefined,
  text: "",
  time: 0,
  // What had the keyboard last. The list itself has it while no name fits.
  from: undefined as Element | undefined,
};

/** The item of `all` that letters lead to from the one at a place. */
type Find = (text: string, at?: Element) => HTMLElement | undefined;
const byName =
  (all: HTMLElement[]): Find =>
  (text, at) =>
    all[
      findName(
        all.map((item) => item.textContent!),
        text,
        all.indexOf(at as HTMLElement),
      )
    ];

/** The item of a list that a key goes to: an arrow, Home, End, or the letters
 * of its name. `around` makes the arrows go from one end to the other. */
export function itemFor(
  event: React.KeyboardEvent<HTMLElement>,
  all: HTMLElement[],
  [back, forward]: [string, string],
  around = false,
  find = byName(all),
): HTMLElement | undefined {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const list = event.currentTarget;
  const from =
    letters.list === list && document.activeElement === list
      ? letters.from
      : (document.activeElement ?? undefined);
  const at = all.indexOf(from as HTMLElement);
  const { key } = event;
  if (key.length === 1 && !event.nativeEvent.isComposing) {
    const going =
      letters.list === list &&
      letters.text &&
      event.timeStamp - letters.time < LETTERS_PAUSE;
    // Space opens an item. It is a letter only inside a name.
    if (key === " " && !going) return;
    const text = (going ? letters.text : "") + key;
    letters = { list, text, time: event.timeStamp, from };
    return find(text, from);
  }
  if (event.shiftKey) return;
  letters.text = "";
  if (key === "Home") return all[0];
  if (key === "End") return all[all.length - 1];
  const step = key === back ? -1 : key === forward ? 1 : 0;
  if (!step || (at < 0 && !around)) return;
  return around ? all[(at + step + all.length) % all.length] : all[at + step];
}

const ASK = "Type a name";
// A key moved the keyboard, so its place shows. Without this, a browser hides
// the mark on a row that the person clicked before. TypeScript does not know
// the option yet.
const marked = { preventScroll: false, focusVisible: true } as FocusOptions;

/** The list that waits for a name, because the person chose to find a tab. */
let asking: Element | undefined;

/** Shows beside the list, by a rule in workspace.css, what the list does with
 * the letters. With `alone` the list has the keyboard and no item says it, so a
 * screen reader hears it with the list. */
function say(list: HTMLElement, says: string, alone = false) {
  const { style } = document.querySelector<HTMLElement>(".workspace")!;
  if (says) style.setProperty("--typed", JSON.stringify(says));
  else style.removeProperty("--typed");
  if (says && alone) list.setAttribute("aria-description", says);
  else list.removeAttribute("aria-description");
}

/** Gives an item of a list the keyboard, and says that a name can be typed. */
export function askForName(item: HTMLElement | null) {
  const list = item?.closest<HTMLElement>("nav, [role=tablist]");
  if (!item || !list) return;
  item.focus(marked);
  asking = list;
  letters.list = undefined;
  letters.text = "";
  untilLeft(list);
  say(list, ASK, true);
}

/** The letters end when the keyboard leaves the list, but not when the person
 * looks at another app. A list that goes away tells WebKit nothing, so what
 * gets the keyboard next ends them too. */
function untilLeft(list: HTMLElement) {
  list.addEventListener("focusout", endLetters);
  document.addEventListener("focusin", endLetters);
}
function endLetters(event: FocusEvent) {
  const list = (letters.list ?? asking) as HTMLElement;
  if (
    list.contains(event.relatedTarget as Node | null) ||
    list.contains(document.activeElement)
  )
    return;
  list.removeEventListener("focusout", endLetters);
  document.removeEventListener("focusin", endLetters);
  list.removeAttribute("tabindex");
  say(list, "");
  letters.list = asking = undefined;
}

/** The folder and the project that a row of the sidebar is under. */
const above = (row: HTMLElement) =>
  [
    row.closest(".project-folder")?.querySelector(".folder-heading"),
    row.closest(".project-section")?.querySelector(".project-heading"),
  ].map((place) => place?.textContent ?? "");

/** The keys of a list of tabs, in the strip and in the sidebar. The arrows go
 * to each item. Letters go to a tab: by its name, or else to the first one of
 * the folder or the project that has them, or else by both, as in "codex b"
 * for the one in Beacon. When no tab has them, they go to a
 * folder. That one opens a new tab, which is not what a person who looks for a
 * tab expects, so the list says what Enter does. When nothing has the letters,
 * nothing is lit and Enter does nothing. The letters stay until the person
 * takes them back, moves or leaves. Escape leaves. A tab opens only when the
 * person asks for it, with Enter, Space or a click. After letters only Enter
 * opens, or the rest of a name that has a space would go to the program in the
 * tab. */
export function listKeys(
  event: React.KeyboardEvent<HTMLElement>,
  items: string,
  arrows: [string, string],
  leave: () => void,
) {
  const list = event.currentTarget;
  const all = [...list.querySelectorAll<HTMLElement>(items)];
  const { key } = event;
  const held = event.altKey || event.ctrlKey || event.metaKey;
  const active = document.activeElement as HTMLElement;
  const own =
    letters.list === list && (active === list || all.includes(active));
  const space = key === " " && own;
  // The letters show, so the next one goes on with them, however long the
  // person looked at the list.
  if (own && letters.text) letters.time = event.timeStamp;
  const folders = all.filter((item) =>
    item.matches(".open-folder, .add-folder"),
  );
  const tabs = all.filter((item) => item.matches("[data-tab], [role=tab]"));
  const back = key === "Backspace" && own && !held && !!letters.text;
  const find: Find = (text, from) => {
    const among = (rows: HTMLElement[]) => {
      const at = rows.indexOf(from as HTMLElement);
      const by = (name: (row: HTMLElement) => string) =>
        rows[findName(rows.map(name), text, at, back)];
      // The dot before the place of a tab is not a letter of its name.
      const name = (row: HTMLElement) =>
        // The plus of a folder has its name beside it.
        (row.closest(".folder-heading") ?? row).textContent!.replace(
          /\s*· /g,
          " ",
        );
      return (
        by(name) ??
        by((row) => above(row).join(" ")) ??
        by((row) =>
          above(row)
            .map((place) => name(row) + " " + place)
            .join(" "),
        )
      );
    };
    return among(tabs) ?? among(folders);
  };
  let next: HTMLElement | undefined;
  if (back) {
    letters.text = [...letters.text].slice(0, -1).join("");
    letters.time = event.timeStamp;
    if (active !== list) letters.from = active;
    next = letters.text
      ? find(letters.text, letters.from)
      : (letters.from as HTMLElement);
  } else if (key === "Enter" && active === list) return event.preventDefault();
  else next = itemFor(event, all, arrows, false, find);
  const letter = !held && (back || key.length === 1);
  const none = letter && letters.list === list && !!letters.text && !next;
  if (letters.list === list) {
    const { text } = letters;
    if (!text) say(list, asking === list ? ASK : "", true);
    else if (none) say(list, `No tab has “${text}”`, true);
    else if (letter && next && folders.includes(next))
      say(list, `No tab has “${text}”. Enter: ${next.ariaLabel}`);
    else if (letter) say(list, "Find: " + text);
    untilLeft(list);
  }
  if (none && active !== list) {
    list.tabIndex = -1;
    list.focus({ preventScroll: true });
  }
  // The letters ended, so an item has the keyboard again. Tab goes on from it.
  if (active === list && !next && !letters.text)
    (letters.from as HTMLElement | undefined)?.focus();
  if (next) next.focus();
  else if (!space && !none) {
    if (held || event.shiftKey) return;
    if (key === "Escape") leave();
    else if (!arrows.includes(key)) return;
  }
  // The list itself does not scroll.
  event.preventDefault();
}
