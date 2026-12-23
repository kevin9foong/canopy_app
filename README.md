# Canopy

Canopy is a desktop terminal for keeping shells and selected tasks running across workspaces. Split a pane, close the window and reopen it to reconnect to the same running shell. Use the board to choose which tasks may run, review dependencies and inspect results.

**Development build.** Windows is the primary test platform. macOS desktop acceptance, terminal compatibility and live provider trials remain open. No signed release is available. The current candidate has passed local Windows functional checks. Performance under sustained load remains unverified for this build.

## Try it on Windows

Install Node.js 24, stable Rust with a compatible linker, PowerShell 7 and the WebView2 Runtime. Use an interactive desktop and run these commands from the repository root.

```powershell
rustup component add rustfmt clippy
npm ci
cargo fetch --locked
node dev.mjs doctor
node dev.mjs bootstrap
node dev.mjs run-isolated
```

The isolated launcher creates a temporary profile. Closing the window detaches it. Press Enter in the launcher to reconnect. Choosing **Quit** ends the runtime and its shells.

## Check a change

Run `npm test` for frontend tests and `cargo test --locked --test virtual_night --test night_cutoff` for scheduler tests using simulated time. The full Windows check, `node dev.mjs check`, opens test windows and uses keyboard input. Use a dedicated desktop for that run.

Local test fixtures simulate model responses. The optional managed Codex mode is disabled by default. Review commands and working directories before starting a queue. Shell tasks run with your account permissions.

- [Development and validation](DEVELOPMENT.md)
- [Windows installation and operation](GUIDE.md)
- [macOS verification handoff for RC20](MAC-HANDOFF.md)
- [Terminal compatibility](PARITY.md)

The public repository contains source and tests. Local profiles, release evidence and installer binaries stay outside version control.
