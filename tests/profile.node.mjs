import assert from "node:assert/strict";
import test from "node:test";
import { ownShellEnvironment } from "../tools/profile.mjs";

// `node dev.mjs run-isolated` on macOS starts the person's own login shell.
// The app gets what Finder gives an app, and nothing of the terminal that
// started the launcher.
test("the own-shell environment is the home, the shell and the system path", () => {
  const own = ownShellEnvironment({
    HOME: "/Users/test",
    USER: "test",
    SHELL: "/bin/zsh",
    PATH: "/Users/test/.nvm/bin:/usr/bin",
    TERM_PROGRAM: "ghostty",
    NODE_OPTIONS: "--inspect",
    API_TOKEN: "secret",
    CANOPY_ISOLATED: "1",
    LC_ALL: "",
  });
  assert.deepEqual(own, {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: "/Users/test",
    USER: "test",
    SHELL: "/bin/zsh",
  });
});
