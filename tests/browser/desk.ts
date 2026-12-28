import type { Client, SessionManager } from "../../src/client";
import type { BellV1, SessionInfoV1 } from "../../src/catalog";
import type { ActionV1, WindowStateV1 } from "../../src/layout";
import { leaves, split, type Tree } from "../../src/splits";
import type { TitleV1 } from "../../src/titles";
import type { AgentReplyV1, UsageV1 } from "../../src/usage";
import type { DropV1 } from "../../src/drops";
import type { ProjectV1 } from "../../src/projects";
import { createFolders } from "./folders";

type Fixture = {
  client: Client;
  controls: {
    end(): void;
    output(text: string): void;
    inspect(): { requests: { kind: string; data?: string }[] };
  };
};
type Shell = Fixture & {
  ended: boolean;
  working: boolean;
  done: boolean;
  bell: BellV1 | false;
} & Pick<SessionInfoV1, "agent" | "doing">;

function without(tree: Tree, id: number): Tree | undefined {
  if (typeof tree === "number") return tree === id ? undefined : tree;
  const first = without(tree.first, id);
  const second = without(tree.second, id);
  if (first === undefined) return second;
  if (second === undefined) return first;
  return { ...tree, first, second };
}

// The nearest pane of the other half of the split that `id` is in.
function beside(tree: Tree, id: number): number | undefined {
  if (typeof tree === "number") return undefined;
  if (tree.first === id) return leaves(tree.second)[0];
  if (tree.second === id) return leaves(tree.first).at(-1);
  return beside(tree.first, id) ?? beside(tree.second, id);
}

// A window with groups, splits, titles and reordering, like the desktop
// runtime. Its state lives in memory and resets on reload.
export function createDesk(shell: () => Fixture) {
  const shells = new Map<number, Shell>();
  const titles = new Map<number, TitleV1>();
  const opened: string[] = [];
  // Reset times are stored as seconds from now, so a report reads the same
  // whenever the app asks for it.
  type Report = {
    claude: string;
    agents: {
      agent: string;
      age: number;
      limits: {
        model?: string;
        minutes?: number;
        used: number;
        resetsIn?: number;
      }[];
    }[];
  };
  let report: Report = { claude: "missing", agents: [] };
  let replies: AgentReplyV1[] | undefined = [];
  let replyDelay = 0;
  let diagramReplies: string[] = [];
  let diagramAsks = 0;
  const usage = (): UsageV1 => {
    const now = Math.floor(Date.now() / 1000);
    return {
      claude: report.claude,
      agents: report.agents.map(({ agent, age, limits }) => ({
        agent,
        updated: now - age,
        limits: limits.map(({ model, minutes, used, resetsIn }) => ({
          ...(model && { model }),
          ...(minutes && { minutes }),
          used,
          ...(resetsIn !== undefined && { resetsAt: now + resetsIn }),
        })),
      })),
    };
  };
  // The release the updater finds. ?update=VERSION sets it before the first
  // check. An Error stands for a check that cannot reach the release list.
  let release: string | Error | null = new URLSearchParams(location.search).get(
    "update",
  );
  let refusal: string | null = null;
  let checks = 0;
  const installs: string[] = [];
  let dropped: ((drop: DropV1) => void) | undefined;
  let menuChosen: ((item: string) => void) | undefined;
  let quits = 0;
  // The shells that wait at a prompt. Each other shell runs a program.
  const asking = new Set<number>();
  const idle = new Set<number>();
  let moveFails: boolean | "after" = false;
  let gate: Promise<void> | undefined;
  let ungate = () => {};
  let waits = 0;
  // The steps that wait, by name, each with what lets it go on.
  const slow = new Map<
    string,
    {
      wait: Promise<void>;
      go: () => void;
      refuse: (reason: unknown) => void;
      met?: true;
    }
  >();
  const pass = (step: string) => {
    const held = slow.get(step);
    if (held) held.met = true;
    return held?.wait;
  };
  const moves: string[] = [];
  // The panes that moved out to windows of their own.
  const away: number[] = [];
  const files = new Map<string, Uint8Array>();
  const pasted = new Map<string, string>();
  let oldApp = false;
  const read: string[] = [];
  const held = new Map<string, () => void>();
  let groups: Tree[] = [];
  // The tabs that closed, oldest first.
  const closed: {
    index: number;
    tree: Tree;
    active: number;
    name?: string;
  }[] = [];
  let active = 0;
  // The panes that had the keyboard, the latest last, as in registry.rs.
  let used: number[] = [];
  const focus = (id: number) => {
    used = [...used.filter((pane) => pane !== id), id];
    active = id;
  };
  let last = 0;
  const open = () => {
    shells.set(++last, {
      ...shell(),
      ended: false,
      working: false,
      done: false,
      bell: false,
    });
    return last;
  };
  groups.push(open());
  focus(1);
  const index = (id: number) => groups.findIndex((g) => leaves(g).includes(id));
  // The pane of a tab that had the keyboard last.
  const lastUsed = (tree: Tree) => {
    const panes = leaves(tree);
    return [...used].reverse().find((id) => panes.includes(id)) ?? panes[0];
  };
  // Projects, for a page with ?projects. The other scenarios have none.
  let projects: ProjectV1[] = [];
  let lastProject = 0;
  const bindings = new Map<number, { project: number; folder: number }>();
  // What the folder picker answers next.
  let picked: string[] | Error = [];
  const project = (id: number) => {
    const found = projects.find((p) => p.id === id);
    if (!found) throw "unknown project";
    return found;
  };
  // The rules of registry.rs for a name, and for the panes of a project
  // whose folders change.
  const checkName = (id: number, name: string) => {
    const key = name.toLowerCase();
    if (projects.some((p) => p.id !== id && p.name.toLowerCase() === key))
      throw "project name already exists";
  };
  // The folders that are not on the disk. A folder that the project has
  // already is taken as it is, as in projects.rs.
  const gone = new Set<string>();
  const checkFolders = (folders: string[], known: string[] = []) => {
    const lost = folders.find(
      (path) => gone.has(path) && !known.includes(path),
    );
    if (lost)
      throw `Could not find ${lost}. Check the path, or choose the folder again`;
  };
  const addProject = (name: string, folders: string[]) => {
    checkFolders(folders);
    checkName(0, name);
    projects.push({ id: ++lastProject, name, folders: [...folders] });
  };
  const rebind = (id: number, old: string[], next: string[]) => {
    for (const [pane, binding] of bindings) {
      if (binding.project !== id) continue;
      const folder = next.indexOf(old[binding.folder]);
      if (folder < 0) bindings.delete(pane);
      else bindings.set(pane, { project: id, folder });
    }
  };
  // Takes a pane out of the window by the rules of registry.rs. The strip
  // shows the tabs in the order of `groups` only with no project, and no
  // scenario closes the tab in view while it is in one.
  const leave = (id: number) => {
    const at = index(id);
    const near = beside(groups[at], id);
    const rest = without(groups[at], id);
    if (rest !== undefined) groups[at] = rest;
    else {
      groups.splice(at, 1);
      // A tab that goes without being kept is one less before each closed
      // tab that was after it.
      if (!closed.some((tab) => leaves(tab.tree).includes(id))) {
        let gone = at;
        for (const tab of [...closed].reverse())
          if (tab.index <= gone) gone++;
          else tab.index--;
      }
    }
    used = used.filter((pane) => pane !== id);
    if (active !== id) return;
    const next = groups[at] ?? groups.at(-1);
    const pane = near ?? (next === undefined ? 0 : lastUsed(next));
    if (pane) focus(pane);
    else active = 0;
  };
  const remove = (id: number) => {
    leave(id);
    shells.delete(id);
    titles.delete(id);
  };
  const state = (): WindowStateV1 => ({
    window: 1,
    active,
    windows: [1],
    used: [...used],
    groups: structuredClone(groups),
    sessions: [...shells]
      .filter(([id]) => !away.includes(id))
      .map(([id, { ended, working, done, bell, agent, doing }]) => ({
        id,
        ended,
        ...(working && { working }),
        ...(agent && { agent }),
        ...(doing && { doing }),
        ...(done && { done }),
        ...(asking.has(id) ? { bell: "asks" } : bell && { bell }),
      })),
  });
  const manager: SessionManager = {
    list: async () => state(),
    create: async () =>
      manager.apply!({ kind: "create", target: null, axis: null }),
    select: async (id) => manager.apply!({ kind: "select", id }),
    // Quit goes to the app, so it works with no shell left.
    client: (id) => async (request) => {
      if (request.kind === "quit") {
        await pass("end");
        quits++;
      }
      if (request.kind === "read") {
        await pass("read");
        await pass("read " + id);
      }
      const shell = shells.get(id);
      return shell ? shell.client(request) : { kind: "ok" };
    },
    titles: async () => [...titles.values()],
    async busy(ids) {
      await pass("busy");
      return ids.some((id) => shells.has(id) && !idle.has(id));
    },
    async quitAsks() {
      await pass("quit");
      return [...shells].some(([id, { ended }]) => !ended && !idle.has(id));
    },
    open: async (url) => void opened.push(url),
    usage: async () => usage(),
    async agentReplies() {
      if (!replies) throw Error("No session files");
      const now = replies;
      if (replyDelay) await new Promise((over) => setTimeout(over, replyDelay));
      return now;
    },
    async diagramReplies() {
      diagramAsks++;
      return diagramReplies;
    },
    drops(handler) {
      dropped = handler;
    },
    menu(handler) {
      menuChosen = handler;
      // An item that was chosen with no window open.
      const waiting = new URLSearchParams(location.search).get("menu");
      if (waiting) handler(waiting);
    },
    async connectClaude(connect) {
      if (report.claude !== (connect ? "available" : "connected"))
        throw Error("cannot change");
      report = connect
        ? { ...report, claude: "connected" }
        : {
            claude: "available",
            agents: report.agents.filter((a) => a.agent !== "claude"),
          };
      return usage();
    },
    update: {
      async check() {
        checks++;
        if (release instanceof Error) throw release;
        return release === null ? null : { version: release };
      },
      async install() {
        installs.push(String(release));
        // A failed command rejects with its message.
        if (refusal) throw refusal;
      },
    },
    drag: async () => void moves.push("drag"),
    zoom: async () => void moves.push("zoom"),
    attention: async () => void moves.push("attention"),
    async readFile(id, path) {
      read.push(id + " " + path);
      if (held.has(path))
        await new Promise<void>((resolve) => held.set(path, resolve));
      const data = files.get(path);
      // As in files.rs: the reason names the whole path.
      if (!data)
        throw (path[0] === "/" ? "" : "/code/app/") + path + " not found";
      return data.slice().buffer;
    },
    async pastedImage(id, number) {
      // Tauri rejects a command that the app does not have with this text.
      if (oldApp) throw "Command pasted_image not found";
      const path = pasted.get(id + " " + number);
      if (!path) throw Error("not found");
      return path;
    },
    async reorder(id, step) {
      await pass("reorder");
      const from = index(id);
      const to = from + step;
      if (from < 0 || Math.abs(step) !== 1 || !groups[to])
        throw Error("cannot reorder");
      [groups[from], groups[to]] = [groups[to], groups[from]];
      return state();
    },
    async rename(id, name) {
      await pass("rename");
      const at = index(id);
      if (at < 0) throw Error("unknown pane");
      const clean = [...name.replace(/\p{Cc}/gu, "").trim()]
        .slice(0, 60)
        .join("")
        .trimEnd();
      for (const pane of leaves(groups[at])) {
        const { name: _, ...rest } = titles.get(pane) ?? { id: pane };
        if (clean) titles.set(pane, { ...rest, name: clean });
        else if (rest.title || rest.cwd) titles.set(pane, rest);
        else titles.delete(pane);
      }
    },
    async remember(id) {
      await pass("remember");
      const at = index(id);
      if (at < 0) throw Error("unknown pane");
      closed.push({
        index: at,
        tree: structuredClone(groups[at]),
        active: lastUsed(groups[at]),
        name: titles.get(id)?.name,
      });
      if (closed.length > 10) closed.shift();
      return closed.length;
    },
    async reopen() {
      await pass("reopen");
      let tab = closed.pop();
      // A tab that stayed open after all is not a closed tab.
      while (tab && leaves(tab.tree).some((id) => shells.has(id)))
        tab = closed.pop();
      if (!tab) return null;
      const ids = new Map<number, number>();
      const fresh = (tree: Tree): Tree => {
        if (typeof tree !== "number")
          return {
            ...tree,
            first: fresh(tree.first),
            second: fresh(tree.second),
          };
        ids.set(tree, open());
        return ids.get(tree)!;
      };
      const tree = fresh(tab.tree);
      // The tab comes back with the name it had.
      const { name } = tab;
      if (name) for (const id of leaves(tree)) titles.set(id, { id, name });
      groups.splice(Math.min(tab.index, groups.length), 0, tree);
      focus(ids.get(tab.active)!);
      return [state(), closed.length];
    },
    async apply(action: ActionV1) {
      if (action.kind === "close" && gate) {
        waits++;
        await gate;
        waits--;
      }
      await pass(action.kind);
      switch (action.kind) {
        case "create": {
          const id = open();
          const { target, axis } = action;
          // A pane that splits a named tab is of that tab.
          const name = target !== null && titles.get(target)?.name;
          if (name) titles.set(id, { id, name });
          // As in registry.rs, it is in the project of the pane it comes from.
          const binding = bindings.get(target ?? active);
          if (binding) bindings.set(id, { ...binding });
          if (target !== null && (axis === "x" || axis === "y"))
            groups[index(target)] = split(
              groups[index(target)],
              target,
              id,
              axis,
            );
          else groups.push(id);
          focus(id);
          break;
        }
        case "select":
          if (!shells.has(action.id)) throw Error("unknown pane");
          focus(action.id);
          shells.get(active)!.done = false;
          shells.get(active)!.bell = false;
          break;
        case "close":
          remove(action.id);
          break;
        case "move": {
          // A move to a new window, or to a tab of this one. As on the
          // desktop, the pane goes with its shell, and the keyboard stays
          // here by the rule of a close.
          const here = action.window === 1;
          if (!here && action.window !== 0)
            throw Error("unsupported fixture move");
          if (!here && moveFails === true) throw Error("cannot move");
          leave(action.id);
          if (!here) {
            away.push(action.id);
            if (moveFails) throw Error("window unavailable");
            break;
          }
          if (action.target === null) groups.push(action.id);
          else {
            const to = index(action.target);
            groups[to] = split(groups[to], action.target, action.id, "x");
          }
          focus(action.id);
          break;
        }
        case "resize":
          groups[index(leaves(action.tree)[0])] = action.tree;
          break;
        default:
          throw Error("unsupported fixture action");
      }
      return state();
    },
  };
  if (new URLSearchParams(location.search).has("projects")) {
    Object.assign(manager, {
      async projects() {
        return structuredClone({
          projects,
          bindings: [...bindings].map(([id, binding]) => ({ id, ...binding })),
        });
      },
      async project(action) {
        if (action.kind === "add") addProject(action.name, action.folders);
        else {
          project(action.project);
          const id = open();
          bindings.set(id, {
            project: action.project,
            folder: action.folder,
          });
          groups.push(id);
          focus(id);
        }
        return state();
      },
      async editProject(id, name, folders) {
        await pass("edit");
        const found = project(id);
        checkFolders(folders, found.folders);
        checkName(id, name);
        rebind(id, found.folders, folders);
        Object.assign(found, { name, folders });
        return state();
      },
      async deleteProject(id) {
        await pass("delete");
        rebind(id, project(id).folders, []);
        projects = projects.filter((p) => p.id !== id);
        return state();
      },
      async assignTab(id, to, folder) {
        await pass("assign");
        const panes = leaves(groups[index(id)]);
        // A project with no folder gets the one that the shell is in.
        if (to !== null && !project(to).folders.length)
          project(to).folders.push("/code/here");
        for (const pane of panes)
          if (to === null) bindings.delete(pane);
          else bindings.set(pane, { project: to, folder: folder ?? 0 });
        return state();
      },
      listFolders: createFolders(),
      async chooseFolders() {
        await pass("choose");
        if (picked instanceof Error) throw picked.message;
        return [...picked];
      },
    } satisfies Partial<SessionManager>);
  }
  const controls = {
    state,
    addProject,
    /** As another window renames a project. */
    renameProject(from: string, to: string) {
      projects.find((p) => p.name === from)!.name = to;
    },
    projects: () => structuredClone(projects),
    /** This folder is not on the disk. */
    loseFolder: (path: string) => void gone.add(path),
    bindings: () => [...bindings].map(([id, binding]) => ({ id, ...binding })),
    /** The folder picker answers these folders, or fails with a message. */
    picks(answer: string[] | string) {
      picked = typeof answer === "string" ? Error(answer) : answer;
    },
    opened: () => [...opened],
    moves: () => [...moves],
    away: () => [...away],
    /** The next moves to a new window fail. With "after", the pane went and
     * its window did not open, as in main.rs. */
    failMoves(fail: boolean | "after") {
      moveFails = fail;
    },
    /** Give the fixture a file. The content is text, or base64 with a flag. */
    file(path: string, content: string, base64 = false) {
      files.set(
        path,
        base64
          ? Uint8Array.from(atob(content), (c) => c.charCodeAt(0))
          : new TextEncoder().encode(content),
      );
    },
    read: () => [...read],
    /** An image that a person pasted into the Claude Code of a pane. */
    paste: (id: number, number: number, path: string) =>
      void pasted.set(id + " " + number, path),
    /** The app is older than the page and cannot find pasted images. */
    oldApp: (old: boolean) => void (oldApp = old),
    /** Each close waits until releaseClose. */
    holdClose() {
      gate = new Promise((resolve) => (ungate = resolve));
    },
    releaseClose() {
      ungate();
      gate = undefined;
    },
    /** True while a close waits. */
    closeWaits: () => waits > 0,
    /** Every "remember", "reopen", "read", "read 1" (of one pane), "busy",
     * "reorder" or action of this kind waits until letGo. */
    holdStep(step: string) {
      let go = () => {};
      let refuse = (_: unknown) => {};
      const wait = new Promise<void>((resolve, reject) => {
        go = resolve;
        refuse = reject;
      });
      slow.set(step, { wait, go, refuse });
    },
    /** True when a step of this kind waits. */
    waits: (step: string) => !!slow.get(step)?.met,
    /** The steps that wait go on, or fail, with the reason of the runtime. */
    letGo(step: string, fail: boolean | string = false) {
      const held = slow.get(step);
      if (fail) held?.refuse(fail === true ? Error("refused") : fail);
      else held?.go();
      slow.delete(step);
    },
    /** The program in a pane prints this. */
    output(id: number, text: string) {
      shells.get(id)!.controls.output(text);
    },
    /** The next read of this file waits until unhold. */
    hold(path: string) {
      held.set(path, () => {});
    },
    unhold(path: string) {
      held.get(path)?.();
      held.delete(path);
    },
    title(id: number, title?: string, cwd?: string) {
      const name = titles.get(id)?.name;
      titles.set(id, { id, title, cwd, ...(name && { name }) });
    },
    usage(next: Report) {
      report = next;
    },
    usageState: () => report.claude,
    /** What the agents wrote last, and how late the answer comes. Nothing
     * makes the call fail. */
    replies(next?: AgentReplyV1[], delay = 0) {
      replies = next;
      replyDelay = delay;
    },
    /** The replies with a diagram that the session files hold. */
    diagrams(next: string[]) {
      diagramReplies = next;
      diagramAsks = 0;
    },
    diagramAsks: () => diagramAsks,
    release(version: string) {
      release = version;
    },
    offline() {
      release = Error("offline");
    },
    refuseInstall(message: string | null) {
      refusal = message;
    },
    checks: () => checks,
    installs: () => [...installs],
    /** The agent in a pane works, or stops. */
    working(id: number, yes = true) {
      shells.get(id)!.working = yes;
    },
    done(id: number) {
      shells.get(id)!.working = false;
      shells.get(id)!.done = true;
    },
    /** What works in a pane now, as its agent or its shell reports it. */
    work(
      id: number,
      work: Partial<Pick<Shell, "working" | "agent" | "doing">>,
    ) {
      Object.assign(shells.get(id)!, work);
    },
    /** Canopy closes the terminal of a task. */
    remove,
    /** A tab that Canopy opens behind the tab in use, for a task. */
    openBehind(name: string, project: string) {
      const id = open();
      const found = projects.find((p) => p.name === project);
      if (found) bindings.set(id, { project: found.id, folder: 0 });
      titles.set(id, { id, name });
      groups.push(id);
      return id;
    },
    /** A program in a pane that is not in view needs attention. */
    bell(id: number, why: BellV1 = "rang") {
      shells.get(id)!.bell = why;
    },
    /** An agent asks a question. It waits also after a person looked at it,
     * until it has the answer. */
    asks(id: number, yes = true) {
      if (yes) asking.add(id);
      else asking.delete(id);
    },
    /** The shell waits at its prompt, or runs a program again. */
    idle(id: number, yes = true) {
      if (yes) idle.add(id);
      else idle.delete(id);
    },
    /** The person chooses an item in the menu bar: "quit" or the name of
     * a command. */
    menu(item: string) {
      menuChosen?.(item);
    },
    /** The times that the page told the app to quit. */
    quits: () => quits,
    /** Files from another app are dropped at a point of the page. */
    drop(paths: string[], x: number, y: number) {
      dropped?.({ paths, x, y });
    },
    /** Everything typed into a shell so far. */
    typed: (id: number) =>
      shells
        .get(id)!
        .controls.inspect()
        .requests.filter((request) => request.kind === "input")
        .map((request) => request.data)
        .join(""),
    /** The shell exits, as it does after the exit command. */
    end(id: number) {
      shells.get(id)!.ended = true;
      shells.get(id)!.controls.end();
    },
    /** A pane beside the active one that never had the keys, as after a
     * restart with a split. */
    restoreBeside() {
      const id = open();
      const at = index(active);
      groups[at] = split(groups[at], active, id, "x");
      return id;
    },
    /** A tab of two panes from before this page, as after a restart. The
     * second pane had the keyboard last. */
    restoreSplit() {
      const [first, second] = [open(), open()];
      groups.push(split(first, first, second, "x"));
      used.unshift(first, second);
      return second;
    },
    /** A tab whose session had ended before this window opened it. */
    restoreEnded() {
      const id = open();
      shells.get(id)!.ended = true;
      shells.get(id)!.controls.end();
      groups.push(id);
      return id;
    },
  };
  return { manager, controls };
}
