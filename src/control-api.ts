// Generated from src/run_control.rs
import type { DraftV1 } from './board-api';
export type BackupV1 = { token: string, id: number | null, revision: number | null, draft: DraftV1, };
export type ControlActionV1 = { "kind": "list" } | { "kind": "confirm", attempt: number, } | { "kind": "accept", task: number, } | { "kind": "claim", token: string, } | { "kind": "backup", data: BackupV1, } | { "kind": "remove", token: string, };
export type ControlV1 = { backups: Array<BackupV1>, };
