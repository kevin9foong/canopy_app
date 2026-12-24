import { expect, test } from "vitest";
import guide from "../GUIDE.md?raw";
import { commands, shortcutLabel, type CommandId } from "./commands";
import { defaults } from "./keymap";

// The key table for macOS in the guide, as the command table gives it.
function table() {
  const ids = Object.keys(commands) as CommandId[];
  const rows = ids.flatMap((id) => {
    const keys = shortcutLabel(id, "mac", defaults);
    if (!keys) return [];
    const { label } = commands[id];
    if (id === "group.select-1") return [`| Tab 1 to Tab 8 | ⌘1 to ⌘8 |`];
    if (/^group\.select-\d$/.test(id)) return [];
    return [`| ${label} | ${keys} |`];
  });
  return ["| Action | Keys |", "| --- | --- |", ...rows].join("\n");
}

test("the guide lists every macOS key as the app has it", () => {
  const [, listed] =
    /<!-- mac-keys -->\n([\s\S]*?)\n<!-- \/mac-keys -->/.exec(guide) ?? [];
  expect(listed).toBe(table());
});
