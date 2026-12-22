// Generated from src/queue.rs
import type { CardV1 } from './board-api';
export type PickV1 = { id: number, revision: number, };
export type QueueActionV1 = { "kind": "list" } | { "kind": "replace", version: number, ordered: Array<PickV1>, } | { "kind": "start", version: number, ordered: Array<PickV1>, concurrency: number, };
export type QueueV1 = { version: number, ordered: Array<CardV1>, run: number | null, notice: string, };
export type LimitsV1 = { deadline: string | null, maxAttempts: number, awake: boolean, };
