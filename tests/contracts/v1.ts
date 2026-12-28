// Frozen wire types. Preserve V1 when introducing another protocol version.
export type RequestV1 =
  | { kind: "read"; after: number | null }
  | { kind: "input"; data: string }
  | { kind: "resize"; rows: number; cols: number }
  | { kind: "quit" };

export type ReplyV1 =
  | {
      kind: "frame";
      seq: number;
      rows: number;
      cols: number;
      reset: boolean;
      bytes: number[];
    }
  | { kind: "ended" }
  | { kind: "ok" };
export type CatalogV1 = {
  active: number;
  sessions: { id: number; ended: boolean }[];
};
export type TreeV1 =
  number | { axis: "x" | "y"; ratio: number; first: TreeV1; second: TreeV1 };
export type WindowStateV1 = CatalogV1 & {
  window: number;
  groups: TreeV1[];
  windows: number[];
};
export type ActionV1 =
  | { kind: "create"; target: number | null; axis: string | null }
  | { kind: "select"; id: number }
  | { kind: "move"; id: number; window: number; target: number | null }
  | { kind: "close"; id: number }
  | { kind: "resize"; tree: TreeV1 };
export type ProjectsV1 = {
  projects: { id: number; name: string; folders: string[] }[];
  bindings: { id: number; project: number; folder: number }[];
};
export type ProjectActionV1 =
  | { kind: "add"; name: string; folders: string[] }
  | { kind: "open"; project: number; folder: number };
export type DraftV1 = {
  title: string;
  instruction: string;
  project: string;
  cwd: string;
  provider: string;
  mode: string;
  session: string;
  dependencies: number[];
  inputs: InputV1[];
  workspace: number | null;
  checks: string[];
  retries: number;
  timeoutSeconds: number;
};
export type InputV1 = { name: string; source: number; output: string };
export type CardV1 = {
  id: number;
  revision: number;
  draft: DraftV1;
};
export type KeyV1 = { id: number; revision: number };
export type BoardActionV1 =
  | { kind: "list" }
  | {
      kind: "save";
      id: number | null;
      revision: number | null;
      draft: DraftV1;
    }
  | { kind: "remove"; id: number }
  | { kind: "order"; ids: Array<number> }
  | { kind: "restore"; id: number; draft: DraftV1 }
  | { kind: "swap"; task: KeyV1; with: KeyV1 };
export type QueueActionV1 =
  | {
      kind: "run";
      ids: Array<number>;
      at: string | null;
      turns?: boolean;
    }
  | { kind: "stop"; ids: Array<number> }
  | { kind: "turns"; ids: Array<number>; turns: boolean }
  | { kind: "putBack"; at: string | null }
  | { kind: "join"; terminal: number; title: string; project: string }
  | { kind: "open"; id: number };
export type ProgressActionV1 =
  { kind: "list" } | { kind: "details"; id: number };
export type OutputV1 = { name: string; text: string };
export type UsedV1 = {
  task: number;
  title: string;
  /**
   * "output" is the reply of an agent, "stdout" what a command printed.
   */
  output: string;
  finished: string;
  /**
   * When that task gave other words since, or nothing.
   */
  newer: string | null;
  /**
   * The words that the agent got.
   */
  text: string;
};
export type AttemptV1 = {
  id: number;
  run: number;
  revision: number;
  provider: string;
  cwd: string;
  session: string;
  turn: string;
  status: string;
  started: string;
  finished: string;
  evidence: Array<string>;
  checks: Array<string>;
  outputs: Array<OutputV1>;
  artifacts: Array<string>;
  inputs: Array<string>;
  used: Array<UsedV1>;
};
export type ActivityV1 = {
  id: number;
  status: string;
  summary: string;
  attempt: number | null;
  behind?: number;
  turn?: number;
  started: string;
  finished: string;
  terminal?: number;
};
export type ProgressV1 = {
  activity: Array<ActivityV1>;
  history: Array<AttemptV1>;
};
export type BackupV1 = {
  token: string;
  id: number | null;
  revision: number | null;
  draft: DraftV1;
};
export type ControlActionV1 =
  | { kind: "list" }
  | { kind: "confirm"; attempt: number }
  | { kind: "accept"; task: number }
  | { kind: "claim"; token: string }
  | { kind: "backup"; data: BackupV1 }
  | { kind: "remove"; token: string };
export type ControlV1 = { backups: Array<BackupV1> };

export type ManagedActionV1 =
  { kind: "status" } | { kind: "decline"; attempt: number };
