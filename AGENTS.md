# Canopy

A Tauri desktop app for terminals and task queues. Supported platforms are Windows and macOS.

## Layers

Each layer uses only the ones below it.

1. `src/*.tsx`, `src/*.ts`: React and xterm views.
2. [src/client.ts](src/client.ts): the only file that imports `@tauri-apps`.
3. [src/main.rs](src/main.rs) and `src/*.rs`: Tauri commands, sessions, windows and the task runner.
4. [orchestration/](orchestration/src/lib.rs): starts task processes and validates their results.
5. [scheduler/](scheduler/src/lib.rs): task, run and lease state in SQLite. It has no runtime, provider or UI dependencies.

## Loop

1. In a new clone or worktree, run `node dev.mjs bootstrap`.
2. While editing, run one test: `node node_modules/vitest/vitest.mjs run src/keys.test.ts` or `node dev.mjs cargo test --locked -p canopy-scheduler --test limits`. Use `node dev.mjs cargo` because Cargo can be missing from PATH.
3. Before each commit, run `node dev.mjs check fast` until it passes.
4. After a view change, also run `node dev.mjs scenario browser`. It drives the real views in headless Chrome or Edge.
5. Prefer conventional commits for commit subjects and PR titles, such as `fix(terminal): keep scrollback after a reset`. Older history does not follow this style.
6. Prefer the `make-pr` skill, if it is installed, to open or update a PR.

The full `node dev.mjs check` opens windows and sends keys to the desktop. Run it only when the user agrees. For every push and pull request, CI runs it on Windows. On macOS, CI runs only `check fast` and a release build, so a passing macOS job does not cover the desktop scenarios. Tell the user when a change still needs `node dev.mjs check macos` on a Mac.

## Constraints that the code does not show

- `src/api.ts`, `src/catalog.ts`, `src/layout.ts`, `src/projects.ts` and `src/*-api.ts` are generated. Change the Rust type, then set `UPDATE_BINDINGS=1` for `node dev.mjs cargo test --locked bindings_match`. Unset it for all other commands. Regeneration also succeeds for a change that the wire contract forbids, so run `node tests/ipc-check.mjs` next.
- [tests/contracts/v1.ts](tests/contracts/v1.ts) is the frozen wire contract. A breaking change needs a new protocol version.
- A local check compiles code for the current OS only. After you edit `#[cfg(windows)]` code on a Mac, or macOS code on Windows, wait for that platform's CI job.
- In new tests, use offline fixtures and simulated time. Never call a paid provider.
- A cancelled `macos-build` job with no steps never got a runner. Run `gh run rerun RUN-ID --failed`.

## Read when needed

- [DEVELOPMENT.md](DEVELOPMENT.md): before you change a feature, find its section for the behavior to keep and the desktop scenario that covers it.
- [PARITY.md](PARITY.md): before you change terminal input, output or rendering.
- [GUIDE.md](GUIDE.md): user-facing behavior. Update it when that behavior changes.
