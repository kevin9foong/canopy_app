// Generated from src/catalog.rs
export type BellV1 = "asks" | "failed" | "rang";
export type SessionInfoV1 = { id: number, ended: boolean, working?: boolean, done?: boolean, bell?: BellV1, };
export type CatalogV1 = { active: number, sessions: Array<SessionInfoV1>, };
