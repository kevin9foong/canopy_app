import type { Locator, Page } from "playwright-core";
// A person at the page: real clicks and keys, counted, with the time until
// the page shows something for each of them.

/** Runs in the page before the app. */
export function watch() {
  window.usability = { slowest: 0, slowestAt: "" };
  let since: { at: number; what: string } | undefined;
  const shown = () => {
    if (since === undefined) return;
    const took = performance.now() - since.at;
    if (took > window.usability.slowest)
      Object.assign(window.usability, { slowest: took, slowestAt: since.what });
    since = undefined;
  };
  for (const kind of ["keydown", "click", "contextmenu"])
    addEventListener(
      kind,
      (event) => {
        // The keys of a terminal go to a program, which answers in its time.
        if (kind === "keydown" && (event.target as Element).closest?.(".xterm"))
          return;
        const what =
          (event as KeyboardEvent).key ??
          (event.target as Element).closest?.("button")?.innerText;
        since = { at: event.timeStamp, what: kind + " " + (what ?? "") };
      },
      true,
    );
  addEventListener("focusin", shown, true);
  addEventListener("input", shown, true);
  new MutationObserver(shown).observe(document, {
    attributes: true,
    childList: true,
    characterData: true,
    subtree: true,
  });
}

export function person(page: Page) {
  let actions = 0;
  const act = (run: () => Promise<unknown>) => {
    actions++;
    return run();
  };
  return {
    click: (target: Locator, options?: Parameters<Locator["click"]>[0]) =>
      act(() => target.click(options)),
    menu: (target: Locator) => act(() => target.click({ button: "right" })),
    press: (keys: string) => act(() => page.keyboard.press(keys)),
    /** Text typed in one go, for example a prompt or a name. */
    type: (text: string) => act(() => page.keyboard.insertText(text)),
    /** Letters pressed one after the other, outside a text field. */
    letters: (text: string) => act(() => page.keyboard.type(text)),
    drag: (from: Locator, to: Locator) => act(() => from.dragTo(to)),
    get actions() {
      return actions;
    },
  };
}

/** Go through a state with Tab. Lists the controls that look the same with and
 * without the keyboard, and those that have it while something covers them. */
export async function tabThrough(page: Page, limit = 80) {
  await page.evaluate(() => {
    // A program in a terminal gets the Tab key, so start at the first control.
    if (document.activeElement!.closest(".xterm"))
      [...document.querySelectorAll("button")]
        .find((el) => el.checkVisibility())
        ?.focus();
    const marks = (el: Element) =>
      ["", "::before", "::after"]
        .map((part) => {
          const style = getComputedStyle(el, part || undefined);
          return [
            style.outlineStyle === "none" ? "" : style.outline,
            style.boxShadow,
            style.borderColor,
            style.backgroundColor,
            style.backgroundImage,
            style.opacity,
          ].join();
        })
        .join("|");
    const around = (el: Element) =>
      [
        el,
        el.parentElement,
        el.nextElementSibling,
        (el as HTMLInputElement).labels?.[0],
      ]
        .filter(Boolean)
        .map(marks as (el: Element | null | undefined) => string)
        .join("/");
    let last: { el: Element; name: string; looks: string } | undefined;
    const stops = new Set();
    window.usability.stop = () => {
      // Tab can move inside one control, such as a field for a time.
      if (last && document.activeElement === last.el) return {};
      const left = last && {
        name: last.name,
        marked: around(last.el) !== last.looks,
      };
      const el = document.activeElement;
      last = undefined;
      if (!el || el === document.body) return { left };
      if (stops.has(el) || el.closest(".xterm")) return { left, end: true };
      stops.add(el);
      const text =
        el.getAttribute("aria-label") ||
        (el as HTMLInputElement).labels?.[0]?.innerText ||
        (el as HTMLElement).innerText ||
        (el as HTMLElement).title ||
        "";
      const name = `${el.tagName.toLowerCase()} "${text.trim().slice(0, 40)}"`;
      last = { el, name, looks: around(el) };
      const { left: x, top: y, width, height } = el.getBoundingClientRect();
      const hit = document.elementFromPoint(x + width / 2, y + height / 2);
      const hidden =
        !hit ||
        !(
          el.contains(hit) ||
          hit.contains(el) ||
          (el as HTMLInputElement).labels?.[0]
        );
      return { left, name, hidden };
    };
  });
  const visited = [];
  const unmarked = [];
  const hidden = [];
  for (let i = 0; i < limit; i++) {
    await page.keyboard.press("Tab");
    await page.waitForTimeout(30);
    const stop = await page.evaluate(() => window.usability.stop!());
    if (stop.left && !stop.left.marked) unmarked.push(stop.left.name);
    if (stop.end) break;
    if (!stop.name) continue;
    visited.push(stop.name);
    if (stop.hidden) hidden.push(stop.name);
  }
  return { visited, unmarked, hidden };
}

/** Whether the page lost the keyboard: a key would go nowhere. */
export const lostFocus = (page: Page) =>
  page.evaluate(
    () => !document.activeElement || document.activeElement === document.body,
  );
