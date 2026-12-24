import { expect, test } from "vitest";
import guide from "../GUIDE.md?raw";
import { commands, shortcutLabel } from "./commands";
import { defaults } from "./keymap";
import { rows } from "./shortcut-rows";

// The key table for macOS in the guide: the rows of Keyboard shortcuts.
function table() {
  const lines = Object.values(rows)
    .flat()
    .flatMap((row) => {
      const [label, keys] =
        typeof row === "string"
          ? [commands[row].label, shortcutLabel(row, "mac", defaults)]
          : [row.label, row.mac];
      return keys ? [`| ${label} | ${keys} |`] : [];
    });
  return ["| Action | Keys |", "| --- | --- |", ...lines].join("\n");
}

test("the guide lists every macOS key as the app has it", () => {
  const [, listed] =
    /<!-- mac-keys -->\n([\s\S]*?)\n<!-- \/mac-keys -->/.exec(guide) ?? [];
  expect(listed).toBe(table());
});
