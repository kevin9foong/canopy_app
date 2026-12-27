import type { CommandId } from "./commands";

type Fixed = { label: string; mac: string; other: string };
export type Row = CommandId | Fixed;
/** The keys of the form of a task. Its buttons show them too. */
export const taskKeys = {
  save: { label: "Save task", mac: "⌘↩", other: "Ctrl+Enter" },
  next: { label: "Save and add next", mac: "⇧⌘↩", other: "Ctrl+Shift+Enter" },
} satisfies Record<string, Fixed>;
/** The rows of Keyboard shortcuts, by group. The guide lists the same rows. */
export const rows: Record<string, Row[]> = {
  Workspace: [
    "board.open",
    "board.draft",
    "terminal.new",
    "group.reopen",
    "group.close",
    "window.new",
    "window.close",
    "group.previous",
    "group.next",
    "group.move-up",
    "group.move-down",
    { label: "Go to tab 1 to 8", mac: "⌘1 – ⌘8", other: "" },
    "group.select-last",
    "sidebar.toggle",
    "tabs.focus",
    "app.quit",
    "settings.open",
    "help.shortcuts",
  ],
  Tasks: [
    { label: "New task on the page of tasks", mac: "N", other: "N" },
    taskKeys.save,
    taskKeys.next,
  ],
  Panes: [
    "pane.menu",
    "pane.split-right",
    "pane.split-down",
    { label: "Focus adjacent pane", mac: "⌥⌘Arrow", other: "Alt+Arrow" },
    "pane.previous",
    "pane.next",
    "pane.zoom",
    "pane.close",
    { label: "Resize pane", mac: "⌃⌘Arrow", other: "Alt+Shift+Arrow" },
    "pane.equalize",
    { label: "Resize focused divider", mac: "Arrow keys", other: "Arrow keys" },
  ],
  Terminal: [
    "terminal.find",
    "terminal.find-next",
    "terminal.find-previous",
    "terminal.preview",
    "terminal.prompt-previous",
    "terminal.prompt-next",
    "terminal.copy",
    "terminal.paste",
    "terminal.select-all",
    "terminal.clear",
    "terminal.scroll-top",
    "terminal.scroll-bottom",
    "terminal.font-bigger",
    "terminal.font-smaller",
    "terminal.font-reset",
    { label: "Start or end of line", mac: "⌘← / ⌘→", other: "" },
    { label: "Delete to start of line", mac: "⌘⌫", other: "" },
  ],
};
