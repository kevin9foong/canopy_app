# Canopy terminal compatibility · matrix 3

The comparison target is [Ghostty 1.3.0](https://ghostty.org/docs/install/release-notes/1-3-0), including scrollback search. The [feature guide](https://ghostty.org/docs/features) and [VT interface](https://ghostty.org/docs/vt) supply categories. The documentation is rolling. This is a behavioral comparison with Canopy, without a side-by-side Ghostty run. Recheck on each native OS before promoting a row. No Windows result transfers to macOS.

| Area | Windows ConPTY and WebView2 | macOS PTY and WebKit | Probe and limits |
| --- | --- | --- | --- |
| Windows, tabs and nested splits | Exercised | Unrun | Moves and splits cover process identity, zoom and resize |
| Scrollback and wheel | Partial | Unrun | 300 lines, up to 1,000 physical history rows within 256 KiB on remount. [Soft wraps](src/session/wrap_tests.rs) survive on full history rows at matching widths, including the first visible continuation. Resized history may use hard breaks or clip old contents and a repeated sequence at a full history boundary or a matching prefix after reset can hide newer history |
| Search | Partial | Unrun | Ctrl+Shift+F, Enter, Shift+Enter and Escape. Case-sensitive literal matches, visible matches highlighted while Find has focus. Current selection and count update on input or navigation. [Reopened history](tests/desktop.mjs) supports searching and copying across soft wraps. No native Find menu |
| Selection, copy and paste | Partial | Unrun | Mouse and delayed multiline in-memory clipboard in [interactions](tests/interactions.mjs). [Focus loss](tests/parity.mjs) cancels unresolved reads and allows fresh typing. System clipboard permissions untested |
| Bracketed paste | Partial | Unrun | [VT replay](tests/fixtures/) and [raw bytes](tests/parity.mjs) distinguish mode and transport |
| Resizing and keyboard | Partial | Unrun | Native resize, zoom, cursor and focus in 1B.3. [Repaints during resize](src/session/resize_tests.rs) use the confirmed geometry after the call. The newest 64 KiB can wait for the result. Earlier overflow uses the previous dimensions. In-flight bytes carry no size information. Five [workspace shortcuts](src/shortcuts.tsx) accept distinct Ctrl+Shift letters and reset across Windows views. Other modifiers and terminal bindings remain fixed |
| Quick terminal and shell integration | Partial | Unrun | Ctrl+Shift+Up or Down jumps between OSC 133 A prompt marks in the mounted normal buffer. No global dropdown, shell injection or command history. Cwd supplied at launch |
| Shells and native agent TUIs | Partial | Unrun | PowerShell 7 and cmd. Codex composer exercised offline. Claude absent. WSL unrun |
| Alternate screen, editors and pagers | Partial | Unrun | Synthetic editor reattached, [Vim and less probes](tests/parity.mjs) separate. Other DEC modes unverified |
| Mouse reporting | Partial | Unrun | SGR click and Ctrl-drag verified in WebView2, including exact motion coordinates. Physical pointer and other modifiers unrun |
| IME | Partial | Unrun | [WebView composition](https://chromedevtools.github.io/devtools-protocol/tot/Input/) cancellation and commit probe. No physical IME or candidate-window verification |
| Control strings and reattachment | Partial | Unrun | [Grid replay](src/session/control_tests.rs) and [xterm reset](src/terminal-reset.test.ts) cover interrupted 7-bit OSC and DCS strings. Reattached views discard the unfinished payload. Complete title and clipboard operations are never replayed from history. C1 forms and malformed strings can diverge between parsers. |
| Text and fonts | Partial | Unrun | CJK, box drawing, combining marks, emoji clusters and ligature samples. Cascadia Mono, Consolas, Menlo then monospace fallback. Combined accents visible. The joined technologist emoji split into two glyphs. Operators stayed separate |
| Color and graphics | Partial | Unrun | RGB foreground verified. Kitty probe displayed no image. No image renderer installed. Sixel and iTerm images unrun |
| Renderer and accessibility | Partial | Unrun | DOM renderer, keyboard focus and status labels. WebGL and native screen reader trials unrun |
