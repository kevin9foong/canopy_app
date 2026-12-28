<div align="center">

<picture>
  <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/images/hero-dark-still.webp">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/hero-light-still.webp">
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.webp">
  <img src="docs/images/hero-light.webp" width="100%" alt="Canopy. Loose terminals with Claude Code, Codex, Gemini CLI and OpenCode drift under a canopy of leaves, then gather into one window. One prompt, Rate limit our API, plan it, build it, test it, review it, branches into four roles: planner, builder, tester and reviewer. Each role goes to one agent. When all four are done, the leaves turn green.">
</picture>

# One window for all your coding agents

Run Claude Code, Codex, Gemini CLI, OpenCode and your dev servers side by side, grouped by project.<br>Canopy tells you which one is waiting for you.

**Coming next:** write one prompt, and Canopy gives each agent its role. [See the roadmap](#roadmap)

[![Download for macOS](https://img.shields.io/badge/Download_for_macOS-1f8a6b?style=for-the-badge&logo=apple&logoColor=white)](https://github.com/kevin9foong/canopy_app/releases/latest) &nbsp; [![Download for Windows](https://img.shields.io/badge/Download_for_Windows-3a4454?style=for-the-badge)](https://github.com/kevin9foong/canopy_app/releases/latest)

[Install](#install) · [Shortcuts](#shortcuts) · [Roadmap](#roadmap) · [User guide](GUIDE.md) · [Changelog](CHANGELOG.md)

</div>

<br>

## See which agent needs you

<img src="docs/images/sign-bell.svg" height="16" align="absmiddle" alt="Bell"> needs your answer. &nbsp; <img src="docs/images/sign-done.svg" height="16" align="absmiddle" alt="Dot"> is done. &nbsp; <img src="docs/images/sign-working.svg" height="16" align="absmiddle" alt="Half-filled circle"> is still working.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/agent-bell-still.webp">
  <img src="docs/images/agent-bell.webp" width="100%" alt="Claude Code is in view when a bell shows beside Codex in the sidebar. A click on Codex shows its question about a command. After approval, the command runs.">
</picture>

## Hand work from one agent to the next

Write a prompt, then choose **+** to add the agent that comes next. Each one starts fresh, with the results of those before it.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/tasks-still.webp">
  <img src="docs/images/tasks.webp" width="100%" alt="Four tasks run as a flow. Plan the limiter finishes. Build it and Write the tests then run side by side. Build it needs a person because a command is not allowed, then goes on. Review both starts when the two are done.">
</picture>

## Read replies as documents

Press <kbd>⇧⌘R</kbd> or <kbd>Ctrl+Shift+R</kbd> to see the last reply with its tables and Mermaid diagrams drawn.

<img src="docs/images/preview.png" width="100%" alt="Preview shows the last reply of Claude Code as a document with a heading, a flowchart and a table.">

## Close the window and keep your work

<img src="docs/images/keep-running.svg" width="100%" alt="Three steps. Close the window. The shells for claude, npm run dev and npm test keep running. Open Canopy again to find the same tabs, panes and shells.">

To end your shells, choose **Quit**. Your tabs and panes come back at the next launch, with new shells.

## Make it look like yours

Choose from 11 colour themes, one for light mode and one for dark.

<img src="docs/images/themes.png" width="100%" alt="One Canopy window in five of its colour themes: Tokyo Night, Dracula, Gruvbox Dark, Catppuccin Latte and Rosé Pine Dawn.">

## Install

| | Get this from the [latest release](https://github.com/kevin9foong/canopy_app/releases/latest) | The first time you open it |
| --- | --- | --- |
| **macOS**, Apple silicon or Intel | `Canopy_…_universal.dmg` | Open **System Settings > Privacy & Security**, then choose **Open Anyway** |
| **Windows**, x64 | `Canopy_…_x64-setup.exe` | Choose **More info**, then **Run anyway** |

Your computer shows a warning because the builds don't have a paid signing certificate yet. Canopy updates itself after that.

**Start your first project**

1. Choose **New project…** in the sidebar and add your repo folders.
2. Select a folder to open a terminal in it.
3. Run `claude`, `codex` or any other command.

## Shortcuts

| | macOS | Windows |
| --- | --- | --- |
| New tab | <kbd>⌘T</kbd> | <kbd>Ctrl+Shift+T</kbd> |
| Split right | <kbd>⌘D</kbd> | <kbd>Ctrl+Shift+D</kbd> |
| Split down | <kbd>⇧⌘D</kbd> | <kbd>Ctrl+Shift+E</kbd> |
| Move between panes | <kbd>⌥⌘Arrow</kbd> | <kbd>Alt+Arrow</kbd> |
| Preview the last reply | <kbd>⇧⌘R</kbd> | <kbd>Ctrl+Shift+R</kbd> |
| Tasks | <kbd>⇧⌘B</kbd> | <kbd>Ctrl+Shift+B</kbd> |

The [user guide](GUIDE.md#use-canopy-on-macos) lists the rest.

## Roadmap

Both of these are planned, and not in the app yet.

<table>
<tr>
<td width="50%" valign="top">

<img src="docs/images/roadmap-issues.svg" width="100%" alt="A sketch. Issues on GitHub start work for agents in Canopy, which plan, build and review. The results go back to the issues.">

**Agent orchestration with GitHub issues sync**

Start a flow of agents from one prompt or from an issue, and see the issue update as they finish.

</td>
<td width="50%" valign="top">

<img src="docs/images/roadmap-personas.svg" width="100%" alt="A sketch. A planner, a builder and a reviewer each have their own instructions. The reviewer is given to the task Check the rate limiter.">

**Agent personas**

Start with a ready-made role, such as planner or reviewer, or describe your own. Then give it to any agent.

</td>
</tr>
</table>

Want one of these sooner, or something else? [Open an issue](https://github.com/kevin9foong/canopy_app/issues).

## Good to know

- **Your work stays on your computer.** Canopy has no account and no telemetry. It goes online only to get its own updates from GitHub.
- **Tasks run agents on macOS.** They use the Claude Code or Codex that you installed, [with your settings](GUIDE.md#run-claude-code-and-codex-tasks-on-macos). On Windows tasks run commands, and Codex in an [optional local mode](GUIDE.md#optional-local-codex-prompts-and-goals).
- **Tasks run with your account's permissions.** Read each one before you run it. Commands in tasks don't read your shell profile, so use full paths for tools such as Node.js.
- **The footer shows what is left of your agent limits.** Codex needs no setup. For Claude Code, which works on macOS only, select the meter, then **Show Claude usage**.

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

<sub>The pictures show the real interface with sample data. The roadmap pictures are sketches.</sub>
