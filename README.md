<div align="center">

# Canopy

**A desktop workspace for your terminals, tasks and coding agents.**

[Why Canopy](#why-canopy) · [Quickstart](#quickstart) · [User guide](GUIDE.md)

</div>

Group terminals by project and work in split panes. When you have commands to run later or in order, save them as tasks, pick the ones you want and let Canopy run them while you do something else.

## Why Canopy

### 1. Keep every project’s terminals in one place

Group repositories into projects, open a terminal in any folder and split it into panes. Close the window and your shells keep running. Open Canopy again to reconnect. When you’re finished, **Quit** ends them all.

![Canopy sidebar with the Atlas and Beacon projects beside three panes showing a Git diff, a development server and a test run](docs/images/workspace.png)

### 2. Run only the tasks you choose

Saving a task never runs it. Select tasks from any project, preview the exact commands, then start the queue. Below, **Publish package** stays in Draft while the rest of the queue runs.

![Task board with Publish package in Draft, Generate client blocked, Validate schema running and Run lint done](docs/images/task-board.png)

A task waits until the tasks it depends on succeed. The dependency graph shows what is holding it up, and the morning report shows what passed, what is still running and what needs your attention.

<table>
<tr>
<td width="50%" valign="top"><img src="docs/images/dependencies.png" alt="Dependency graph showing Generate client waiting for Validate schema, which is still running" width="100%"></td>
<td width="50%" valign="top"><img src="docs/images/morning-report.png" alt="Morning report showing one blocked task, one running task and the successful lint output" width="100%"></td>
</tr>
</table>

### 3. Plan agent work beside your shell tasks

Use the Codex or Claude Code CLI in a terminal pane, next to your code and tests. If Codex is waiting for your approval when you close the window, it’s still waiting when you come back. On the board, plan tasks for either agent, and pass one Codex task’s answer to the next.

![Task cards showing a Claude Code draft, a Codex task waiting for another Codex task that is running, and a finished shell task](docs/images/agent-tasks.png)

| | In a terminal pane | On the task board |
| --- | --- | --- |
| **Codex** | Tested on Windows | On macOS, runs your own Codex in the task's folder. On Windows, runs read-only with a local model server, after [setup](GUIDE.md#optional-local-codex-prompts-and-goals) |
| **Claude Code** | Not tested yet | On macOS, runs your own Claude Code in the task's folder. On Windows, drafts only |

*Screenshots use offline sample data.*

## Quickstart

Canopy is a **Windows preview** that you build from source. You need Node.js 24, stable Rust with a compatible linker, PowerShell 7 and WebView2.

```powershell
git clone https://github.com/kevin9foong/canopy_app.git
cd canopy_app
rustup component add rustfmt clippy
node dev.mjs bootstrap
node dev.mjs run-isolated
```

`bootstrap` checks your tools, installs dependencies and builds the app. `run-isolated` opens Canopy with a temporary profile, which is deleted when you quit. On macOS, each terminal is your own login shell in your home folder, with your prompt and your tools. On Windows, each terminal runs `cmd` with a temporary home folder.

### Use Canopy as your terminal on macOS

`run-isolated` forgets your tabs, panes and settings when you quit. To keep them, build the app. You need Node.js 24, stable Rust and the Xcode command line tools.

```sh
node dev.mjs bootstrap
node tools/package.mjs
```

`package.mjs` prints the folder of the build. Unzip `Canopy-<version>-macos-<arch>.zip` from that folder and open `Canopy.app`. It starts your login shell, and it brings back your tabs and panes at the next launch. The build is signed for your Mac only.

### Run your first task

1. Press <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>B</kbd> to open the task board, then choose **New task**.
2. Enter a title, the full path of an existing folder and `echo CANOPY_OK` as the instruction. Choose **Shell** and **New**.
3. Under **Success checks**, enter `stdout contains:CANOPY_OK`. Save the draft.
4. Select the task, then choose **Add to queue** and **Start selected (1)**.
5. Open **Details** to see the result.

Shell tasks run in `cmd.exe` with your account's permissions and only `System32` on PATH, so use full paths for tools such as Node.js or Git.

Windows is the primary test platform. macOS verification is pending.

[Development and tests](DEVELOPMENT.md) · [macOS handoff](MAC-HANDOFF.md) · [Terminal compatibility](PARITY.md)
