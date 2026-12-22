// Generated from src/session.rs
export type RequestV1 = { "kind": "read", after: number | null, } | { "kind": "input", data: string, } | { "kind": "resize", rows: number, cols: number, } | { "kind": "quit" };
export type ReplyV1 = { "kind": "frame", seq: number, rows: number, cols: number, reset: boolean, bytes: Array<number>, } | { "kind": "ended" } | { "kind": "ok" };
