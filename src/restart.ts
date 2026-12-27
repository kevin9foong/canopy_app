import type { SessionManager } from "./client";

/** How long to wait before another look at the run. */
const LOOK = 300;
/** A request to run gets lost while the old run still ends. That is short. */
const REQUESTS = 5;

/** Stops the run of a task, and runs the task again with the change that is
 * already saved. The run can end by itself at any moment, and a person can
 * change the task again. So this looks at the task before each step and asks
 * only for what is still missing. A run that has the change is left alone. */
export async function restart(
  task: { id: number; attempt?: number; revision: number; run: number[] },
  { progress, queue }: Required<Pick<SessionManager, "progress" | "queue">>,
  /** False once the person wants something else for this task. */
  wanted: () => boolean,
  pause = LOOK,
) {
  const { id, attempt, revision, run } = task;
  let stopped: number | undefined;
  let requests = 0;
  async function look() {
    const { history } = await progress({ kind: "details", id });
    const { activity } = await progress({ kind: "list" });
    const status = activity.find((item) => item.id === id)?.status;
    return { last: history.at(0), queued: status === "queued" };
  }
  while (wanted()) {
    // The next look can work when this one did not.
    const now = await look().catch(() => undefined);
    if (!wanted()) return;
    if (now) {
      const { last, queued } = now;
      // Nobody knows how a run under review ended, so the person looks first.
      if (!last || last.status === "review") return;
      if (last.id !== attempt && last.revision >= revision) return;
      if (last.finished) {
        if (queued || requests === REQUESTS) return;
        requests++;
        await queue({ kind: "run", ids: run, at: null });
      } else if (stopped !== last.id) {
        await queue({ kind: "stop", ids: [id] });
        stopped = last.id;
      }
    }
    await new Promise((done) => setTimeout(done, pause));
  }
}
