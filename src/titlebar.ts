// On macOS the title bar is an overlay: the page draws under it and the
// window buttons float on top. This many pixels at the top of the window
// stand in for the native title bar.
export const titlebarHeight = 38;

export function hasOverlayTitlebar() {
  return document.documentElement.dataset.titlebar === "overlay";
}

const controls =
  "button, input, select, textarea, a, summary, [role=tab], [contenteditable]";

// Make the empty part of that strip behave like a title bar: drag moves the
// window and a double-click zooms it. Controls in the strip keep their clicks.
export function watchTitlebar(drag: () => void, zoom: () => void) {
  const press = (event: MouseEvent) => {
    if (event.button !== 0 || event.clientY > titlebarHeight) return;
    if ((event.target as Element).closest(controls)) return;
    event.preventDefault();
    if (event.detail === 2) zoom();
    else drag();
  };
  document.addEventListener("mousedown", press);
  return () => document.removeEventListener("mousedown", press);
}
