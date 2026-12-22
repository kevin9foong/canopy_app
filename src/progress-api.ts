// Generated from src/progress.rs
export type ProgressActionV1 = { "kind": "list" } | { "kind": "details", id: number, } | { "kind": "approve", attempt: number, };
export type OutputV1 = { name: string, text: string, };
export type AttemptV1 = { id: number, run: number, revision: number, session: string, turn: string, status: string, started: string, finished: string, evidence: Array<string>, checks: Array<string>, outputs: Array<OutputV1>, artifacts: Array<string>, inputs: Array<string>, };
export type ActivityV1 = { id: number, revision: number, runs: Array<number>, status: string, reason: string, attempt: number | null, };
export type ProgressV1 = { fixture: boolean, activity: Array<ActivityV1>, history: Array<AttemptV1>, notice: string, };
