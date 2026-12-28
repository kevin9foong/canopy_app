// The tasks in the sidebar. A task that has a terminal is the row of that
// terminal, so these are the ones without.
import { useLayoutEffect, useState } from "react";
import type { CardV1 } from "./board-api";
import type { SessionManager } from "./client";
import { loadSeen } from "./board";
import type { BellV1 } from "./catalog";
import { phaseOf, steps, type Step } from "./flow";
import type { ActivityV1 } from "./progress-api";
import { TabSign } from "./tabs";

/** Why a task needs a person, in the signs of the tabs. */
export const taskBell = (item?: ActivityV1): BellV1 | false =>
  phaseOf(item) === "needs" &&
  (({ waiting: "asks", failed: "failed" } as const)[item!.status as "failed"] ??
    "rang");

export const same = <T,>(old: T, next: T) =>
  JSON.stringify(old) === JSON.stringify(next) ? old : next;

/** What the tasks do, asked every few seconds while the page is closed. The
 * cards are asked for only while a task runs or needs a person. */
export function useTasks(
  { progress, board }: Pick<SessionManager, "progress" | "board">,
  watching: boolean,
) {
  const [activity, setActivity] = useState<ActivityV1[]>([]);
  const [cards, setCards] = useState<CardV1[]>([]);
  const [seen, setSeen] = useState<ReadonlySet<number>>();
  const [lost, setLost] = useState(false);
  useLayoutEffect(() => {
    if (!progress || !board || !watching) return;
    let stop = false;
    let timer: number;
    async function look() {
      const next = await progress!({ kind: "list" }).catch(() => undefined);
      const list = next?.activity.some((item) =>
        ["needs", "running"].includes(phaseOf(item)),
      )
        ? await board!({ kind: "list" }).catch(() => undefined)
        : undefined;
      if (stop) return;
      // Together, so a row never shows a new state with an old name.
      if (list) setCards((old) => same(old, list));
      setLost(!next);
      if (next) {
        setActivity((old) => same(old, next.activity));
        const saved = loadSeen(next.activity);
        setSeen((old) => (old?.size === saved.size ? old : saved));
      }
      timer = window.setTimeout(look, 3000);
    }
    void look();
    return () => {
      stop = true;
      window.clearTimeout(timer);
    };
  }, [progress, board, watching]);
  return { activity, cards, seen, lost };
}

/** The tasks that the sidebar lists: what needs a person first, then what
 * runs. */
export function busyTasks(cards: CardV1[], activity: ActivityV1[]): Step[] {
  const all = [...steps(cards, activity, new Set(), 0).values()];
  return ["needs", "running"].flatMap((phase) =>
    all.filter((step) => step.phase === phase),
  );
}

export function TaskRow({
  step: { card, phase, activity },
  open,
}: {
  step: Step;
  open: () => void;
}) {
  const { title } = card.draft;
  return (
    <button
      className="task-row"
      data-task-row={card.id}
      title={title}
      aria-label={`${title}, ${phase === "needs" ? "needs you" : "running"}`}
      aria-haspopup="dialog"
      onClick={open}
    >
      <span className="tab-sign">
        <TabSign
          bell={taskBell(activity)}
          working={phase === "running"}
          done={false}
        />
      </span>
      <span className="tab-label" dir="auto">
        {title}
      </span>
    </button>
  );
}
