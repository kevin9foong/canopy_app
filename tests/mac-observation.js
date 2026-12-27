// Only known synthetic output may travel over the test process's stdout.
// Preserve row counts and the distinction between empty and unexpected text.
(() => {
  // The rows are in the page only while the DOM draws them.
  const key = "canopy.settings.v1";
  if (!localStorage.getItem(key)) {
    localStorage.setItem(key, '{"gpu":false}');
    window.dispatchEvent(new StorageEvent("storage", { key }));
  }
  const fixture =
    /^(?:CNP>|START-[a-zA-Z0-9_-]+|DETACHED-[1-3]-[1-3]|FRESH-[1-3]|PID=\d+ TOKEN=\w+ SIZE=\d+x\d+)$/;
  const sanitize = (row) => {
    const text = row.textContent.replaceAll("\u00a0", " ").trimEnd();
    return !text || fixture.test(text) ? text : "[other]";
  };
  const cursor = document.querySelector(".xterm-cursor");
  const row = cursor?.parentElement;
  const status = document.querySelector('[role="status"]')?.textContent;
  return {
    lines: Array.from(document.querySelectorAll(".xterm-rows>div"), sanitize),
    cursor: row ? sanitize(row) : null,
    column: row
      ? Array.from(row.children)
          .slice(0, Array.from(row.children).indexOf(cursor))
          .map((e) => e.textContent)
          .join("").length
      : null,
    focus:
      document.activeElement?.classList.contains("xterm-helper-textarea") ??
      false,
    status: ["Live", "Session ended", "Connection lost"].includes(status)
      ? status
      : "",
  };
})();
