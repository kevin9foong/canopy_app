<div align="center">

<img src="icons/icon.svg" width="112" alt="">

# Canopy

**The terminal for people who run coding agents in more than one repo.**

[![Latest release](https://img.shields.io/github/v/release/kevin9foong/canopy_app?label=release&color=48c3a0)](https://github.com/kevin9foong/canopy_app/releases/latest)
![Runs on macOS and Windows](https://img.shields.io/badge/runs%20on-macOS%20%7C%20Windows-2b313c)

[**Download**](https://github.com/kevin9foong/canopy_app/releases/latest) · [Install](#install) · [Shortcuts](#shortcuts) · [User guide](GUIDE.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/workspace-dark.png">
  <img src="docs/images/workspace-light.png" width="100%" alt="A Canopy window. The sidebar groups terminals under the projects Atlas and Beacon. Claude Code, a development server and a test run share the window in three panes. In the sidebar, Codex is marked Bell.">
</picture>

</div>

<br>

Claude Code is in one repo, Codex is in another, and a dev server is running somewhere. Canopy keeps them in one window, grouped by project, and tells you which one is waiting for you.

## See which agent needs you

When an agent waits for your answer, its tab shows a bell. Click it to answer. When an agent is done, its tab shows a dot. A tab that still works shows no sign. The footer shows how much of your Codex and Claude Code limits is left.

<img src="docs/images/agent-bell.gif" width="100%" alt="Codex is marked Bell in the sidebar while Claude Code is in view. A click on Codex shows its question about a command. After approval, the command runs.">

## Read replies as documents

Press <kbd>⇧⌘R</kbd> or <kbd>Ctrl+Shift+R</kbd> to open the agent's last reply with its tables laid out and its Mermaid diagrams drawn.

<img src="docs/images/preview.png" width="100%" alt="Preview shows the last reply of Claude Code as a document with a heading, a flowchart and a table.">

## Close the window and keep your work

<img src="docs/images/keep-running.svg" width="100%" alt="Three steps. Close the window. The shells for claude, npm run dev and npm test keep running. Open Canopy again to find the same tabs, panes and shells.">

**Quit** is what ends your shells. The next launch brings back your tabs and panes with new shells.

## Give each step to a fresh agent

Write a prompt, then choose **+** to add the agent that comes next, or two that work side by side. Each one starts with a fresh context and the results of those before it. Canopy runs them in order and tells you which one needs you.

<img src="docs/images/tasks.png" width="100%" alt="The Tasks page of a project. Research the schema is done. Build the client needs you because it was not allowed to run npm test. Build the page is running. Review both waits for Build the client.">

## Make it look like yours

Choose from 11 colour themes, one for light mode and one for dark.

<img src="docs/images/themes.png" width="100%" alt="One Canopy window in five colour themes: Tokyo Night, Dracula, Gruvbox Dark, Catppuccin Latte and Rosé Pine Dawn.">

## Install

Download the file for your computer from the [latest release](https://github.com/kevin9foong/canopy_app/releases/latest). Canopy updates itself after that.

| | Download | The first time you open it |
| --- | --- | --- |
| **macOS**, Apple silicon or Intel | `Canopy_…_universal.dmg` | Open **System Settings > Privacy & Security**, then choose **Open Anyway** |
| **Windows**, x64 | `Canopy_…_x64-setup.exe` | Choose **More info**, then **Run anyway** |

Your computer shows a warning because the builds don't have a paid signing certificate yet.

Then start your first project:

1. Choose **Projects** at the bottom of the window, then **New project…**, and add your repo folders.
2. Select a folder to open a terminal in it.
3. Run `claude`, `codex` or any other command.

## Shortcuts

| | macOS | Windows |
| --- | --- | --- |
| New tab | <kbd>⌘T</kbd> | <kbd>Ctrl+Shift+T</kbd> |
| Split right | <kbd>⌘D</kbd> | <kbd>Ctrl+Shift+D</kbd> |
| Split down | <kbd>⇧⌘D</kbd> | <kbd>Ctrl+Shift+E</kbd> |
| Move between panes | <kbd>⌥⌘Arrow</kbd> | <kbd>Alt+Arrow</kbd> |
| Preview output | <kbd>⇧⌘R</kbd> | <kbd>Ctrl+Shift+R</kbd> |
| Tasks | <kbd>⇧⌘B</kbd> | <kbd>Ctrl+Shift+B</kbd> |

The [user guide](GUIDE.md#use-canopy-on-macos) lists the rest.

## Before you start

- **Your work stays on your computer.** Canopy has no account and no telemetry. It goes online only to get its own updates from GitHub.
- **Tasks run agents on macOS.** They use the Claude Code or Codex that you installed, [with your settings](GUIDE.md#run-claude-code-and-codex-tasks-on-macos). On Windows tasks run commands, and Codex in an [optional local mode](GUIDE.md#optional-local-codex-prompts-and-goals).
- **Commands in tasks don't read your shell profile.** Use full paths for tools such as Node.js. Tasks run with your account's permissions, so read each one before you run it.
- **Claude Code limits show on macOS only.** Select the meter in the footer, then **Show Claude usage**. Codex limits need no setup.

## Build from source

You need Node.js 24 and stable Rust. On macOS, also install the Xcode command line tools. On Windows, also install PowerShell 7, WebView2 and a linker for Rust.

```sh
git clone https://github.com/kevin9foong/canopy_app.git
cd canopy_app
rustup component add rustfmt clippy
node dev.mjs bootstrap
node dev.mjs run-isolated
```

`run-isolated` opens Canopy with a temporary profile and deletes it when you quit. See the [development guide](DEVELOPMENT.md) for tests and releases.

Found a bug or missing something? [Open an issue](https://github.com/kevin9foong/canopy_app/issues). The [changelog](CHANGELOG.md) lists what is new.

<sub>The pictures show the real interface with sample data.</sub>
