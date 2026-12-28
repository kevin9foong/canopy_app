import { currentPlatform, type Platform } from "./commands";
import { fileName } from "./file-links";

// The limits of the runtime, and what a person does about each.
const limits: Record<string, string> = {
  "window limit reached":
    "Canopy cannot open more windows. Close one, then try again.",
  "project limit reached":
    "Canopy cannot keep more projects. Delete one, then try again.",
};
const full = /^session limit reached \((\d+)\)$/;

// The runtime starts a reason that it wrote for a person with a capital
// letter. The others are for a developer.
function why(reason: unknown): string | undefined {
  const text = (reason instanceof Error ? reason.message : String(reason))
    .replace(/ \(os error \d+\)$/, "")
    .trim();
  if (limits[text]) return limits[text];
  if (/^\p{Lu}/u.test(text)) return /[.!?]$/.test(text) ? text : text + ".";
}

/** A terminal moved to a window that did not open. The shell runs on, but Quit
 * would end it, so this says how to get the window. */
export const windowLost = (platform: Platform) =>
  "The window did not open. Its terminal still runs: " +
  (platform === "mac" ? "click Canopy in the Dock" : "start Canopy again") +
  " to open the window.";

/** What failed, why, and what a person can do next. */
export function failed(what: string, reason?: unknown): string {
  if (String(reason).includes("window unavailable"))
    return windowLost(currentPlatform());
  const [, most] = full.exec(String(reason)) ?? [];
  return most
    ? `${most} terminals are open, which is the most Canopy can run. Close one, then try again.`
    : `${what}. ${why(reason) ?? "Try again."}`;
}

/** Why the runtime did not save a project, for the dialog that asked. */
export const projectFailed = (reason: unknown, name: string) =>
  String(reason) === "project name already exists"
    ? `A project named “${name}” already exists. Choose another name.`
    : (why(reason) ?? failed("Could not save the project"));

/** Why Preview did not open a file that the terminal or a document names. */
export function fileFailed(path: string, reason: unknown): string {
  const text = String(reason).replace(/^Error: /, "");
  const what = "Could not open " + fileName(path);
  const [, folder] = /^(.*)[\\/][^\\/]+ not found$/.exec(text) ?? [];
  if (folder !== undefined)
    return (
      `${what}. It is not in ${folder || "/"}. ` +
      (/^([\\/~]|[A-Za-z]:)/.test(path)
        ? "Check that it was not moved or deleted."
        : "If it is in another folder, use its full path.")
    );
  if (text.endsWith(" is not a file")) return `${what}. It is not a file.`;
  const [, size] = / is larger than (\d+ MB)$/.exec(text) ?? [];
  if (size) return `${what}. It is larger than ${size}.`;
  if (text === "the folder of this pane is not known")
    return `${what}. Canopy does not know the folder of this pane, so use the full path.`;
  return failed(what, reason);
}

/** Why Canopy did not find the image behind a marker such as `[Image #2]`. */
export function imageFailed(number: number, reason: unknown): string {
  // After a pull, the page of `dev.mjs dev` can be newer than the app that it
  // runs in.
  if (reason === "Command pasted_image not found")
    return "Restart Canopy to open pasted images.";
  return (
    `Could not find image ${number}. ` +
    (/ runs? in this pane$/.test(String(reason))
      ? "Claude Code does not run in this pane. Resume its session here, then try again."
      : "This Claude Code session has no such image. Paste it again to open it.")
  );
}
