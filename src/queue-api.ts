// Generated from src/queue.rs
export type QueueActionV1 = { "kind": "run", ids: Array<number>, at: string | null, } | { "kind": "stop", ids: Array<number>, } | { "kind": "putBack", at: string | null, };
