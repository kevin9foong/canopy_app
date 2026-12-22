// Generated from src/run_control.rs
import type { DraftV1 } from './board-api';
export type BackupV1 = { token: string, id: number | null, revision: number | null, draft: DraftV1, };
export type ControlActionV1 = { "kind": "status" } | { "kind": "list" } | { "kind": "confirm", attempt: number, } | { "kind": "claim", token: string, } | { "kind": "backup", data: BackupV1, } | { "kind": "remove", token: string, } | { "kind": "pause", run: number, } | { "kind": "resume", run: number, } | { "kind": "cancel", run: number, } | { "kind": "stop", run: number, };
export type ControlV1 = { run: number | null, state: string, backups: Array<BackupV1>, };
