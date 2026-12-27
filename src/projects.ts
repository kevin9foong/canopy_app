// Generated from src/projects.rs
export type ProjectV1 = { id: number, name: string, folders: Array<string>, };
export type BindingV1 = { id: number, project: number, folder: number, };
export type ProjectsV1 = { projects: Array<ProjectV1>, bindings: Array<BindingV1>, };
export type FolderV1 = { name: string, 
/**
 * It is offered only after the person typed the start of its name.
 */
hidden: boolean, };
export type ProjectActionV1 = { "kind": "add", name: string, folders: Array<string>, } | { "kind": "open", project: number, folder: number, };
