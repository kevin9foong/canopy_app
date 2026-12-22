export const defaultFontSize = 14;

type Key = Pick<
  KeyboardEvent,
  "key" | "ctrlKey" | "shiftKey" | "altKey" | "metaKey"
>;

export function shortcut(event: Key, size: number) {
  if (!event.ctrlKey || event.altKey || event.metaKey) return;
  const key = event.key.toLowerCase();
  if (event.shiftKey && key === "c") return "copy";
  if (event.shiftKey && key === "v") return "paste";
  if (key === "+" || key === "=") return Math.min(size + 1, 32);
  if (key === "-") return Math.max(size - 1, 8);
  if (key === "0") return defaultFontSize;
}
