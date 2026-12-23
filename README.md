<h1 align="center">Canopy</h1>

<p align="center"><strong>A desktop terminal that keeps your shells running and lets you choose which tasks run next.</strong></p>

<p align="center">
  <a href="#try-it-on-windows">Try it on Windows</a> ·
  <a href="GUIDE.md">User guide</a> ·
  <a href="DEVELOPMENT.md">Development</a> ·
  <a href="MAC-HANDOFF.md">macOS handoff</a>
</p>

![Canopy with a Git diff on the left, a development server above the test results on the right](docs/images/split-terminal.png)

## Close the window. Keep the shells.

Split a workspace into panes for your server, tests and Git commands. Close the window and reopen Canopy to reconnect to the same live processes. Choose **Quit** when you want to stop them.

## Run only what you select

Press **Ctrl+Shift+B** to open one task board across projects. Pick a few tasks, review their commands and dependencies, then start the queue. Everything else stays put.

![Canopy task board showing a draft publish task, client generation blocked by schema validation, and completed lint checks](docs/images/task-board.png)

*Sample project in Canopy’s offline demo. Lint has finished, client generation is waiting for schema validation, and publishing stays in Draft.*

## See what happened

Open the **Morning report** to find failed or blocked tasks and inspect their output. When you rerun a task, you can explicitly reuse a successful prerequisite instead of running it again.

## Try it on Windows

Build the preview from source with Node.js 24, stable Rust and a compatible linker, PowerShell 7 and the WebView2 Runtime.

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

The launcher uses a temporary profile. Close the window, then press **Enter** in the launcher to reconnect.

**Preview status** · Windows shell tasks run locally with your permissions. Managed Codex is opt-in and limited to a local model. Managed Claude Code is unavailable. macOS verification is pending. See [terminal compatibility](PARITY.md) for known gaps.
