/** Asks the dialog on top to close. One that has a reason to stay refuses. */
export function closeTopDialog() {
  [...document.querySelectorAll("dialog[open]")]
    .at(-1)
    ?.dispatchEvent(new Event("cancel", { cancelable: true }));
}

/** Escape asks the dialog on top to close. A browser lets a page refuse its
 * own request only a few times. It then shuts the dialog, and the page still
 * counts it as open. So the page takes the key before the browser does. */
export function escapeDialog(event: KeyboardEvent) {
  if (
    event.key !== "Escape" ||
    event.defaultPrevented ||
    event.isComposing ||
    !document.querySelector("dialog[open]")
  )
    return;
  event.preventDefault();
  // A held key closes one thing.
  if (!event.repeat) closeTopDialog();
}
