# Canopy RC20 macOS handoff

Use [the reviewed revision](https://github.com/kevin9foong/canopy_app/commit/f8afd8a23ec81dc8754f7fdc50b7957bef08b2f0) on the receiving machine. This is an offline candidate. Keep the Windows installer, profiles, evidence and credentials on Windows. No paid calls or elapsed soak during this loop.

Keep this guide open on GitHub while testing. The pinned RC20 revision predates this guide, so switching to it removes the guide from your working tree. Clone and dependency setup may need registry access. The verification loop uses offline fixtures.

## Start from a clean checkout

Use Node 24, npm, stable Rust with rustfmt and Clippy, Xcode command line tools including xcrun and Swift, and Chrome or Edge. Use an unlocked interactive test desktop with US input. Follow [DEVELOPMENT.md](DEVELOPMENT.md) for test runner Accessibility and Screen Recording permissions.

~~~sh
git clone https://github.com/kevin9foong/canopy_app.git
cd canopy_app
git switch --detach f8afd8a23ec81dc8754f7fdc50b7957bef08b2f0
git rev-parse HEAD
unset UPDATE_BINDINGS CANOPY_CODEX_EXE
node dev.mjs doctor
node dev.mjs bootstrap
cargo fetch --locked
export CARGO_NET_OFFLINE=true
node dev.mjs check macos
~~~

Stop at the first failing command and record its output. Keep the console output and partial directory even if the check fails. With a completed result.json, run node dev.mjs collect-evidence RUN-ID to hash selected evidence. Use the outer check-… directory name, even if a nested smoke test also prints a soak-… identifier. For a focused native rerun after building use node dev.mjs scenario reattach. Preserve the negative control. Keep packaging separate from the source check. The local Mac packaging script uses an ad hoc signature. Leave packaging pending unless that step is authorized. Verify launch, upgrade, data retention, Quit and cleanup separately. Do not publish.

Windows local goal checks used Codex 0.179.0 and a loopback fixture. They establish no Mac or authenticated support. Keep providers disabled on this pass. Run node node_modules/vitest/vitest.mjs run src/queue-goal.test.ts for the shared preview rules.

## Terminal input regression

Run node node_modules/vitest/vitest.mjs run src/inflight.test.ts src/wake.test.ts src/client.test.ts src/pump.test.ts. These 28 tests use fake time for scheduling. On the native desktop, keep input and output flowing across a detach and reattach, confirm exact ordered output and verify fresh keyboard input. Record any stalled output, duplicates or lost input. Keep performance and physical display measurements separate.

## Terminal recovery regression

If the shared check fails around control strings, run the following focused tests from the checkout. Keep the exact failing split and test name for the next iteration. Windows previously lost cursor position on reattachment inside title and device control strings.

~~~sh
cargo test --locked -p canopy --bin canopy session::control_tests
cargo test --locked -p canopy --bin canopy session::wrap_tests
cargo test --locked -p canopy --bin canopy session::resize_tests
node node_modules/vitest/vitest.mjs run src/terminal-reset.test.ts
~~~

## Unicode boundaries

Run node node_modules/vitest/vitest.mjs run src/terminal-utf8.test.ts. In a disposable terminal print joined and unjoined emoji, a combining accent and Japanese text with a punctuation mark after each example. Reopen and verify the same text, wraps and cursor. Report glyph appearance separately from changes to the characters or positions. Windows still displays the joined technologist as two glyphs.

## Erase and reset

Run the control tests above on the pinned revision. In a disposable terminal use synthetic numbered rows. Clear scrollback, reset the terminal and print the same rows again. Close and reopen the view. Check that new scrollback remains searchable and that an erased, distinct marker never returns. Record any discrepancies and the terminal dimensions.

## Resize and reattachment

Use a disposable terminal and enlarge it beyond 120 columns. Print a known marker past the original margin with `printf '\033[1;110Hright'`. Close and reopen the view at the same width. Check that the marker still starts at column 110 and accepts new input. Repeat while an editor redraws on resize. Record missing characters, unwanted line breaks, a lost cursor or a blank prompt separately. The Windows manifest correction is Windows-only. The shared resize ordering change needs native Mac verification.

## Screen reader mode

Start VoiceOver on a disposable desktop if available. Open Keyboard shortcuts with Ctrl+Shift+/ and Tab to Screen reader mode. Use Space to enable it and Escape to return. Print a unique line. Check readable terminal rows, fresh spoken output and typing without duplicate characters. Split the terminal and switch focus. Only the focused pane should announce output. Check that Find reads the result count and that closing the board restores the same pane. Disable the option and confirm announcements stop. Reopening a destroyed window should start with the option off. Keep VoiceOver, keyboard-only and accessibility-tree observations separate. Report any unsupported shortcuts, duplicate speech, stale text or missing input.

## Checks to repeat

1. Close and reopen the view three times while keeping the shell alive. Require the same PID, ordered output and new input. Killing the shell must leave an empty ended view. Confirm process cleanup on Quit. Check the process group limitation in DEVELOPMENT.md.
2. Search two literal matches, move both ways and copy a wrapped selection after reopening at the same width. Require exact text without inserted newlines. Verify a search spanning an explicit newline returns zero matches. Use synthetic data. Check keyboard input after cancelling a pending paste.
3. Open Dependency graph with a filtered board and a nonempty queue. Follow an excluded task, use Back and Escape. Confirm the queue, selection and keyboard focus remain unchanged.
4. In a disposable folder create two harmless shell tasks A and B with B depending on A. Each should append its own letter to a temporary file. Run both, then queue B alone. Reuse A’s successful attempt, undo and close the preview. Reopen and require fresh consent. Choose reuse again and start B. Expect A, B, B in the file and B’s last evidence to identify A’s original attempt. Confirm no stale attempt is available after editing A.
5. Keep any Mac-specific feature gaps visible. Report host version, architecture, revision, first failing command, test counts, skips, evidence paths and actual shell behavior. A hosted build does not establish interactive compatibility.

## Release limits

Windows RC20 has offline evidence only. Interactive Mac, native authenticated trials, physical sleep, sustained resource measurements, release performance and remaining terminal parity gaps are separate checks. See [PARITY.md](PARITY.md). Retain the release hold.
