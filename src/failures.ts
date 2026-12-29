import { currentPlatform, type Platform } from "./commands";
import { fileName } from "./file-links";

// The usual reasons of the runtime in plain words, with what a person can do.
// Each one follows a sentence that names the tab, the pane or the project.
const reasons: Record<string, string> = {
  "window limit reached":
    "Canopy cannot open more windows. Close one, then try again.",
  "project limit reached":
    "Canopy cannot keep more projects. Delete one, then try again.",
  "unknown pane": "It is closed.",
  "unknown window": "That window is closed.",
  "session ended": "Its terminal ended.",
  "different repository assignments":
    "That tab is in another project or folder now.",
  "pane is not in this window": "It is in another window now.",
  "unknown project": "That project was deleted.",
  "Unknown project folder": "The project no longer has that folder.",
  "session launch busy":
    "Another terminal is still starting. Try again in a moment.",
};
const full = /^session limit reached \((\d+)\)$/;
const elsewhere = /^unknown session \d+ in this window$/;

// The runtime starts a reason that it wrote for a person with a capital
// letter. The others are for a developer.
function why(reason: unknown): string | undefined {
  const text = (reason instanceof Error ? reason.message : String(reason))
    .replace(/ \(os error \d+\)$/, "")
    .trim();
  if (reasons[text]) return reasons[text];
  if (elsewhere.test(text)) return "It is closed or in another window now.";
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
        : "Ask the agent for its full path.")
    );
  if (text.endsWith(" is not a file")) return `${what}. It is not a file.`;
  const [, size] = / is larger than (\d+ MB)$/.exec(text) ?? [];
  if (size) return `${what}. It is larger than ${size}.`;
  if (text === "the folder of this pane is not known")
    return `${what}. Canopy does not know the folder of this pane. Ask the agent for the full path.`;
  return failed(what, reason);
}

/** Why Canopy did not find the image behind a marker such as `[Image #2]`. */
export function imageFailed(number: number, reason: unknown): string {
  // After a pull, the page of `dev.ts dev` can be newer than the app that it
  // runs in.
  if (reason === "Command pasted_image not found")
    return "Restart Canopy to open pasted images.";
  if (reason === "ambiguous Codex image")
    return `More than one image could match image ${number}. Paste it again in Codex.`;
  if (reason === "Codex image not found")
    return `Could not find image ${number} in this Codex prompt. Paste it again.`;
  return `Could not find image ${number} in this pane. Paste it again in the original session.`;
}
