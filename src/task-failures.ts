// The runtime starts a reason that it wrote for a person with a capital
// letter. One that names a task starts with a quotation mark, and says by
// itself what failed. The others are for a developer.
const read = (reason: unknown) => {
  const text = (reason instanceof Error ? reason.message : String(reason))
    .replace(/ \(os error \d+\)$/, "")
    .trim();
  if (text.includes("database is locked"))
    return "Another program uses the task data. Try again in a moment.";
  return /[.!?]$/.test(text) ? text : text + ".";
};

/** Why it failed, when the reason says something to a person. */
export function whyTask(reason: unknown): string {
  const text = read(reason);
  return /^[“\p{Lu}]/u.test(text) ? text : "";
}

/** What failed, why, and what a person can do next. */
export function taskFailed(what: string, reason: unknown): string {
  const why = whyTask(reason);
  return why.startsWith("“") ? why : `${what}. ${why || "Try again."}`;
}
