import { useEffect } from "react";
import type { SessionManager } from "./client";
import { phases } from "./flow";

/** How long to wait between two looks at the tasks. */
const LOOK = 3000;

/** While Canopy is behind another app, this asks for attention when a task
 * starts to need a person: one time for each task, until they come back. The
 * page of tasks and the footer show the rest, so this looks only then. */
export function useTaskAttention({
  progress,
  attention,
}: Pick<SessionManager, "progress" | "attention">) {
  useEffect(() => {
    if (!progress || !attention) return;
    let away = 0;
    let timer: number;
    async function look(since: number, known?: Set<number>) {
      const next = await progress!({ kind: "list" }).catch(() => undefined);
      if (since !== away) return;
      const needs = (next?.activity ?? [])
        .filter((item) => phases[item.status] === "needs")
        .map((item) => item.id);
      // The first look has the tasks that the person left as they were.
      if (known && needs.some((id) => !known.has(id)))
        void attention!().catch(() => undefined);
      const all = next ? new Set([...(known ?? []), ...needs]) : known;
      timer = window.setTimeout(() => void look(since, all), LOOK);
    }
    const back = () => {
      away++;
      window.clearTimeout(timer);
    };
    const leave = () => {
      back();
      void look(away);
    };
    if (!document.hasFocus()) leave();
    window.addEventListener("blur", leave);
    window.addEventListener("focus", back);
    return () => {
      back();
      window.removeEventListener("blur", leave);
      window.removeEventListener("focus", back);
    };
  }, [progress, attention]);
}
