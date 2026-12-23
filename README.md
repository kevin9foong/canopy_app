<div align="center">

# Canopy

**A desktop terminal with a built-in task board for your shell commands.**

[Why Canopy](#why-canopy) · [Quickstart](#quickstart) · [User guide](GUIDE.md)

</div>

Work in split terminals as usual. When you have commands to run later or in order, save them as tasks, pick the ones you want and let Canopy run them while you do something else.

## Why Canopy

### 1. Close the window without losing your shells

Your dev server, tests and Git session keep running in the background. Open Canopy again to reconnect. When you’re finished, **Quit** ends them all.

![Three Canopy panes showing a Git diff, a development server and a test run](docs/images/split-terminal.png)

### 2. Run only the tasks you choose

Saving a task never runs it. Select tasks from any project, preview the exact commands, then start the queue. Below, **Publish package** stays in Draft while the rest of the queue runs.

![Task board with Publish package in Draft, Generate client blocked, Validate schema running and Run lint done](docs/images/task-board.png)

### 3. Come back to clear results

A task waits until the tasks it depends on succeed. The dependency graph shows what is holding it up, and the morning report shows what passed, what is still running and what needs your attention.

<table>
<tr>
<td width="50%" valign="top"><img src="docs/images/dependencies.png" alt="Dependency graph showing Generate client waiting for Validate schema, which is still running" width="100%"></td>
<td width="50%" valign="top"><img src="docs/images/morning-report.png" alt="Morning report showing one blocked task, one running task and the successful lint output" width="100%"></td>
</tr>
</table>

*Screenshots use an offline sample project.*

## Quickstart

Canopy is a **Windows preview** that you build from source. You need Node.js 24, stable Rust with a compatible linker, PowerShell 7 and WebView2.

```powershell
git clone https://github.com/kevin9foong/canopy_app.git
cd canopy_app
rustup component add rustfmt clippy
node dev.mjs bootstrap
node dev.mjs run-isolated
```

`bootstrap` checks your tools, installs dependencies and builds the app. `run-isolated` opens Canopy with a temporary profile, which is deleted when you quit.

### Run your first task

1. Press <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>B</kbd> to open the task board, then choose **New task**.
2. Enter a title, the full path of an existing folder and `echo CANOPY_OK` as the instruction. Choose **Shell** and **New**.
3. Under **Success checks**, enter `stdout contains:CANOPY_OK`. Save the draft.
4. Select the task, then choose **Add to queue** and **Start selected (1)**.
5. Open **Details** to see the result.

Tasks run in `cmd.exe` with your account's permissions and only `System32` on PATH, so use full paths for tools such as Node.js or Git.

<details>
<summary>Platform and agent support</summary>

Windows is the primary test platform. macOS verification is pending. Optional managed Codex runs use a local model in read-only mode. Managed Claude Code is unavailable.

</details>

[Development and tests](DEVELOPMENT.md) · [macOS handoff](MAC-HANDOFF.md) · [Terminal compatibility](PARITY.md)
