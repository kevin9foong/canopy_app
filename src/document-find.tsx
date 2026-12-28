import { useEffect, useRef, useState, type RefObject } from "react";
import { currentPlatform, matchCommand, shortcutLabel } from "./commands";
import { noMatches, textMatches } from "./find";
import { FindBar } from "./find-bar";
import { defaults } from "./keymap";

const blocks = "p, li, h3, h4, h5, h6, th, td, pre";
// The words of a button or a caption are no part of the document, and neither
// is a part that shows for the second time.
const labels = "button, figcaption, [inert]";

/** Every match in the text that a document shows. A match can cross from
 * plain words into bold ones, and not from one paragraph into the next. A
 * drawing with the words is one match, because its words cannot be marked. */
function findIn(body: HTMLElement, query: string): Range[] {
  const walker = document.createTreeWalker(
    body,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    (node) =>
      node instanceof Element && node.matches(labels)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  );
  let text = "";
  const parts: { node: Text | HTMLElement; start: number }[] = [];
  let block: Element | null | undefined;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!(node instanceof Text)) {
      if (node instanceof HTMLBRElement) text += "\n";
      if (node instanceof HTMLElement && node.dataset.words) {
        parts.push({ node, start: text.length });
        text += `\n${node.dataset.words}\n`;
      }
      continue;
    }
    const own = node.parentElement!.closest(blocks);
    if (own !== block) text += "\n";
    block = own;
    parts.push({ node, start: text.length });
    // A line that ends in a paragraph shows as a space.
    text += own?.matches("pre") ? node.data : node.data.replace(/\s/g, " ");
  }
  let part = 0;
  // The part that holds a character. Matches come in order.
  const holding = (at: number) => {
    while (parts[part + 1]?.start <= at) part++;
    return parts[part];
  };
  query = query.normalize("NFC");
  const ranges: Range[] = [];
  let seen: Node | undefined;
  for (const at of textMatches(text, query)) {
    const range = document.createRange();
    const first = holding(at);
    if (first.node instanceof HTMLElement) {
      if (seen === first.node) continue;
      seen = first.node;
      range.selectNode(first.node);
    } else {
      range.setStart(first.node, at - first.start);
      const last = holding(at + query.length - 1);
      range.setEnd(last.node, at + query.length - last.start);
    }
    ranges.push(range);
  }
  return ranges;
}

/** The drawing that a match is, or the label of the diagram that a dialog
 * shows. It is nothing for a match in the text. */
function drawingOf(range: Range): HTMLElement | undefined {
  const node = range.startContainer.childNodes[range.startOffset];
  return node instanceof HTMLElement ? node : undefined;
}

/** Scrolls to a match that is out of view, or under the Find bar. */
function reveal(range: Range, body: HTMLElement) {
  const wide = range.startContainer.parentElement?.closest(".md-table, pre");
  if (wide) {
    // A table can keep its first row and column in view, over the others.
    const kept = getComputedStyle(wide);
    const { left, right, top, bottom } = range.getBoundingClientRect();
    const box = wide.getBoundingClientRect();
    if (
      left < box.left + (parseFloat(kept.scrollPaddingLeft) || 0) ||
      right > box.right
    )
      wide.scrollLeft += left - box.left - box.width / 3;
    if (
      top < box.top + (parseFloat(kept.scrollPaddingTop) || 0) ||
      bottom > box.bottom
    )
      wide.scrollTop += top - box.top - box.height / 2;
  }
  const { left, right, top, bottom } = range.getBoundingClientRect();
  const box = body.getBoundingClientRect();
  // A diagram goes to the side too.
  if (left < box.left || right > box.right)
    body.scrollLeft += left - box.left - (box.width - (right - left)) / 2;
  // The Find bar, or the names of a table, lie over the start of the view.
  const over = wide ? parseFloat(getComputedStyle(wide).scrollPaddingTop) : 0;
  const clear = Math.max(48, over || 0);
  // A line goes to the middle. A drawing can be taller than the view, and
  // starts under the bar then.
  if (top < box.top + clear || bottom > box.bottom)
    body.scrollTop +=
      top - box.top - Math.max(clear, (box.height - (bottom - top)) / 2);
}

const marks = ["preview-match", "preview-current"];

/** Marks the matches, and the current one in another colour. An engine
 * without highlights still scrolls to each match and counts them. */
function mark(body: HTMLElement, ranges: Range[], current = -1) {
  for (const drawing of body.querySelectorAll("[data-found]"))
    drawing.removeAttribute("data-found");
  // A highlight would paint over a drawing, so it gets a frame.
  ranges.forEach((range, at) =>
    drawingOf(range)?.setAttribute(
      "data-found",
      at === current ? "current" : "",
    ),
  );
  if (!CSS.highlights) return;
  const [others, one] = marks.map((name) => {
    const highlight = new Highlight();
    CSS.highlights.set(name, highlight);
    return highlight;
  });
  ranges.forEach((range, at) => {
    if (!drawingOf(range)) (at === current ? one : others).add(range);
  });
}

// Ctrl+F finds in every other app on Windows. In a terminal the program takes
// that key, and here there is no program. On macOS the key moves the cursor.
const findsInBrowser = (event: KeyboardEvent) =>
  currentPlatform() !== "mac" &&
  event.ctrlKey &&
  !(event.shiftKey || event.altKey || event.metaKey) &&
  event.key.toLowerCase() === "f";

/** Opens Find. The words say where it looks. */
export function FindButton({
  find,
  where,
}: {
  find: RefObject<(() => void) | undefined>;
  where: "document" | "diagram";
}) {
  const key = shortcutLabel("terminal.find", currentPlatform(), defaults);
  return (
    <button
      type="button"
      className="copy-button"
      title={`Find in this ${where} (${key})`}
      // The bar closes when its field loses the keys.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => find.current?.()}
    >
      Find
    </button>
  );
}

// Find in a document of Preview, with the keys and the bar of Find in the
// terminal. A document is read down, so the search starts at the first match
// from the place in view, and Enter goes on to the next one.
export function DocumentFind({
  body,
  where = "document",
  open: opener,
}: {
  body: RefObject<HTMLElement | null>;
  where?: "document" | "diagram";
  /** Opens the bar, for a button. */
  open: RefObject<(() => void) | undefined>;
}) {
  const field = useRef<HTMLInputElement>(null);
  const [finding, setFinding] = useState(false);
  const [result, setResult] = useState("");
  const control = useRef<(step: -1 | 1 | "again" | "close") => void>(undefined);
  useEffect(() => {
    if (finding) {
      field.current!.focus();
      field.current!.select();
      control.current!("again");
    }
  }, [finding]);
  useEffect(() => {
    const input = field.current!;
    const page = body.current!;
    const dialog = page.closest("dialog")!;
    let ranges: Range[] = [];
    let current = -1;
    // The place that a search starts at: where the person reads, or the match
    // that they went to.
    let from: number | undefined;
    // Where the document was when the bar closed.
    let rest = 0;
    const place = (range: Range) =>
      range.getBoundingClientRect().top -
      page.getBoundingClientRect().top +
      page.scrollTop;
    const show = () => {
      mark(page, ranges, current);
      setResult(
        ranges.length
          ? `${current + 1} of ${ranges.length}`
          : input.value &&
              noMatches(input.value, (query) => !!findIn(page, query).length),
      );
    };
    const search = () => {
      from ??= page.scrollTop;
      ranges = findIn(page, input.value);
      current = Math.max(
        0,
        ranges.findIndex((range) => place(range) >= from!),
      );
      if (ranges.length) reveal(ranges[current], page);
      show();
    };
    const step = (by: -1 | 1) => {
      if (!ranges.length) return search();
      current = (current + by + ranges.length) % ranges.length;
      reveal(ranges[current], page);
      from = place(ranges[current]);
      show();
    };
    // The word stays in the field, and the search goes on from its match
    // when the person did not move the document.
    const again = () => {
      if (page.scrollTop !== rest) from = undefined;
      search();
    };
    const stop = () => {
      ranges = [];
      rest = page.scrollTop;
      mark(page, ranges);
      for (const name of marks) CSS.highlights?.delete(name);
      setResult("");
      setFinding(false);
    };
    // The match stays selected, so that the copy key takes it.
    const close = () => {
      const match = ranges[current];
      stop();
      page.focus({ preventScroll: true });
      if (!match || drawingOf(match)) return;
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(match);
    };
    control.current = (act) =>
      act === "close" ? close() : act === "again" ? again() : step(act);
    const open = () => {
      if (document.activeElement === input) input.select();
      else setFinding(true);
    };
    opener.current = open;
    // A click on something else closes the bar, and a visit to another app
    // does not. See the terminal.
    const onBlur = () => {
      if (document.activeElement !== input) stop();
    };
    const onCopy = (event: ClipboardEvent) => {
      if (input.selectionStart !== input.selectionEnd || !ranges.length) return;
      if (drawingOf(ranges[current])) return;
      event.preventDefault();
      event.clipboardData!.setData("text/plain", ranges[current].toString());
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      const command = matchCommand(event, currentPlatform(), defaults);
      const inField = event.target === input;
      if (command === "terminal.find" || findsInBrowser(event)) open();
      else if (!inField) return;
      else if (command === "terminal.find-next") step(1);
      else if (command === "terminal.find-previous") step(-1);
      else if (event.key === "Enter") step(event.shiftKey ? -1 : 1);
      else if (event.key === "Escape") close();
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    const onWheel = () => (from = undefined);
    // A drawing takes the place of its text, and a reply the place of the
    // screen. The current match stays, or the one after it is taken.
    const changes = new MutationObserver(() => {
      const old = ranges[current];
      if (!input.value || document.activeElement !== input) return;
      ranges = findIn(page, input.value);
      const next = ranges.findIndex(
        (range) =>
          old && range.compareBoundaryPoints(Range.START_TO_START, old) >= 0,
      );
      current = Math.max(0, next);
      show();
    });
    changes.observe(page, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    input.addEventListener("input", search);
    input.addEventListener("blur", onBlur);
    input.addEventListener("copy", onCopy);
    dialog.addEventListener("keydown", onKeyDown);
    page.addEventListener("wheel", onWheel, { passive: true });
    return () => {
      stop();
      changes.disconnect();
      input.removeEventListener("input", search);
      input.removeEventListener("blur", onBlur);
      input.removeEventListener("copy", onCopy);
      dialog.removeEventListener("keydown", onKeyDown);
      page.removeEventListener("wheel", onWheel);
    };
  }, [body, opener]);
  const platform = currentPlatform();
  return (
    <FindBar
      label={`Find in ${where}`}
      hint="A capital letter matches case · Enter next · Shift+Enter previous · Esc close"
      field={field}
      hidden={!finding}
      result={result}
      previous={
        shortcutLabel("terminal.find-previous", platform, defaults) ||
        "Shift+Enter"
      }
      next={shortcutLabel("terminal.find-next", platform, defaults) || "Enter"}
      step={(by) => control.current?.(by)}
      close={() => control.current?.("close")}
    />
  );
}
