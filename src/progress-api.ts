// Generated from src/progress.rs
export type ProgressActionV1 = { "kind": "list" } | { "kind": "details", id: number, };
export type UsedV1 = { task: number, title: string, 
/**
 * "output" is the reply of an agent, "stdout" what a command printed.
 */
output: string, finished: string, 
/**
 * When that task gave other words since, or nothing.
 */
newer: string | null, 
/**
 * The words that the agent got.
 */
text: string, newerOutput?: string, };
export type OutputV1 = { name: string, text: string, };
export type AttemptV1 = { id: number, run: number, revision: number, 
/**
 * The tool and the folder of this session. The task can have changed.
 */
provider: string, cwd: string, session: string, turn: string, status: string, started: string, finished: string, evidence: Array<string>, checks: Array<string>, outputs: Array<OutputV1>, artifacts: Array<string>, inputs: Array<string>, 
/**
 * What it got from the tasks before it.
 */
used: Array<UsedV1>, };
export type ActivityV1 = { id: number, status: string, 
/**
 * One line: what the agent does now, its answer, or what went wrong.
 */
summary: string, attempt: number | null, 
/**
 * It waits for the turn of its chain. This task is in the chain before it.
 */
behind?: number, 
/**
 * It runs or waits, and its chain takes turns. The chain with the lowest number
 * goes first.
 */
turn?: number, 
/**
 * When it started, or when it may start. Milliseconds since 1970.
 */
started: string, finished: string, 
/**
 * The open terminal that it runs in.
 */
terminal?: number, };
export type ProgressV1 = { activity: Array<ActivityV1>, history: Array<AttemptV1>, };
