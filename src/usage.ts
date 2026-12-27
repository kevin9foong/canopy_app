// Generated from src/usage.rs
export type LimitV1 = { 
/**
 * The model that the limit is for, by the name that the agent gives it.
 * A limit without one is for all models.
 */
model?: string, 
/**
 * Length of the window in minutes, when the agent gives one that Canopy
 * knows.
 */
minutes?: number, 
/**
 * Percentage of the window already used, from 0 to 100.
 */
used: number, 
/**
 * Unix seconds when the window starts again.
 */
resetsAt?: number, };
export type AgentUsageV1 = { 
/**
 * "codex" or "claude".
 */
agent: string, 
/**
 * Unix seconds when the agent last reported these limits.
 */
updated: number, limits: Array<LimitV1>, };
export type UsageV1 = { agents: Array<AgentUsageV1>, 
/**
 * Whether Claude Code reports to Canopy: "connected", "available" when
 * it can be connected, "custom" when another status line is set, or
 * "missing" when Claude Code has no settings folder.
 */
claude: string, };
export type AgentReplyV1 = { 
/**
 * "codex" or "claude".
 */
agent: string, 
/**
 * The Markdown of the reply, as the agent wrote it.
 */
text: string, };
