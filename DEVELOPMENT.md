# Canopy development commands

Run these commands at the repository root on an interactive Windows desktop for the Windows scenarios below. The entry point resolves tools relative to this worktree. See the separate Mac instructions below.

| Command                                | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `node dev.ts doctor`                  | Check Node, npm, Rust, formatting and lint tools, linker, PowerShell 7, WebView2 and direct packages. Failures stop bootstrap. Warnings identify missing dependencies or a missing debug build.                                                                                                                                                                                                                                                  |
| `node dev.ts bootstrap`               | Install locked npm packages if missing, build the frontend and compile the debug executable. Dependency setup may need registry access. Use `--install` to explicitly reinstall locked frontend dependencies.                                                                                                                                                                                                                                    |
| `node dev.ts dev`                     | Run Canopy from this checkout for daily use. A change to the page shows at once and keeps the terminals running. See [Use Canopy while you change it](#use-canopy-while-you-change-it).                                                                                                                                                                                                                                                          |
| `node dev.ts run-isolated`            | Launch the debug build with disposable state and no browser debugging port. On Windows each terminal is a cmd session with a disposable home. On macOS each terminal is your own login shell in your home folder, and only Canopy's own state (tabs, panes, settings, the board) is disposable. Closing detaches the view. Press Enter in the launcher to reopen it. Quit exits the runtime and removes its temporary profile and working files. |
| `node dev.ts scenario concurrent`     | Exercise two independent windows, real keyboard input, close and reopen, fixture output, Quit and cleanup. Other scenario names are `alternate`, `interactions`, `latency`, `missing` and `codex`.                                                                                                                                                                                                                                               |
| `node dev.ts check`                   | Run `node verify.ts` with an isolated evidence directory. This requires bootstrapped dependencies.                                                                                                                                                                                                                                                                                                                                              |
| `node dev.ts benchmark`               | Measure debug shell startup and 40 keydown-to-DOM samples. This measures the DOM echo, which can precede physical display.                                                                                                                                                                                                                                                                                                                       |
| `node dev.ts collect-evidence RUN-ID` | Print SHA-256 hashes for the completed check, benchmark or scenario directory identified by the last component of its printed path. No files are uploaded.                                                                                                                                                                                                                                                                                       |

Use Node 24, npm, stable Rust with rustfmt and Clippy, a matching Windows linker, PowerShell 7 and WebView2. A local toolchain under .tools is selected when available. A linked Git worktree without one uses the toolchain in the main checkout. Its default build location is .tools/verify-target in the current worktree. A system Cargo installation uses its normal target directory. Keep any CARGO_TARGET_DIR override private to this worktree.

Write new Node scripts in TypeScript. Node 24 runs them directly. Use explicit `.ts` extensions for local imports and `import type` for types. Run `npm run typecheck:node` to check the scripts, including the desktop and acceptance tests. The frontend uses its own TypeScript project.

The `dev.mjs` and `verify.mjs` entry points still forward to the TypeScript commands. Keep JavaScript for files that a browser or WebView reads as source, standalone CommonJS fixtures and the CommonJS release updater.

The default checks exercise local fixtures. To include installed Codex checks set `$env:CANOPY_CODEX_EXE = (Get-Command codex.exe -ErrorAction Stop).Source` in the same PowerShell session. Those probes use disposable configuration and local model responses. They never exercise a paid provider. The local model fixture cannot verify authenticated calls.

## Use Canopy while you change it

`node dev.ts dev` runs the app from this checkout. It reads the files on disk, so an edit, a `git pull` and a change of branch all count as changes. It never runs Git itself.

- **A change to the page** (TypeScript or CSS) shows at once. The terminals belong to the Rust process, so Claude Code, Codex and every other program in them keep running. An open dialog closes when the page reloads.
- **A change to Rust, `tauri.conf.json` or an icon** needs a restart. The launcher tells you, and waits. Type `r` and press Enter to rebuild and restart. If the build fails, the running app stays open. The restart ends the running terminals. Their panes come back in the same folders with new shells, where `claude --continue` or `codex resume` continues a conversation.
- **A change to `package-lock.json` or to the launcher** needs a new start. Press Ctrl+C and run the command again. It installs the packages first.

After you pull a commit that changes the page together with Rust or a package, the new page can fail until you restart.

Press Enter to reopen a closed window. Press Ctrl+C, or quit the app, to stop.

The app is named Canopy Dev and keeps its tabs, projects and board in its own `Canopy Dev` folder, beside the `Canopy` folder of the installed app. Both apps can run together. On macOS each terminal is your own login shell in your home folder. Only one checkout can run `dev` at a time, because the page always comes from port 1420.

The page has no content security policy here. Check a change that loads something new with `node dev.ts run-isolated`, which uses the built page.

## Isolation and recovery

Each scenario gets a unique directory under .tools/runs. The concurrent profiles use separate temporary homes, command directories, owner files, reopen signals and WebView2 user-data directories. The browser runtime still needs the real Windows USERPROFILE during launch. The isolated shell receives a disposable home. The default-shell regression deliberately checks the Windows home path. The sandbox is a test fixture convention and does not restrict filesystem access by programs you run.

The root command `node verify.ts` retains the original evidence destination for release runs. It replaces root screenshots. Keep local screenshots and their ledger together. For day-to-day checks use `node dev.ts check` to preserve those artifacts. A failed check has no passing result file. Investigate the failed step and rerun it in a fresh profile. Do not end other development sessions to release a locked build.

## Deterministic browser and release checks

The browser check requires a local Chrome or Edge installation. Run `node dev.ts scenario browser` after bootstrap to build the test entry in a temporary directory and drive the real React and xterm view. Playwright serves the exact build files in memory. The fixture controls synthetic output deadlines and the pump polling clock. Native rendering and clipboard timers still use real time.

Run `node tests/ipc-check.ts` to compare the current API with the frozen V1 types. For intentional changes generate the TypeScript definitions with `UPDATE_BINDINGS=1` set only for `cargo test bindings_match` and review compatibility separately. Use a new protocol version for breaking changes. Never enable regeneration in verification.

The [Windows workflow](.github/workflows/verify.yml) invokes the same contract check and `node dev.ts check`. The full check builds debug and release executables. The release test supplies a disposable LOCALAPPDATA and working directory, checks production profile selection and exercises the IPC boundary. Its shell can access the Windows account home. The debugger is supplied to the disposable WebView by the test process. It is not enabled by Canopy on ordinary launches.

## Native platform checks

Use `node dev.ts check windows` on Windows and `node dev.ts check macos` on macOS. Omitting the platform selects the current host. A mismatched platform fails. Both commands run the shared offline checks in a fresh output directory before the native desktop scenarios.

On a Mac use Node 24, npm, stable Rust with rustfmt and Clippy, Xcode command line tools with xcrun and Swift, Chrome or Edge, and an unlocked, interactive desktop with US input. Use an isolated test account with Accessibility and Screen Recording authorized for the test runner. The harness posts keys to the verified Canopy process and captures only its window. Avoid changing focus during the run. Run `node dev.ts doctor`, `node dev.ts bootstrap`, then `node dev.ts check macos`. For just the native check after building, use `node dev.ts scenario reattach`. The macOS workflow only compiles the driver and checks the build and unit tests.

The Mac test uses a fresh profile, Bash with startup files disabled, a working directory containing a space and a debug-only marker observer. It expects three view destruction and reattachment cycles with the same PID, ordered output, fresh input and explicit Quit. The killed-shell control must reopen ended with no replacement. Windows-only production controls, concurrency, benchmarks and installed Codex probes need separate Mac coverage. The macOS implementation targets the shell group and foreground PTY job on Quit. Separate background process groups can survive. Mac tests remain unverified until run on a native host.

## Multiple terminals on Windows

Use the plus button or Ctrl+Shift+T to open another shell. A new shell or a split starts in the folder of the pane it comes from when Canopy knows that folder: on macOS always, and on Windows when the shell reports it with OSC 7 or OSC 9;9. Otherwise it starts with the original launch settings. A project pane stays inside its project folder. Each shell can change directories independently. Use Ctrl+PageUp and Ctrl+PageDown or the sidebar to switch. The left footer button toggles the sidebar. Closing the native window detaches all shells. Reopening selects the last active one. Quit ends the runtime and its shells. This increment allows 32 entries per runtime, including ended shells. The active terminal reattaches from its grid when selected. View-local scrollback and selection do not survive a switch.

Run `node dev.ts scenario multiplex` after bootstrap to exercise real Windows shells, hidden output, focus, reopening, one shell exiting and Quit with two live shells. `node dev.ts check windows` includes this scenario. The original terminal command keeps addressing the first shell. Session-specific commands use IDs from the generated catalog. Regenerate all contracts with the same bindings_match command described above.

## Nested panes on Windows

Right-click a pane or use the footer menu. Ctrl+Shift+D opens a shell to the right. Ctrl+Shift+E opens one below. Click a pane or use Alt with an arrow to move focus. Drag a divider to resize. A focused divider accepts arrow keys, then Enter or Escape returns focus to the terminal. Ctrl+Shift+Z zooms the current pane or restores the split. The sidebar switches groups and returns to the last focused pane in each. Each pane needs at least 160 × 100 CSS pixels. A smaller viewport scrolls. Split geometry and window membership survive closing the view while the runtime stays alive.

Run `node dev.ts scenario splits` after bootstrap to exercise three real cmd shells, extreme pointer drags and repeated zoom. The full Windows check includes this scenario and a separate browser focus and resizing test.

## Window ownership

Press Ctrl+Shift+P or right-click to move a pane to another group or window. Arrow keys and Enter operate the menu. Retry a busy move after input finishes. Close pane asks for confirmation before ending the session. The native window close button detaches the view. Starting Canopy again reconnects the main window and all other windows that own sessions. Quit is global. Quit ends all processes. The saved layout retains their positions as ended sessions. There are up to 32 sessions and 32 windows at once, including ended sessions and empty open windows. Closing an empty secondary window frees its slot.

Use `node dev.ts scenario moves` after bootstrap on Windows. The full check also exercises ownership in both directions, detached output, layout recovery, closing an active foreground job and quitting from a secondary window.

## Project terminals

Expand the sidebar and choose New project. Supply a name, and add working folders in the system folder picker or as absolute paths. Projects can start empty. Windows folders require drive-letter paths. The project model validates directories without requiring Git. Creating a project never starts a shell. Select a folder to open a shell there. A split inherits the same project and launch directory. So do a new tab and a new window, from the pane that has the keyboard. When the project folder is gone, a new tab opens with no project instead, and a split fails. Move panes to a group with the same project and launch directory or to a separate group or window. The displayed folder identifies the original launch binding. Shell commands can change the current working directory.

The pencil beside a project edits its name and folders, or deletes it. Neither ends a shell or changes a file. A terminal keeps its project while the project lists its folder, also at another place in the list. Otherwise it moves to No project, in every window, and so does the terminal of a closed tab when it is reopened. A folder that is in the project already is not checked again, so a project with a missing folder can be renamed. The project keeps its place in the sidebar.

Drag the row of a tab in the sidebar to a project, to one of its folders or to No project. The `assign_tab` command changes the project of every pane of the tab, because the panes of one tab share a project and a folder. It ends no shell and changes no directory. workspace.json names a folder for each pane in a project, so a project with no folders gets the current folder of the shell. A Windows shell that does not report its folder counts as in the folder that it started in. When that folder is gone, the tab stays where it is and a message asks for a folder.

The runtime never uses a project ID twice in one run. workspace.json numbers projects 1 to n, as earlier versions require.

The folder picker uses `rfd` without its `common-controls-v6` feature. Windows test binaries have no manifest for that feature and would not start.

Use `node dev.ts scenario projects` on a bootstrapped Windows host with Git to exercise the scratch session, three isolated local Git directories, negative choices and reattachment. The full suite includes this scenario.

## Workspace recovery

Ctrl+Shift+PageUp and Ctrl+Shift+PageDown move the active group within its project or scratch list. Canopy periodically writes versioned layout metadata to a synced temporary file and renames it over workspace.json in the same profile. Treat this file and its backups as private. They contain local paths and project names. They exclude terminal output, input, environment variables and shell history.

Quit attempts a final save. If saving fails, fix write access and retry, or explicitly choose Quit without saving to abandon pending changes. A process restart restores nonempty secondary windows, split layouts and focus, and starts a fresh shell in each pane. Earlier output and running commands do not return. A pane in a missing project folder returns ended, and the folder stays listed. Invalid workspace data is retained as a workspace.invalid- backup before a fresh start. Windows outside available work areas move back on screen. A crash can lose changes since the last successful save.

Run `node dev.ts scenario restart` on a bootstrapped Windows desktop to test cold recovery, missing folders, unreachable coordinates, malformed data and a failed final save. The moves scenario also checks a two-window restart.

## Activity and keyboard help

Choose ? or press Ctrl+Shift+/ to open Keyboard shortcuts. Escape returns to the current pane. Done marks a background pane whose work ended since the runtime last served a frame. Output alone marks nothing, because an agent draws all the time while it works. Working comes from OSC 7501, and on macOS also from a command that has run for a second. Claude Code takes its own sign out of its title when a terminal answers the OSC 7501 query, so the tab must draw one. An idle agent is a command that runs too, so `runs_a_command` in `src/session.rs` counts a command only while the terminal is in line mode and shows what is typed. The dot is the same circle with its open half closed, so `TabSign` must keep one element for both. Use the footer count to reveal the first hidden pane that is done, including a sibling hidden by zoom. `src/session/status.rs` keeps what programs report with OSC 7501 and what the shell marks with OSC 133, and `src/program-status.ts` answers a program that asks for OSC 7501. A frame read clears Done even if that renderer subsequently disconnects. It does not clear a program that waits for an answer. A turn that an agent ends with `state=error` needs attention until a person looks at its pane. Claude Code and Codex send that when the server refuses a request.

Run `node dev.ts scenario activity` to test 20 cmd sessions and a waiting offline helper at two WebView2 scales with reduced motion. Run the splits scenario for activity behind zoom.

## Pasted images

`src/claude_images.rs` finds the image of a marker such as `[Image #2]` on macOS. Claude Code writes the marker as plain text, so the terminal finds it by its form (`markerRanges` in `src/file-links.ts`). The process that has the terminal of the pane gives the session, through `~/.claude/sessions/<pid>.json`, and the image is `images/2.png` in the folder of that session in `/tmp/claude-<uid>`. Claude Code does not document these places, so a new version can move them. Canopy then says that it could not find the image.

## Tasks

`src/board.tsx` is the page. `src/flow.ts` turns saved tasks and their last attempts into phases and places on the chart, with no React in it. `src/task-panel.tsx` shows one task and `src/task-editor.tsx` edits one. The page asks for progress every 750 ms while it is open, and the footer every 3 seconds while it is closed.

`src/queue.rs` holds what waits and what runs, in memory. One driver thread starts each task that is ready in a run of its own, pinned to the attempts of the tasks before it, with at most four at the same time. A person can therefore add, stop, retry or accept one task while the others go on. With **One chain at a time**, `line` holds the chains that take turns, each as the tasks that wait for each other. The chains of the project that run or wait already go to its front. The action `turns` changes that order, or takes chains out of the line, while they still wait. It starts nothing, so a page that is behind can do no harm. The function `behind` finds the chain before each task that waits, and both the thread and the words on the card use it. The thread holds the idle sleep request while it works. After a restart nothing runs until a person asks. An attempt that was running gets the status `review`, because the runtime cannot prove how it ended.

`tasks.sqlite` keeps every attempt. An older Canopy refuses to open the file after this version has used it.

`src/suggest.rs` completes the prompt of a task on macOS. It works without a usable folder, and then completes no files of the project. It asks Claude Code (`initialize`, with hooks and MCP servers off) and Codex (`skills/list` of `codex app-server`) for their skills, which starts no model. For a command, it starts the person's zsh with `src/shell/complete`, which puts the text in the line editor, writes the matches to a file and exits before the line can run.

`src/folder-field.tsx` is each field for a folder, on macOS and Windows. It asks `folders_in` in `src/projects.rs` for the folders inside the one that the person types, one time for each parent folder, and matches the names in the page. `folders_in` refuses a network path on Windows, because a look at it signs in to that server.

On macOS an agent task is the installed `claude` or `codex` in a normal session of `src/registry.rs`, so a person can type to it. `src/task_terminal.rs` opens that session, watches it and reads the last reply from the session log of the agent. `src/session/status.rs` decides when work ends: an agent reports it with OSC 7501, and a shell marks its commands with OSC 133 C and D. Claude Code reports only after the terminal answers its question about OSC 7501. A session that no window has shown yet gets that answer from its reader thread. When a session that Canopy opened for a task ends, `src/session/mac.rs` also ends all that its agent started, because Codex runs each command in a session of its own. A newer Codex gives its commands to a service that all its sessions share, where Canopy cannot end them, so `src/agents.rs` starts it with `--no-daemon`.

A command task on macOS works in such a session too. The script in `src/launch.rs` that starts it marks its end with `OSC 133;D;<code>;aid=canopy`, so the marks of a shell inside the command do not count. At that mark, `src/session.rs` keeps the text of the screen and its history as the output of the task. With no free terminal or no open window, and on Windows, `orchestration/src/shell.rs` runs the command in the background.

A task can also follow a session that the person started. The `join` action makes a task of it with `mode: "existing"`, which only this binding in memory can run. On the page, `terminalSteps` in `src/flow.ts` gives each other session a step with an ID below zero. Such an ID never reaches the runtime. After the end, a thread looks for more work in the same session, and starts a new attempt until a later task has used the result.

`src/task_images.rs` keeps the images of tasks as files in `task-images` in the profile, and a task holds their paths and numbers. The marker `[Image #2]` in the instruction is the place of image number 2. The instruction of a command has the path in that place. At the first use after a start, it deletes the images that no task and no unsaved task names. `orchestration/src/prompt.rs` ends the prompt of Claude Code with the path of each image, and gives them to Codex as `--image` arguments. The managed Codex on Windows takes no images.

`node dev.ts scenario browser` drives the page with simulated agents from `tests/browser/overnight.ts`. On Windows, `node dev.ts scenario tasks` drives the real app: a chain, a failure and a retry, a closed window, stop, and a crash. `cargo test --locked --bin canopy installed_agents -- --ignored` runs your own Claude Code and Codex, and uses your account. Set `CANOPY_TRUSTED` to a folder that both tools trust.

## Release checks

Use `node dev.ts benchmark load` on the release build, keeping other desktop workloads stopped. The workload includes 20 shells, four noisy panes and 1,000 cards. Run `cargo test --offline --locked --test virtual_night --test night_cutoff` for a simulated twelve hours and deadline regressions. Run `node node_modules/vitest/vitest.mjs run acceptance/soak-audit.test.ts` for synthetic evidence checks. Both run in the normal gate. Use these tests for development without waiting on elapsed runs. The original engine run remains historical evidence only.

Run `node tools/package.ts` on Windows. Only the release workspace has the private evidence archive used by `tools/ledger.ts` and the original `acceptance/installed.ts` scenario. For current packages use `acceptance/candidate.ts`. Run `node tests/quality.ts` to validate documentation links and source quality.

`icons/icon.icns` is the icon of `Canopy.app`. It is made from `icons/icon.svg`: render the SVG at 1024 px with a transparent background, scale it with `sips` to the sizes of an `.iconset` folder, then run `iconutil -c icns`.

### README

**Who it is for.** Write for one person: a product engineer who ships a web app, an API and docs from separate repos.

- They run two to five Claude Code and Codex sessions at once, next to dev servers and tests.
- They work on a Mac with zsh, or on Windows with PowerShell. Today they use Ghostty, iTerm2 or Windows Terminal, some of them with tmux.
- They lose track of which tab waits for an answer. They want to see that Canopy fixes this before they read about it.

Show a feature with a picture and one or two sentences. Details go in [GUIDE.md](GUIDE.md).

**Pictures.** Run `node tools/readme-images/shoot.ts` on a Mac after a change to the interface that the README shows. It opens the real interface with sample data in Chrome and writes the pictures to `docs/images`. For the animations it needs Python 3 with Pillow (`pip install pillow`), and `ffmpeg` with SVT-AV1 (`brew install ffmpeg`) for the header. To take only some pictures, name them: `hero`, `preview`, `tasks`, `themes` or `agent`. Look at the pictures, and commit only those that changed: two runs can differ in pixels that you cannot see. Each animation has a still picture for people who ask for less motion. The SVG files are drawn by hand.

### Installed Windows search and paste

Run `node acceptance/candidate.ts SETUP NEW_OUTPUT SHA256 input` on an interactive Windows desktop. Replace SETUP with the local setup path, NEW_OUTPUT with an unused directory and SHA256 with the trusted setup digest. Keep the original package.json and source.sha256 beside the setup. The test verifies the package and installed payload, exercises search, cancels pending reads from a synthetic clipboard, checks fresh input, then runs the split, reconnect and killed-shell controls before uninstalling.

For a supplemental input check against an earlier build, run the same command from the exact build source snapshot using an absolute path to the newer candidate.ts. Every original file must match the build manifest byte for byte, including line endings. The installed.json report records the build identity and the actual test files separately. This scenario does not exercise system clipboard permissions.

## Releasing

To skip the GitHub macOS queue, run `npm run release:local` on your Mac. For a fully hosted build, use [GitHub Actions](#release-on-github). Both paths release from `main` and publish automatically.

### Release from your Mac

Install Node 24, npm, stable Rust with rustup, the GitHub CLI and Xcode Command Line Tools. Sign in with `gh auth login` using an account that can run workflows and publish releases. Export the existing `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` from your secure backup. Set the password to an empty string if the key has no password. A new key would prevent installed copies from updating. The Mac build signs the app ad hoc unless you set `APPLE_SIGNING_IDENTITY` and supply your Apple signing credentials locally.

From the repository root, run one of these commands and keep the Mac awake until it prints the published release URL.

```sh
npm run release:local                   # Choose the version from commits
npm run release:local -- 2.2.0-rc.1     # Choose a specific pre-release
```

GitHub creates the tag and draft, then builds Windows. The command fetches the same tagged commit into a temporary directory and builds for Apple silicon. It leaves your checkout alone and caches Rust builds in `.tools/release-target`. Your Mac runs no GitHub Actions runner.

A green workflow means Windows finished. The local command still needs to upload the Mac files, merge both platforms into `latest.json` and publish. Start only one release at a time. If a build fails, retry with the exact version printed by the command, for example `npm run release:local -- 2.2.0`. If an interruption leaves `.tools/release-local.lock`, remove that empty directory after checking the previous process has stopped.

### Release on GitHub

Leave the `local_mac` box unchecked. You start the [release workflow](.github/workflows/release.yml) by hand. The workflow chooses the version, builds a macOS app for Apple silicon and a Windows x64 installer, and publishes them as a GitHub release. Installed copies offer the new version as soon as the workflow finishes.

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

Only builds made with `tauri.release.conf.json` update themselves. Other builds, including those from `node tools/package.ts`, never look for an update.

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
