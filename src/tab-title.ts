import type { TitleV1 } from "./titles";

export type TabLabel = {
  // Short text for a tab or sidebar row.
  label: string;
  // The longer form, for a tooltip.
  detail?: string;
};

const pathLike = /^(~|\/|[A-Za-z]:[\\/])/;

function lastSegment(path: string) {
  const trimmed = path.replace(/[\\/]+$/, "");
  return trimmed.split(/[\\/]/).pop() || path;
}

/** The title without the spinner that some agents, such as Codex, draw at its
 * start. The sign of the tab turns already. */
export const withoutSpinner = (title: string) =>
  title.replace(/^[\u2801-\u28ff]\s+/, "");

// Shells report a title such as "me@host:~/code/app" when idle and the
// command line while a program runs. A tab has room for a few words, so show
// the folder name for the first form and the command for the second.
export function tabLabel(
  report: Pick<TitleV1, "title" | "cwd"> | undefined,
  fallback: string,
  // The name that a person gave to the tab. It comes before every report.
  name?: string,
): TabLabel {
  if (name) return { label: name, detail: tabLabel(report, fallback).label };
  const title = report?.title
    ?.replace(/^(Administrator: |[^\s@:]+@[^\s:]+:\s*)/, "")
    .trim();
  if (title)
    return pathLike.test(title)
      ? { label: lastSegment(title), detail: title }
      : { label: title, detail: report?.cwd };
  const cwd = report?.cwd;
  if (cwd) return { label: lastSegment(cwd), detail: cwd };
  return { label: fallback };
}

/** What tells tabs of one name apart: for each tab, the part of its folder
 * that the other tabs of its name do not have. A tab whose name says enough,
 * or whose folder is the same as theirs, gets nothing. */
export function tellApart(tabs: { label: string; folder?: string }[]) {
  const parts = (path = "") =>
    path
      .split(/[\\/]+/)
      .filter(Boolean)
      .reverse();
  return tabs.map(({ label, folder }) => {
    if (!folder) return;
    const own = parts(folder);
    let rivals = tabs
      .filter((tab) => tab.label === label && tab.folder)
      .map((tab) => parts(tab.folder))
      .filter((other) => other.join("/") !== own.join("/"));
    // From the folder up, until no other tab has the same parts.
    for (let depth = 0; rivals.length; depth++) {
      if (depth === own.length) return folder;
      rivals = rivals.filter((other) => other[depth] === own[depth]);
      if (!rivals.length) return own[depth];
    }
  });
}
