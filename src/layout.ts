// Generated from src/layout.rs
import type { SessionInfoV1 } from "./catalog";
export type Tree = number | { axis: 'x' | 'y', ratio: number, first: Tree, second: Tree, };
export type WindowStateV1 = { window: number, active: number, sessions: Array<SessionInfoV1>, groups: Array<Tree>, windows: Array<number>, used?: Array<number>, };
export type ActionV1 = { "kind": "create", target: number | null, axis: string | null, } | { "kind": "select", id: number, } | { "kind": "move", id: number, window: number, target: number | null, } | { "kind": "close", id: number, } | { "kind": "resize", tree: Tree, };
