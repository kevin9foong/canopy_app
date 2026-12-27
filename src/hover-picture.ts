import { imageType } from "./file-links";

/** Where the path is on the screen, in points. */
type Place = { left: number; top: number; bottom: number };

// The pointer crosses paths on its way to other things. A file is read only
// when the pointer rests on its path.
const rest = 300;
// A program that draws its screen again makes the terminal report that the
// pointer left the path and came back.
const grace = 150;
const gap = 6;

/**
 * Shows a small picture of an image file while the pointer is on its path.
 * It lies over the terminal, so the output keeps its place, and it takes no
 * clicks.
 */
export function hoverPicture(
  read: (path: string) => Promise<ArrayBuffer>,
  hint: string,
) {
  let current: { path: string; place: Place } | undefined;
  let card: HTMLElement | undefined;
  let url: string | undefined;
  let opening: ReturnType<typeof setTimeout> | undefined;
  let closing: ReturnType<typeof setTimeout> | undefined;

  const hide = () => {
    clearTimeout(opening);
    clearTimeout(closing);
    card?.remove();
    if (url) URL.revokeObjectURL(url);
    current = card = url = undefined;
  };

  // Below the path, or above it when there is more room there.
  const put = () => {
    if (!card || !current) return;
    const { left, top, bottom } = current.place;
    const { width, height } = card.getBoundingClientRect();
    const below = bottom + gap;
    const fits = below + height <= innerHeight - gap;
    const y = fits || top < innerHeight - bottom ? below : top - gap - height;
    const x = Math.min(left, innerWidth - gap - width);
    card.style.left = Math.max(gap, x) + "px";
    card.style.top = Math.max(gap, y) + "px";
  };

  const open = (content: HTMLElement, note: string) => {
    card = document.createElement("div");
    card.className = "hover-picture";
    card.role = "tooltip";
    const text = document.createElement("small");
    text.textContent = note;
    card.append(content, text);
    document.body.append(card);
    put();
  };

  const load = async (asked: typeof current) => {
    const { path } = asked!;
    const image = new Image();
    let made: string | undefined;
    let fault = "This image cannot be shown";
    try {
      const data = await read(path).catch((reason) => {
        // The reason has the whole path, so it says which folder was read.
        fault = String(reason?.message ?? reason);
        throw reason;
      });
      made = URL.createObjectURL(new Blob([data], { type: imageType(path) }));
      image.src = made;
      await image.decode();
    } catch {
      if (made) URL.revokeObjectURL(made);
      if (current === asked) open(document.createElement("span"), fault);
      return;
    }
    if (current !== asked) return URL.revokeObjectURL(made);
    url = made;
    open(image, hint);
  };

  // A key goes to the program, and a click can open the file. The key that
  // a click needs does neither.
  const onKey = ({ key }: KeyboardEvent) => {
    if (!["Meta", "Control", "Shift", "Alt"].includes(key)) hide();
  };
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("mousedown", hide, true);
  window.addEventListener("blur", hide);

  return {
    show(path: string, place: Place) {
      if (current?.path === path) {
        clearTimeout(closing);
        current.place = place;
        return put();
      }
      hide();
      const asked = (current = { path, place });
      opening = setTimeout(() => void load(asked), rest);
    },
    leave() {
      clearTimeout(closing);
      closing = setTimeout(hide, grace);
    },
    dispose() {
      hide();
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("mousedown", hide, true);
      window.removeEventListener("blur", hide);
    },
  };
}
