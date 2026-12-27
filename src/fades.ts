import type { RefCallback } from "react";

/** Marks the sides at which a box has more to see. preview.css fades them. */
export function look(box: HTMLElement) {
  const hidden = box.scrollWidth - box.clientWidth;
  box.toggleAttribute("data-before", box.scrollLeft > 1);
  box.toggleAttribute("data-after", hidden - box.scrollLeft > 1);
  const under = box.scrollHeight - box.clientHeight;
  box.toggleAttribute("data-below", under - box.scrollTop > 1);
}

/** Keeps those marks right on a box that scrolls to the side. */
export const fades: RefCallback<HTMLElement> = (box) => {
  if (!box) return;
  const update = () => look(box);
  const sizes = new ResizeObserver(update);
  sizes.observe(box);
  box.addEventListener("scroll", update, { passive: true });
  return () => {
    sizes.disconnect();
    box.removeEventListener("scroll", update);
  };
};
