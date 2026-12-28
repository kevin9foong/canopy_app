// Generated from src/queue.rs
export type QueueActionV1 = { "kind": "run", ids: Array<number>, at: string | null, turns?: boolean, } | { "kind": "stop", ids: Array<number>, } | { "kind": "join", terminal: number, title: string, project: string, } | { "kind": "open", id: number, } | { "kind": "turns", ids: Array<number>, turns: boolean, } | { "kind": "putBack", at: string | null, };
