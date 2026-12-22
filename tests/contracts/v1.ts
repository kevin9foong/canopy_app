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
  state: string;
  reason: string;
};
export type BoardActionV1 =
  | { kind: "list" }
  | {
      kind: "save";
      id: number | null;
      revision: number | null;
      draft: DraftV1;
    };
export type PickV1 = { id: number; revision: number };
export type QueueActionV1 =
  | { kind: "list" }
  | { kind: "replace"; version: number; ordered: Array<PickV1> }
  | {
      kind: "start";
      version: number;
      ordered: Array<PickV1>;
      concurrency: number;
    };
export type QueueV1 = {
  version: number;
  ordered: Array<CardV1>;
  run: number | null;
  notice: string;
};
export type ProgressActionV1 =
  | { kind: "list" }
  | { kind: "details"; id: number }
  | { kind: "approve"; attempt: number };
export type OutputV1 = { name: string; text: string };
export type AttemptV1 = {
  id: number;
  run: number;
  revision: number;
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
};
export type ActivityV1 = {
  id: number;
  revision: number;
  runs: Array<number>;
  status: string;
  reason: string;
  attempt: number | null;
};
export type ProgressV1 = {
  fixture: boolean;
  activity: Array<ActivityV1>;
  history: Array<AttemptV1>;
  notice: string;
};
export type LimitsV1 = {
  deadline: string | null;
  maxAttempts: number;
  awake: boolean;
};
export type BackupV1 = {
  token: string;
  id: number | null;
  revision: number | null;
  draft: DraftV1;
};
export type ControlActionV1 =
  | { kind: "status" }
  | { kind: "list" }
  | { kind: "confirm"; attempt: number }
  | { kind: "claim"; token: string }
  | { kind: "backup"; data: BackupV1 }
  | { kind: "remove"; token: string }
  | { kind: "pause"; run: number }
  | { kind: "resume"; run: number }
  | { kind: "cancel"; run: number }
  | { kind: "stop"; run: number };
export type ControlV1 = {
  run: number | null;
  state: string;
  backups: Array<BackupV1>;
};

export type ManagedActionV1 =
  { kind: "status" } | { kind: "decline"; attempt: number };
