import { Channel, invoke } from "@tauri-apps/api/core";
import type { RequestV1, ReplyV1 } from "./api";
export type Client = ((request: RequestV1) => Promise<ReplyV1>) & {
  waitOutput?: (after: number) => Promise<boolean>;
};
export const desktop: Client = (request) => invoke("terminal", { request });
export const setKeepAwake = (enabled: boolean) =>
  invoke<void>("set_keep_awake", { enabled });
import type { CatalogV1 } from "./catalog";

import type { ActionV1, WindowStateV1 } from "./layout";
import type { FolderV1, ProjectsV1, ProjectActionV1 } from "./projects";
import type { TitleV1 } from "./titles";
import type { AgentReplyV1, UsageV1 } from "./usage";
import type { TaskImages } from "./task-images";
import type { ListModels } from "./task-model";
import type { Suggest } from "./task-suggest";
import type { UpdateV1 } from "./update";
import type { DropV1 } from "./drops";
import type { BoardActionV1, CardV1 } from "./board-api";
import type { ManagedActionV1 } from "./managed-api";
import type { QueueActionV1 } from "./queue-api";
import type { ProgressActionV1, ProgressV1 } from "./progress-api";
import type { ControlActionV1, ControlV1 } from "./control-api";
export interface SessionManager {
  managed?(action: ManagedActionV1): Promise<number | null>;
  control?(action: ControlActionV1): Promise<ControlV1>;
  progress?(action: ProgressActionV1): Promise<ProgressV1>;
  /** Gives the task or the terminal that the action made. */
  queue?(action: QueueActionV1): Promise<number | null>;
  board?(action: BoardActionV1): Promise<CardV1[]>;
  discard?(): Promise<void>;
  notice?(): Promise<string | null>;
  reorder?(id: number, step: number): Promise<WindowStateV1>;
  /** Names the tab of this pane. An empty name takes the name away. */
  rename?(id: number, name: string): Promise<void>;
  /** Keeps the tab of this pane, so that it can come back after it closes.
   * Resolves to how many closed tabs can come back. */
  remember?(id: number): Promise<number>;
  /** Opens the tab that closed last again, with new shells. Resolves to the
   * window and how many more tabs can come back, or to null when none can. */
  reopen?(): Promise<[WindowStateV1, number] | null>;
  titles?(): Promise<TitleV1[]>;
  /** True when one of these sessions runs a program, or cannot tell. */
  busy?(ids: number[]): Promise<boolean>;
  /** True when the Quit button would end a shell that is busy, or a task. */
  quitAsks?(): Promise<boolean>;
  open?(url: string): Promise<void>;
  usage?(): Promise<UsageV1>;
  connectClaude?(connect: boolean): Promise<UsageV1>;
  /** What each agent wrote last in its newest sessions in the folder of a
   * pane, newest first. */
  agentReplies?(id: number): Promise<AgentReplyV1[]>;
  /** The replies with a Mermaid diagram that agents wrote in the folder of a
   * pane, newest session first. */
  diagramReplies?(id: number): Promise<string[]>;
  update?: {
    check(): Promise<UpdateV1 | null>;
    /** Restarts the app, so it resolves only in a fake. */
    install(): Promise<void>;
  };
  drag?(): Promise<void>;
  zoom?(): Promise<void>;
  /** Ask for attention in the Dock or the taskbar. Nothing happens while
   * this window is in front. */
  attention?(): Promise<void>;
  /** Hear of each drop of files on this window, from now on. */
  drops?(dropped: (drop: DropV1) => void): void;
  /** Hear which item of the menu bar is chosen, from now on: "quit"
   * or the name of a command. */
  menu?(chosen: (item: string) => void): void;
  /** A document or image at a path, as a pane of the terminal sees it. */
  readFile?(id: number, path: string): Promise<ArrayBuffer>;
  /** The path of the image that `[Image #number]` stands for in the agent
   * running in a pane. */
  pastedImage?(id: number, number: number): Promise<string>;
  projects?(): Promise<ProjectsV1>;
  project?(action: ProjectActionV1): Promise<WindowStateV1>;
  editProject?(
    id: number,
    name: string,
    folders: string[],
  ): Promise<WindowStateV1>;
  /** Takes a project off the list. Its terminals keep running. */
  deleteProject?(id: number): Promise<WindowStateV1>;
  /** Puts the tab of a pane in a project, or in none with null. With no
   * folder named, the runtime takes the one that the shell is in. */
  assignTab?(
    id: number,
    project: number | null,
    folder: number | null,
  ): Promise<WindowStateV1>;
  /** Opens the folder picker of the system, for `one` folder or for more.
   * Resolves to the chosen folders, or to none when the person cancels. */
  chooseFolders?(one: boolean): Promise<string[]>;
  /** What is wrong with the folder of a task, or "" when it can be used. */
  checkFolder?(path: string): Promise<string>;
  /** The folders inside one that the person types, such as `~/code/`. */
  listFolders?(path: string): Promise<FolderV1[]>;
  taskImages?: TaskImages;
  suggest?: Suggest;
  listModels?: ListModels;
  ready?(id: number): Promise<void>;
  apply?(action: ActionV1): Promise<WindowStateV1>;
  list(): Promise<CatalogV1 | WindowStateV1>;
  create(): Promise<CatalogV1>;
  select(id: number): Promise<CatalogV1>;
  client(id: number): Client;
}

const clients = new Map<number, Client>();
export const sessions: SessionManager = {
  managed: (action) => invoke("managed_action", { action }),
  control: (action) => invoke("run_control_action", { action }),
  progress: (action) => invoke("progress_action", { action }),
  queue: (action) => invoke("queue_action", { action }),
  board: (action) => invoke("board_action", { action }),
  discard: () => invoke("quit_unsaved"),
  notice: () => invoke("recovery_notice"),
  reorder: (id, step) => invoke("reorder_group", { id, step }),
  rename: (id, name) => invoke("rename_tab", { id, name }),
  remember: (id) => invoke("remember_tab", { id }),
  reopen: () => invoke("reopen_tab"),
  titles: () => invoke("session_titles"),
  busy: (ids) => invoke("session_busy", { ids }),
  quitAsks: () => invoke("quit_asks"),
  open: (url) => invoke("open_link", { url }),
  usage: () => invoke("usage_read"),
  connectClaude: (connect) => invoke("usage_connect_claude", { connect }),
  agentReplies: (id) => invoke("agent_replies", { id }),
  diagramReplies: (id) => invoke("diagram_replies", { id }),
  update: {
    check: () => invoke("update_check"),
    install: () => invoke("update_install"),
  },
  drag: () => invoke("window_drag"),
  zoom: () => invoke("window_zoom"),
  attention: () => invoke("window_attention"),
  readFile: (id, path) => invoke("preview_file", { id, path }),
  pastedImage: (id, number) => invoke("pasted_image", { id, number }),
  drops: (dropped) =>
    void invoke("watch_drops", { sink: new Channel<DropV1>(dropped) }).catch(
      () => {},
    ),
  menu: (chosen) =>
    void invoke("watch_menu", { sink: new Channel<string>(chosen) }).catch(
      () => {},
    ),
  projects: () => invoke("project_list"),
  project: (action) => invoke("project_action", { action }),
  editProject: (id, name, folders) =>
    invoke("edit_project", { id, name, folders }),
  deleteProject: (id) => invoke("delete_project", { id }),
  assignTab: (id, project, folder) =>
    invoke("assign_tab", { id, project, folder }),
  chooseFolders: (one) => invoke("choose_folders", { one }),
  checkFolder: (path) => invoke("check_folder", { path }),
  listFolders: (path) => invoke("list_folders", { path }),
  suggest: (provider, cwd, text) => invoke("suggest", { provider, cwd, text }),
  listModels: (provider, cwd) => invoke("agent_models", { provider, cwd }),
  taskImages: {
    save: async (image) =>
      invoke("save_task_image", new Uint8Array(await image.arrayBuffer())),
    read: (path) => invoke("read_task_image", { path }),
  },
  ready: (id) => invoke("pane_ready", { id }),
  list: () => invoke("window_state"),
  apply: (action) => invoke("pane_action", { action }),
  create: () => invoke("create_session"),
  select: (id) => invoke("select_session", { id }),
  client(id) {
    const existing = clients.get(id);
    if (existing) return existing;
    const client: Client = (request) =>
      request.kind === "quit"
        ? desktop(request)
        : invoke("session_terminal", { id, request });

    let pollingOnly = false;
    client.waitOutput = (after) => {
      if (pollingOnly) return Promise.resolve(false);
      return new Promise<boolean>((resolve) => {
        // The acknowledgement only registers a waiter. Wake comes separately.
        const timer = setTimeout(() => {
          pollingOnly = true;
          resolve(false);
        }, 500);
        const finish = (ready: boolean) => {
          clearTimeout(timer);
          resolve(ready);
        };
        const wake = new Channel<boolean>(finish);
        void invoke<void>("wait_output", { id, after, wake }).catch(() =>
          finish(false),
        );
      });
    };
    clients.set(id, client);
    return client;
  },
};
