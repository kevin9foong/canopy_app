import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProfile } from "../tools/profile.mjs";

const root = await mkdtemp(join(tmpdir(), "canopy-profile-check-"));
process.env.CANOPY_PARENT_SECRET = "must-not-inherit";
process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--unexpected";
try {
  for (const label of ["../outside", ".", "test\\other", ""]) {
    await assert.rejects(createProfile(root, label), /Invalid profile label/);
  }
  const profile = await createProfile(root, "manual", { debug: false });
  try {
    assert.equal(profile.env.CANOPY_PARENT_SECRET, undefined);
    assert.equal(profile.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS, undefined);
    assert.equal(profile.env.CANOPY_TEST, profile.dir);
    assert.equal(profile.env.USERPROFILE, process.env.USERPROFILE);
    assert.equal(profile.env.HOME, profile.dir);
    await assert.rejects(createProfile(root, "manual"), { code: "EEXIST" });
  } finally {
    await profile.dispose();
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
