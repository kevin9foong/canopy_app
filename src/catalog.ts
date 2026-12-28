// Generated from src/catalog.rs
export type SessionInfoV1 = { id: number, ended: boolean, working?: boolean, done?: boolean, bell?: boolean, };
export type CatalogV1 = { active: number, sessions: Array<SessionInfoV1>, };
