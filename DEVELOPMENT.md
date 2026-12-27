# Canopy development commands

Run these commands at the repository root on an interactive Windows desktop for the Windows scenarios below. The entry point resolves tools relative to this worktree. See the separate Mac instructions below.

| Command | Purpose |
| --- | --- |
| `node dev.mjs doctor` | Check Node, npm, Rust, formatting and lint tools, linker, PowerShell 7, WebView2 and direct packages. Failures stop bootstrap. Warnings identify missing dependencies or a missing debug build. |
| `node dev.mjs bootstrap` | Install locked npm packages if missing, build the frontend and compile the debug executable. Dependency setup may need registry access. Use `--install` to explicitly reinstall locked frontend dependencies. |
| `node dev.mjs run-isolated` | Launch the debug build with disposable state and no browser debugging port. On Windows each terminal is a cmd session with a disposable home. On macOS each terminal is your own login shell in your home folder, and only Canopy's own state (tabs, panes, settings, the board) is disposable. Closing detaches the view. Press Enter in the launcher to reopen it. Quit exits the runtime and removes its temporary profile and working files. |
| `node dev.mjs scenario concurrent` | Exercise two independent windows, real keyboard input, close and reopen, fixture output, Quit and cleanup. Other scenario names are `alternate`, `interactions`, `latency`, `missing` and `codex`. |
| `node dev.mjs check` | Run `node verify.mjs` with an isolated evidence directory. This requires bootstrapped dependencies. |
| `node dev.mjs benchmark` | Measure debug shell startup and 40 keydown-to-DOM samples. This measures the DOM echo, which can precede physical display. |
| `node dev.mjs collect-evidence RUN-ID` | Print SHA-256 hashes for the completed check, benchmark or scenario directory identified by the last component of its printed path. No files are uploaded. |

Use Node 24, npm, stable Rust with rustfmt and Clippy, a matching Windows linker, PowerShell 7 and WebView2. A local toolchain under .tools is selected when available. A linked Git worktree without one uses the toolchain in the main checkout. Its default build location is .tools/verify-target in the current worktree. A system Cargo installation uses its normal target directory. Keep any CARGO_TARGET_DIR override private to this worktree.

The default checks exercise local fixtures. To include installed Codex checks set `$env:CANOPY_CODEX_EXE = (Get-Command codex.exe -ErrorAction Stop).Source` in the same PowerShell session. Those probes use disposable configuration and local model responses. They never exercise a paid provider. The local model fixture cannot verify authenticated calls.

## Isolation and recovery

Each scenario gets a unique directory under .tools/runs. The concurrent profiles use separate temporary homes, command directories, owner files, reopen signals and WebView2 user-data directories. The browser runtime still needs the real Windows USERPROFILE during launch. The isolated shell receives a disposable home. The default-shell regression deliberately checks the Windows home path. The sandbox is a test fixture convention and does not restrict filesystem access by programs you run.

The root command `node verify.mjs` retains the original evidence destination for release runs. It replaces root screenshots. Keep local screenshots and their ledger together. For day-to-day checks use `node dev.mjs check` to preserve those artifacts. A failed check has no passing result file. Investigate the failed step and rerun it in a fresh profile. Do not end other development sessions to release a locked build.

## Deterministic browser and release checks

The browser check requires a local Chrome or Edge installation. Run `node dev.mjs scenario browser` after bootstrap to build the test entry in a temporary directory and drive the real React and xterm view. Playwright serves the exact build files in memory. The fixture controls synthetic output deadlines and the pump polling clock. Native rendering and clipboard timers still use real time.

Run `node tests/ipc-check.mjs` to compare the current API with the frozen V1 types. For intentional changes generate the TypeScript definitions with `UPDATE_BINDINGS=1` set only for `cargo test bindings_match` and review compatibility separately. Use a new protocol version for breaking changes. Never enable regeneration in verification.

The [Windows workflow](.github/workflows/verify.yml) invokes the same contract check and `node dev.mjs check`. The full check builds debug and release executables. The release test supplies a disposable LOCALAPPDATA and working directory, checks production profile selection and exercises the IPC boundary. Its shell can access the Windows account home. The debugger is supplied to the disposable WebView by the test process. It is not enabled by Canopy on ordinary launches.

## Native platform checks

Use `node dev.mjs check windows` on Windows and `node dev.mjs check macos` on macOS. Omitting the platform selects the current host. A mismatched platform fails. Both commands run the shared offline checks in a fresh output directory before the native desktop scenarios.

On a Mac use Node 24, npm, stable Rust with rustfmt and Clippy, Xcode command line tools with xcrun and Swift, Chrome or Edge, and an unlocked, interactive desktop with US input. Use an isolated test account with Accessibility and Screen Recording authorized for the test runner. The harness posts keys to the verified Canopy process and captures only its window. Avoid changing focus during the run. Run `node dev.mjs doctor`, `node dev.mjs bootstrap`, then `node dev.mjs check macos`. For just the native check after building, use `node dev.mjs scenario reattach`. The macOS workflow only compiles the driver and checks the build and unit tests.

The Mac test uses a fresh profile, Bash with startup files disabled, a working directory containing a space and a debug-only marker observer. It expects three view destruction and reattachment cycles with the same PID, ordered output, fresh input and explicit Quit. The killed-shell control must reopen ended with no replacement. Windows-only production controls, concurrency, benchmarks and installed Codex probes need separate Mac coverage. The macOS implementation targets the shell group and foreground PTY job on Quit. Separate background process groups can survive. Mac tests remain unverified until run on a native host.

## Multiple terminals on Windows

Use the plus button or Ctrl+Shift+T to open another shell. A new shell or a split starts in the folder of the pane it comes from when Canopy knows that folder: on macOS always, and on Windows when the shell reports it with OSC 7 or OSC 9;9. Otherwise it starts with the original launch settings. A project pane stays inside its project folder. Each shell can change directories independently. Use Ctrl+PageUp and Ctrl+PageDown or the sidebar to switch. The left footer button toggles the sidebar. Closing the native window detaches all shells. Reopening selects the last active one. Quit ends the runtime and its shells. This increment allows 32 entries per runtime, including ended shells. The active terminal reattaches from its grid when selected. View-local scrollback and selection do not survive a switch.

Run `node dev.mjs scenario multiplex` after bootstrap to exercise real Windows shells, hidden output, focus, reopening, one shell exiting and Quit with two live shells. `node dev.mjs check windows` includes this scenario. The original terminal command keeps addressing the first shell. Session-specific commands use IDs from the generated catalog. Regenerate all contracts with the same bindings_match command described above.

## Nested panes on Windows

Right-click a pane or use the footer menu. Ctrl+Shift+D opens a shell to the right. Ctrl+Shift+E opens one below. Click a pane or use Alt with an arrow to move focus. Drag a divider to resize. A focused divider accepts arrow keys, then Enter or Escape returns focus to the terminal. Ctrl+Shift+Z zooms the current pane or restores the split. The sidebar switches groups and returns to the last focused pane in each. Each pane needs at least 160 × 100 CSS pixels. A smaller viewport scrolls. Split geometry and window membership survive closing the view while the runtime stays alive.

Run `node dev.mjs scenario splits` after bootstrap to exercise three real cmd shells, extreme pointer drags and repeated zoom. The full Windows check includes this scenario and a separate browser focus and resizing test.

## Window ownership

Press Ctrl+Shift+P or right-click to move a pane to another group or window. Arrow keys and Enter operate the menu. Retry a busy move after input finishes. Close pane asks for confirmation before ending the session. The native window close button detaches the view. Starting Canopy again reconnects the main window and all other windows that own sessions. Quit is global. Quit ends all processes. The saved layout retains their positions as ended sessions. There are up to 32 sessions and 32 windows at once, including ended sessions and empty open windows. Closing an empty secondary window frees its slot.

Use `node dev.mjs scenario moves` after bootstrap on Windows. The full check also exercises ownership in both directions, detached output, layout recovery, closing an active foreground job and quitting from a secondary window.

## Project terminals

Expand the sidebar and choose New project. Supply a name and one absolute working folder per line, or choose folders in the system folder picker. Projects can start empty. Windows folders require drive-letter paths. The project model validates directories without requiring Git. Creating a project never starts a shell. Select a folder to open a shell there. A split inherits the same project and launch directory. The footer plus always creates a scratch shell. Move panes to a group with the same project and launch directory or to a separate group or window. The displayed folder identifies the original launch binding. Shell commands can change the current working directory.

The pencil beside a project edits its name and folders, or deletes it. Neither ends a shell or changes a file. A terminal keeps its project while the project lists its folder, also at another place in the list. Otherwise it moves to Scratch, in every window, and so does the terminal of a closed tab when it is reopened. A folder that is in the project already is not checked again, so a project with a missing folder can be renamed. The project keeps its place in the sidebar.

Drag the row of a tab in the sidebar to a project, to one of its folders or to Scratch. The `assign_tab` command changes the project of every pane of the tab, because the panes of one tab share a project and a folder. It ends no shell and changes no directory. A project with no folders refuses a tab, because workspace.json names a folder for each pane in a project.

The runtime never uses a project ID twice in one run. workspace.json numbers projects 1 to n, as earlier versions require.

The folder picker uses `rfd` without its `common-controls-v6` feature. Windows test binaries have no manifest for that feature and would not start.

Use `node dev.mjs scenario projects` on a bootstrapped Windows host with Git to exercise the scratch session, three isolated local Git directories, negative choices and reattachment. The full suite includes this scenario.

## Workspace recovery

Ctrl+Shift+PageUp and Ctrl+Shift+PageDown move the active group within its project or scratch list. Canopy periodically writes versioned layout metadata to a synced temporary file and renames it over workspace.json in the same profile. Treat this file and its backups as private. They contain local paths and project names. They exclude terminal output, input, environment variables and shell history.

Quit attempts a final save. If saving fails, fix write access and retry, or explicitly choose Quit without saving to abandon pending changes. A process restart restores nonempty secondary windows, split layouts and focus, and starts a fresh shell in each pane. Earlier output and running commands do not return. A pane in a missing project folder returns ended, and the folder stays listed. Invalid workspace data is retained as a workspace.invalid- backup before a fresh start. Windows outside available work areas move back on screen. A crash can lose changes since the last successful save.

Run `node dev.mjs scenario restart` on a bootstrapped Windows desktop to test cold recovery, missing folders, unreachable coordinates, malformed data and a failed final save. The moves scenario also checks a two-window restart.

## Activity and keyboard help

Choose ? or press Ctrl+Shift+/ to open Keyboard shortcuts. Escape returns to the current pane. New marks background output since the runtime last served a frame. Use the footer count to reveal the first hidden pane with new output, including a sibling hidden by zoom. Activity includes terminal control sequences and makes no claim about provider status. A frame read clears the flag even if that renderer subsequently disconnects.

Run `node dev.mjs scenario activity` to test 20 cmd sessions and a waiting offline helper at two WebView2 scales with reduced motion. Run the splits scenario for activity behind zoom.

## Task drafts

Ctrl+Shift+B opens the global board. Escape returns to the focused pane. Ctrl+Shift+N opens a draft with the selected terminal text. Untouched terminal selections are excluded from draft backups until you explicitly include or edit the instruction. Save draft or Ctrl+Enter persists the whole instruction to the local profile database tasks.sqlite. Review text for sensitive information before editing or saving. Press N on the board to create a blank task. Cancel and reopen the board to reload after a concurrent edit.

Use node dev.mjs scenario board for Windows draft persistence, keyboard, project and provider filters, and terminal focus tests at two scales. The splits scenario exercises return to a zoomed pane.

## Ordered queue

Select cards, choose Add to queue and inspect each instruction, target and prerequisite. Run now opens a single-task preview when the queue is empty. Drag a grip or use Up and Down. Include adds only the named prerequisite. Remove a changed revision and explicitly add the current one. Start selected authorizes exactly the saved order and revision set. Closing a view leaves the runtime active. Quit requests cancellation.

The current production runner accepts new isolated shell commands in existing absolute folders. On Windows use one local cmd line. The environment is restricted. The process still has the current user's filesystem access. Review all commands and working directories. Shell checks use the literal prefix `stdout contains:` followed by required text. Commands may store bounded stdout and stderr in tasks.sqlite. Managed agent execution and shell input interpolation are unavailable. One active run per profile, concurrency up to four. Unselected prerequisites block their dependents.

On Windows, run `node dev.mjs scenario queue` for an isolated native exercise or `cargo test --locked -p canopy-scheduler --test queue` for transaction and revision checks.

## Run evidence and navigation

Details shows the latest 20 attempts for a task, including pinned input attempt IDs, checks, output and artifacts. Managed execution is separate from the interactive terminal. Terminal in the evidence dialog returns to the current interactive shell. Ctrl+Shift+B returns to the board. The run filter shows historical membership with latest card status. The board polls progress every 750 ms while visible. Review status means the runtime cannot prove the outcome. Reconcile before running another command.

Run `node dev.mjs scenario run` to exercise the debug-only offline provider example in an isolated profile on Windows. It waits for simulated approval while an independent real command runs. The production executable cannot enable the simulated provider or approve it.

## Overnight limits

In the queue preview, choose an attempt budget (100 by default, retries included) and an optional local stop-launching time. Already running commands can finish. Opt in to Prevent system sleep to request idle system sleep prevention for this run. The display can sleep. This does not protect against manual sleep, closing the lid or shutdown. The guard is released when the worker exits. A denied request holds the run for review.

On Windows run `node dev.mjs scenario night` to test real cutoff, a one-attempt limit and power request cleanup. The run scenario also parks simulated approval or throttle while an unrelated command uses the single available slot. Check the scheduler clock tests with `cargo test --locked -p canopy-scheduler --test limits`.

## Recovery and run controls

A closed window can reattach while Canopy is running. Pause blocks new dispatch. Resume reopens the same active worker. Cancel run prevents further dispatch but lets in-flight commands finish. Stop processes also interrupts owned commands. Quitting stops the worker.

On cold restart, opening the board pauses prior active runs and retires unsent reservations. Pending work that may have been sent retains its leases and requires review. Inspect the actual command effects and process or provider status first. Only after verifying that work stopped, choose Review held lease and confirm. This records an interrupted result, preserves the original dispatch receipt and never authorizes a retry. Reselect deliberately. If effects remain uncertain, leave the lease held.

Task editor changes are backed up to the local SQLite profile. Wait for Draft backed up before closing. A recovered stale edit opens as a new draft. Save or Cancel clears its backup. A crash before the latest write completes can lose recent changes. Blank or invalid retry values recover as zero.

Use `node dev.mjs scenario recover` for isolated Windows window close, pause, cancel, stop, crash and editor recovery. Use `cargo test --locked -p canopy-scheduler --test crash -- --nocapture` for process exits during SQLite and dispatch transitions. Sleep here is a simulated clock jump.

## Release checks

Use `node dev.mjs benchmark load` on the release build, keeping other desktop workloads stopped. The workload includes 20 shells, four noisy panes and 1,000 cards. Run `cargo test --offline --locked --test virtual_night --test night_cutoff` for a simulated twelve hours and deadline regressions. Run `node node_modules/vitest/vitest.mjs run acceptance/soak-audit.test.mjs` for synthetic evidence checks. Both run in the normal gate. Use these tests for development without waiting on elapsed runs. The original engine run remains historical evidence only.

Run `node tools/package.mjs` on Windows. Only the release workspace has the private evidence archive used by `tools/ledger.mjs` and the original `acceptance/installed.mjs` scenario. For current packages use `acceptance/candidate.mjs`. Run `node tests/quality.mjs` to validate documentation links and source quality.

`icons/icon.icns` is the icon of `Canopy.app`. It is made from `icons/icon.svg`: render the SVG at 1024 px with a transparent background, scale it with `sips` to the sizes of an `.iconset` folder, then run `iconutil -c icns`.

### Installed Windows search and paste

Run `node acceptance/candidate.mjs SETUP NEW_OUTPUT SHA256 input` on an interactive Windows desktop. Replace SETUP with the local setup path, NEW_OUTPUT with an unused directory and SHA256 with the trusted setup digest. Keep the original package.json and source.sha256 beside the setup. The test verifies the package and installed payload, exercises search, cancels pending reads from a synthetic clipboard, checks fresh input, then runs the split, reconnect and killed-shell controls before uninstalling.

For a supplemental input check against an earlier build, run the same command from the exact build source snapshot using an absolute path to the newer candidate.mjs. Every original file must match the build manifest byte for byte, including line endings. The installed.json report records the build identity and the actual test files separately. This scenario does not exercise system clipboard permissions.

## Releasing

You start the [release workflow](.github/workflows/release.yml) by hand. The workflow chooses the version, builds a universal macOS app and a Windows x64 installer, and publishes them as a GitHub release. Installed copies offer the new version as soon as the workflow finishes.

1. On GitHub, open **Actions**, choose **Canopy release**, then choose **Run workflow**. Keep the `main` branch and leave the version empty. From a terminal, the same run is:

   ```
   gh workflow run release.yml
   ```

2. The workflow runs [commit-and-tag-version](https://github.com/absolute-version/commit-and-tag-version), which reads the titles of the commits on `main` since the last tag. A title with `!` before the colon, or a `BREAKING CHANGE:` line in a commit message, raises the major version. Otherwise a `feat` raises the minor version. Otherwise the patch version rises. [AGENTS.md](AGENTS.md) has the rules for titles. To see the version it would choose, run `npm run release -- --dry-run`.
3. To choose the version yourself, enter `major`, `minor`, `patch`, or a version such as `1.2.0` or `1.2.0-rc.1`.
4. The tool writes the version to `Cargo.toml` and `Cargo.lock`, adds the changes to `CHANGELOG.md`, commits them to `main` as `chore(release): 1.2.0`, and tags the commit `v1.2.0`. [.versionrc.json](.versionrc.json) and [tools/release-version.cjs](tools/release-version.cjs) tell it where the version is. This commit has no pull request, and the [verification workflow](.github/workflows/verify.yml) does not run on it. Pull `main` afterwards, so that your checkout has the new version.
5. When both builds pass, the workflow publishes the release as the latest release. Nobody tests the installers first, so merge only what you would ship. A version with a suffix, such as `1.2.0-rc.1`, is published as a pre-release for testers to download.
6. If a build fails, the release stays a draft that no installed copy sees. Choose **Re-run failed jobs**. If you run the workflow again with no commit since that release, it builds the same version. After a new commit, it makes a new version.

Installed copies read `latest.json` from the latest published release that is not a pre-release. Drafts and pre-releases never reach them.

A copy looks for an update when a window opens and every six hours. It offers only a higher version.

Only builds made with `tauri.release.conf.json` update themselves. Other builds, including those from `node tools/package.mjs`, never look for an update.

The first install shows a warning because the builds have no paid certificate. On macOS, open the app once, then choose **Open Anyway** in **System Settings > Privacy & Security**. On Windows, choose **More info**, then **Run anyway**. macOS can ask for privacy permissions again after each update, because an ad hoc signature changes with every build.

### Signing secrets

`TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` are repository secrets that sign the update packages. The public key is in `tauri.release.conf.json`. Keep a copy of the private key and its password outside GitHub, which cannot show them again. Installed copies accept only updates signed with this key. If you lose it, users must install a new version by hand.

### Add Apple signing

Join the Apple Developer Program and create a Developer ID Application certificate. Then add these repository secrets:

- `APPLE_CERTIFICATE`: the certificate and its key, exported as a `.p12` file and encoded in base64.
- `APPLE_CERTIFICATE_PASSWORD`: the password of the `.p12` file.
- `APPLE_SIGNING_IDENTITY`: the full certificate name, which starts with `Developer ID Application:`.
- `APPLE_ID`, `APPLE_PASSWORD`, and `APPLE_TEAM_ID`: the account, an app-specific password, and the team that notarize the app.

From the next release, the workflow signs and notarizes the macOS app with them. It also turns on the hardened runtime that notarization needs. The hardened runtime blocks programs in a Canopy shell from sending Apple Events or using the camera or microphone. If you need those, add an entitlements file and name it in `bundle.macOS.entitlements` before the first signed release. Windows signing is not set up.

### Build a release on your computer

Put `cargo` on your `PATH`. Create a key for testing with `npm run tauri signer generate`. Set `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` to its values. On macOS, set `APPLE_SIGNING_IDENTITY` to `-`. Then run `npm run tauri build -- --config tauri.release.conf.json --config FILE`, where `FILE` is a JSON file that sets `plugins.updater.pubkey` to the test public key. The command reformats `Cargo.toml`, so restore that file afterwards.
