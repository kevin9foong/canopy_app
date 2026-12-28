import type { AgentUsageV1, LimitV1 } from "./usage";

export const agentNames: Record<string, string> = {
  codex: "Codex",
  claude: "Claude",
};

/** Percentage of a limit window that is still free. A window whose reset
 * time has passed is whole again. */
export function left(limit: LimitV1, now: number): number {
  if (limit.resetsAt !== undefined && limit.resetsAt <= now) return 100;
  return Math.max(0, Math.min(100, Math.round(100 - limit.used)));
}

/** The window of an agent that will run out first. The limit of one model
 * does not count: the agent still works with another model. */
export function tightest(agent: AgentUsageV1, now: number): LimitV1 {
  return agent.limits
    .filter((limit) => !limit.model)
    .reduce((a, b) => (left(b, now) < left(a, now) ? b : a));
}

export type Level = "ok" | "warn" | "low";
export const level = (percent: number): Level =>
  percent <= 10 ? "low" : percent <= 25 ? "warn" : "ok";

export function windowName(minutes?: number): string {
  if (!minutes) return "Limit";
  if (minutes === 10080) return "Weekly";
  if (minutes === 1440) return "Daily";
  if (minutes % 1440 === 0) return `${minutes / 1440}-day`;
  if (minutes % 60 === 0) return `${minutes / 60}-hour`;
  return `${minutes}-minute`;
}

function span(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24)
    return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days}d ${hours % 24}h` : `${days}d`;
}

/** When a window starts again, for a reader: "resets in 2h 14m". */
export function resets(limit: LimitV1, now: number): string {
  if (limit.resetsAt === undefined) return "";
  return limit.resetsAt <= now
    ? "has reset"
    : `resets in ${span(limit.resetsAt - now)}`;
}

/** How old a report is: "now", "12m ago". */
export function age(updated: number, now: number): string {
  return now - updated < 90 ? "now" : `${span(now - updated)} ago`;
}

/** One line for a tooltip and for assistive technology. */
export function summary(agents: AgentUsageV1[], now: number): string {
  if (!agents.length) return "Agent usage";
  return agents
    .flatMap((agent) =>
      [
        tightest(agent, now),
        ...agent.limits.filter((limit) => limit.model),
      ].map(
        (limit) =>
          `${limit.model ?? agentNames[agent.agent] ?? agent.agent} ${left(limit, now)}% left` +
          (limit.minutes
            ? ` (${windowName(limit.minutes).toLowerCase()})`
            : ""),
      ),
    )
    .join(", ");
}
