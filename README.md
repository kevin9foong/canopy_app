<div align="center">

# Canopy

**A desktop terminal with a task board. Keep your shells alive. Choose what runs.**

[Product tour](#product-tour) · [Developer quickstart](#developer-quickstart) · [User guide](GUIDE.md)

</div>

## Product tour

![Three Canopy panes showing a Git diff, a development server and a test run](docs/images/split-terminal.png)

**Close the window. Keep the shells.** Reopen Canopy to reconnect to your server, tests and Git session. **Quit** ends them.

### Run checks. Leave publishing for later.

![Atlas task board with Publish package in Draft, Generate client blocked, Validate schema running and Run lint done](docs/images/task-board.png)

Select tasks across projects, preview the commands and start just that queue. Here, **Publish package** stays in Draft.

<table>
<tr>
<td width="54%"><img src="docs/images/dependencies.png" alt="Generate client depends on Validate schema, which is still running" width="100%"></td>
<td width="46%">
<h3>What’s holding up the client?</h3>
Follow a blocked task to its prerequisite. Explore the dependency graph without changing the queue.
</td>
</tr>
<tr>
<td>
<h3>What finished while I was away?</h3>
Open the morning report to see what needs attention, what’s running and what passed. Inspect the output for each attempt.
</td>
<td><img src="docs/images/morning-report.png" alt="Morning report showing one blocked task, one running task and the successful lint output" width="100%"></td>
</tr>
</table>

*Screenshots show Canopy’s interface with an offline sample project.*

## Developer quickstart

**Windows preview** · Build from source with Node.js 24, stable Rust and a compatible linker, PowerShell 7 and WebView2.

```powershell
git clone https://github.com/kevin9foong/canopy_app.git
cd canopy_app
rustup component add rustfmt clippy
npm ci
cargo fetch --locked
node dev.mjs doctor
node dev.mjs bootstrap
node dev.mjs run-isolated
```

### Try your first run

| Try | How |
| --- | --- |
| Split the terminal | Press <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>D</kbd>. Close the window, then press <kbd>Enter</kbd> in the launcher to reconnect. |
| Create a shell task | Press <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>B</kbd> → **New task**. Choose **Shell** and **New**. Enter a title, a local folder’s absolute path and `echo CANOPY_OK` as the instruction. |
| Verify the output | Set **Success checks** to `stdout contains:CANOPY_OK`. Save the draft, select it and choose **Add to queue** → **Start selected (1)**. Open **Details** to see the result. |

The launcher uses a temporary profile. Commands run with your permissions.

<details>
<summary>Platform and agent support</summary>

Windows is the primary test platform. macOS verification is pending. Optional managed Codex runs use a local model in read-only mode. Managed Claude Code is unavailable.

</details>

[Development and tests](DEVELOPMENT.md) · [macOS handoff](MAC-HANDOFF.md) · [Terminal compatibility](PARITY.md)
