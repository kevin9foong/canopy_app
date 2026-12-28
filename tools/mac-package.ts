import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import {
  readFile,
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export async function macPackage({
  exe,
  out,
  version,
}: {
  exe: string;
  out: string;
  version: string;
}) {
  if (process.platform !== "darwin")
    throw Error("Packaging Canopy.app requires macOS");
  const match =
    /^(0|[1-9]\d{0,3})\.(0|[1-9]\d?)\.(0|[1-9]\d?)(?:-[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?(?:\+[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/.exec(
      version,
    );
  if (!match || Number(match[1]) >= 9999)
    throw Error("Unsupported macOS candidate version");
  const [, major, minor, patch] = match;
  // CFBundleVersion starts with a positive integer, including for 0.x releases.
  const build = `${Number(major) + 1}.${minor}.${patch}`;
  const output = resolve(out);
  const archive = join(output, `Canopy-${version}-macos-${process.arch}.zip`);
  await mkdir(output, { recursive: true });
  const stage = await mkdtemp(join(output, ".mac-package-"));
  try {
    const app = join(stage, "Canopy.app");
    const contents = join(app, "Contents");
    const bin = join(contents, "MacOS");
    await mkdir(bin, { recursive: true });
    await mkdir(join(contents, "Resources"));
    await copyFile(exe, join(bin, "canopy"));
    await chmod(join(bin, "canopy"), 0o755);
    await copyFile(
      "icons/icon.icns",
      join(contents, "Resources", "Canopy.icns"),
    );
    const plist = join(contents, "Info.plist");
    await writeFile(
      plist,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>local.canopy.terminal</string>
  <key>CFBundleName</key><string>Canopy</string>
  <key>CFBundleExecutable</key><string>canopy</string>
  <key>CFBundleIconFile</key><string>Canopy</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${major}.${minor}.${patch}</string>
  <key>CFBundleVersion</key><string>${build}</string>
  <key>CanopyCandidateVersion</key><string>${version}</string>
  <key>NSHighResolutionCapable</key><true/>
</dict></plist>
`,
    );
    await run("/usr/bin/plutil", ["-lint", plist]);
    await run("/usr/bin/codesign", ["--force", "--sign", "-", app]);
    const zip = join(stage, "candidate.zip");
    await run("/usr/bin/ditto", ["-c", "-k", "--keepParent", app, zip]);
    const check = join(stage, "extracted");
    await run("/usr/bin/ditto", ["-x", "-k", zip, check]);
    await run("/usr/bin/codesign", [
      "--verify",
      "--strict",
      join(check, "Canopy.app"),
    ]);
    await rename(zip, archive);
    const signedExecutable = createHash("sha256")
      .update(
        await readFile(
          join(check, "Canopy.app", "Contents", "MacOS", "canopy"),
        ),
      )
      .digest("hex");
    return { archive, signedExecutable };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
