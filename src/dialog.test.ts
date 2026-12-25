import { expect, test } from "vitest";

const sources = import.meta.glob<string>("./*.tsx", {
  query: "?raw",
  import: "default",
  eager: true,
});

// The styles of the title and of Close are in dialog.css, one time. A dialog
// that has Close with its key must use them, not styles of its own.
test("each dialog with Close and its key uses the shared header styles", () => {
  const key = "Close <kbd>Esc</kbd>";
  const files = Object.entries(sources).filter(([, text]) =>
    text.includes(key),
  );
  expect(files.length).toBeGreaterThanOrEqual(7);
  for (const [file, text] of files) {
    const at = text.indexOf(key);
    const button = text.slice(text.lastIndexOf("<button", at), at);
    expect(button, file).toContain('className="dialog-close"');
    expect(text, file).toContain('className="dialog-title"');
  }
});
