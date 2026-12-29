import type { ReadTurn } from "./terminal-details";
import { Board, TasksButton, loadSeen } from "./board";
import { createPortal, flushSync } from "react-dom";
import { createRef } from "react";
import { Splits, equalize, leaves, nudge, split, type Tree } from "./splits";
import {
  ClosePane,
  PasteQuestion,
  QuitQuestion,
  PaneMenu,
  RenameTab,
  TabMenu,
  neighbor,
  type MenuPosition,
  type PaneAction,
  type TabAction,
} from "./pane-menu";
import { UsageMeter, useUsage } from "./usage-meter";
import { UpdateNotice, useUpdate } from "./update-banner";
import { useTaskAttention } from "./task-attention";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { CatalogV1 } from "./catalog";
import type { ActionV1, WindowStateV1 } from "./layout";
import type { SessionManager } from "./client";
import type { ProjectsV1, ProjectV1, ProjectActionV1 } from "./projects";
import {
  DeleteProject,
  ProjectDialog,
  folderLabel,
  type ProjectDraft,
} from "./project-ui";
import { useTabDrag } from "./tab-drag";
import { App, type MenuActions } from "./view";
import { ShortcutHelp } from "./shortcuts";
import { Preview, type PreviewSource } from "./preview";
import { isNew, phaseOf, type OpenTerminal } from "./flow";
import {
  agentDrew,
  replyAbove,
  replyOnScreen,
  type ScreenText,
} from "./preview-text";
import { diagramsIn, restoreDiagrams } from "./diagram-rows";
import { failed, fileFailed, imageFailed, projectFailed } from "./failures";
import { CopyButton } from "./copy-button";
import { fileKind, fileName, openElsewhere } from "./file-links";
import { loadKeymap, storageKey } from "./keymap";
import {
  ariaShortcut,
  currentPlatform,
  matchCommand,
  pressOf,
  shortcutLabel,
  type CommandId,
} from "./commands";
import { hasPendingInput } from "./input";
import { Message } from "./message";
import {
  bellWords,
  urgency,
  TabBell,
  fullName,
  keepMiddlePress,
  TabName,
  tabDescription,
  tabHint,
  TabPanes,
  TabSign,
  TabStrip,
  type Tab,
} from "./tabs";
import { intoField, typeAhead, type Typing } from "./type-ahead";
import { tabLabel, tellApart, withoutSpinner } from "./tab-title";
import type { TitleV1 } from "./titles";
import { SideEdge, terminalsSide, useSide } from "./side-edge";
import {
  askForName,
  listKeys,
  loadNavigation,
  saveNavigation,
} from "./navigation";
import { hasOverlayTitlebar, watchTitlebar } from "./titlebar";
import { loadSettings, settingsEvent } from "./settings";
import { dropText } from "./drop-paths";
import type { DropV1 } from "./drops";
import { SettingsDialog } from "./settings-dialog";
import { busyTasks, same, taskBell, TaskRow, useTasks } from "./task-rows";
import { closeTopDialog, escapeDialog } from "./dialog-keys";
import "./workspace.css";
import "./dialog.css";
import "./colours.css";

// The Help menu of macOS opens it too. Keep in step with GUIDE in main.rs.
const guide = "https://github.com/kevin9foong/canopy_app/blob/main/GUIDE.md";
const refreshError = "Could not refresh projects. Retrying…";
const starting = ["Opening a tab…", "Opening a pane…"];

// What each action does, in the words of the person who asked for it.
const tried = {
  create: "Could not open a new tab",
  open: "Could not open a new tab",
  reopen: "Could not reopen the tab",
  select: "Could not go to that tab",
  reorder: "Could not move the tab",
  assign: "Could not move the tab",
  move: "Could not move the pane",
  close: "Could not close the pane",
  resize: "Could not keep the size of the panes",
  delete: "Could not delete the project",
};

// The dialog about a project that is open. It holds the project as it was
// when it opened: the list refreshes each second, and must not change what
// the person reads or types.
type ProjectDialogState =
  { kind: "new" } | { kind: "edit" | "delete"; project: ProjectV1 };

// The place of a pane in the layout. The pane's own element comes and goes
// with its place, and the terminal inside it stays whole.
function PaneSlot({ host }: { host: HTMLElement }) {
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = slot.current!;
    node.append(host);
    return () => {
      if (host.parentNode === node) host.remove();
    };
  }, [host]);
  return <div className="pane-slot" ref={slot} />;
}

const noneClosed = "No closed tab to reopen. A closed pane does not come back.";

/** How long the text after a close waits to learn whether its pane closes. */
const CHECK_WAIT = 2000;
// A reply that comes later than this does not take the place of the screen:
// the person reads that by then. Preview offers it.
const REPLY_WAIT = 1000;

const noneWaits = {
  any: "Nothing needs attention.",
  // The pane with the keyboard waits itself.
  other: "Nothing else needs attention.",
};

export function Workspace({ manager }: { manager: SessionManager }) {
  const [catalog, setCatalog] = useState<CatalogV1 | WindowStateV1>();
  const native = catalog && "groups" in catalog ? catalog : undefined;
  const writes = useRef(Promise.resolve());
  const version = useRef(0);
  const busy = useRef(false);
  // The quiet change that is on its way, if there is one.
  const background = useRef<Promise<void> | undefined>(undefined);
  const kept = useRef(new Set<number>()).current;
  const [expanded, setExpanded] = useState(false);
  // A window with no tab shows the sidebar in any case, because a project is
  // a place to start from. Hiding it there is not the choice for the tabs.
  const [emptySidebar, setEmptySidebar] = useState(true);
  // With tabs, the sidebar opens only when the person asks for it.
  const [navigation, setNavigation] = useState(() =>
    loadNavigation(currentPlatform()),
  );
  const reveal = () => {
    if (navigation === "sidebar") setExpanded(true);
  };
  const toggleSidebar = () => {
    const shown = !expanded;
    setExpanded(shown);
    setNavigation(shown ? "sidebar" : "tabs");
    saveNavigation(shown ? "sidebar" : "tabs");
  };
  const terminals = useSide(terminalsSide);
  const overlay = hasOverlayTitlebar();
  useEffect(() => {
    if (!overlay || !manager.drag || !manager.zoom) return;
    return watchTitlebar(
      () => void manager.drag!().catch(() => {}),
      () => void manager.zoom!().catch(() => {}),
    );
  }, [manager, overlay]);
  const [titles, setTitles] = useState<TitleV1[]>([]);
  const refreshTitles = async () => {
    const next = await manager.titles?.().catch(() => undefined);
    if (next)
      setTitles((previous) =>
        JSON.stringify(previous) === JSON.stringify(next) ? previous : next,
      );
  };
  const [error, setError] = useState("");
  // What a person just did, where the window does not show it.
  const [said, setSaid] = useState("");
  // Two messages that do not fit would stand at one place.
  useLayoutEffect(() => {
    if (error) setSaid("");
  }, [error]);
  // The file that Preview does not open, which `error` is then about.
  const [elsewhere, setElsewhere] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!manager.notice) return;
    const check = () =>
      void manager.notice!()
        .then(setNotice)
        .catch(() => {});
    check();
    const interval = window.setInterval(check, 3000);
    return () => window.clearInterval(interval);
  }, [manager]);
  const [changing, setSwitching] = useState(false);
  // A command of several changes is one change for the person, also between
  // two of them.
  const [spans, setSpans] = useState(0);
  const switching = changing || spans > 0;
  const during = async (work: () => Promise<void>) => {
    setSpans((count) => count + 1);
    try {
      await work();
    } finally {
      setSpans((count) => count - 1);
    }
  };
  // The tab that waits for a name: its first pane, and the name it has.
  const [renaming, setRenaming] = useState<{
    ids: number[];
    name: string;
    title: string;
    error: string;
  }>();
  // How many closed tabs of this window can come back.
  const [reopenable, setReopenable] = useState(0);
  const [projectDialog, setProjectDialog] = useState<ProjectDialogState>();
  const showProjectDialog = (next?: ProjectDialogState) => {
    setError("");
    setProjectDialog(next);
  };
  // What was typed for a project and not saved, by its id. A new project has
  // no id yet.
  const drafts = useRef(new Map<number | undefined, ProjectDraft>()).current;
  const keepDraft = (id?: number, draft?: ProjectDraft) => {
    if (draft) drafts.set(id, draft);
    else drafts.delete(id);
  };
  // A project was just made, and the sidebar has to show it.
  const made = useRef(false);
  const [watching, setWatching] = useState<number>();
  const [board, setBoard] = useState<{
    initialText?: string;
    hidden?: boolean;
    /** The task that the sidebar asked for. */
    at?: { project: string; task: number };
  }>();
  const openTerminals = useRef<OpenTerminal[]>([]);
  const tasks = useTasks(manager, !board || !!board.hidden);
  const busyRows = useMemo(
    () => busyTasks(tasks.cards, tasks.activity),
    [tasks.cards, tasks.activity],
  );
  const [screenReader, setScreenReader] = useState(
    () => loadSettings().screenReader,
  );
  useEffect(() => {
    const update = () => setScreenReader(loadSettings().screenReader);
    window.addEventListener(settingsEvent, update);
    return () => window.removeEventListener(settingsEvent, update);
  }, []);
  const [help, setHelp] = useState(false);
  const [preview, setPreview] = useState<PreviewSource>();
  const previewed = useRef(preview);
  previewed.current = preview;
  // The document in view is the last one. Those before it led to it.
  const documents: PreviewSource[] = [];
  for (let source = preview; source; source = source.from)
    documents.unshift(source);
  // Counts the files that Preview was asked to show.
  const asked = useRef(0);
  // The file that Preview reads, once it takes long enough to wonder about,
  // and the document that has the link to it.
  const [opening, setOpening] = useState<{
    name: string;
    from?: PreviewSource;
  }>();
  const [settings, setSettings] = useState(false);
  const [keys, setKeys] = useState(loadKeymap);
  useEffect(() => {
    const update = (event: StorageEvent) => {
      if (event.key === storageKey || event.key === null) setKeys(loadKeymap());
    };
    window.addEventListener("storage", update);
    return () => window.removeEventListener("storage", update);
  }, []);
  const [metadataMissing, setMetadataMissing] = useState(false);
  const [projects, setProjects] = useState<ProjectsV1>({
    projects: [],
    bindings: [],
  });

  const selected = useRef<HTMLButtonElement>(null);
  // The row in view stays in sight when the sidebar gets shorter.
  const watchRows = useCallback((nav: HTMLElement | null) => {
    if (!nav) return;
    let height = nav.clientHeight;
    const sized = new ResizeObserver(() => {
      if (height === nav.clientHeight) return;
      height = nav.clientHeight;
      selected.current?.scrollIntoView({ block: "nearest" });
    });
    sized.observe(nav);
    return () => sized.disconnect();
  }, []);
  const [footer, setFooter] = useState<HTMLDivElement | null>(null);
  const [layouts, setLayouts] = useState<Record<number, Tree>>({});
  // The pane of a tab that hides the other panes of its tab.
  const [zoomed, setZoomed] = useState<number[]>([]);
  const [menu, setMenu] = useState<MenuPosition>();
  const [closing, setClosing] = useState<{
    ids: number[];
    tab?: string;
    pane?: string;
    /** The panes of the tabs that run a program, when several tabs close. */
    running?: number[];
  }>();
  const [pasting, setPasting] = useState<{
    lines: string;
    answer: (paste: boolean) => void;
  }>();
  const askPaste = (lines: string) =>
    new Promise<boolean>((answer) => setPasting({ lines, answer }));
  // The panes that had the keyboard, the latest last.
  const recent = useRef<number[]>([]);
  // The pane of a tab that had the keyboard last. The runtime knows it for
  // a tab that this page has not shown yet, as after a relaunch.
  const lastOf = (ids: number[]) =>
    [...(native?.used ?? []), ...recent.current]
      .reverse()
      .find((id) => ids.includes(id));
  const active = catalog?.active;
  const zoom = active !== undefined && zoomed.includes(active);
  const hide = (pane: number) =>
    setZoomed((old) => (old.includes(pane) ? old : [...old, pane]));
  const rawGroups = useMemo(() => {
    if (native)
      return native.groups.map((tree) => {
        const ids = leaves(tree);
        return {
          id: ids[0],
          ended: ids.every(
            (id) => native.sessions.find((s) => s.id === id)?.ended,
          ),
          tree,
          ids,
        };
      });
    const assigned = new Set(Object.values(layouts).flatMap(leaves));
    return (catalog?.sessions ?? [])
      .filter((s) => layouts[s.id] !== undefined || !assigned.has(s.id))
      .map((s) => {
        const tree = layouts[s.id] ?? s.id;
        return { ...s, tree, ids: leaves(tree) };
      });
  }, [native, catalog, layouts]);
  const bindings = new Map(projects.bindings.map((b) => [b.id, b]));
  // The project and the folder of the pane in use.
  const at = bindings.get(active!);
  const here = projects.projects.find((p) => p.id === at?.project);
  // The tabs of no project come first, and then those of each project, folder
  // by folder. The strip and the keys take the same order, and so does
  // `beside` in registry.rs.
  const tabsIn = (project?: number, folder?: number) =>
    rawGroups.filter((g) => {
      const binding = bindings.get(g.id);
      return binding?.project === project && binding?.folder === folder;
    });
  const scratch = tabsIn();
  const sections = projects.projects.map((project) => ({
    project,
    folders: project.folders.map((path, folder) => ({
      path,
      ...folderLabel(project.folders, folder),
      tabs: tabsIn(project.id, folder),
    })),
  }));
  const groups = [
    ...scratch,
    ...sections.flatMap(({ folders }) => folders.flatMap(({ tabs }) => tabs)),
  ];
  const group = groups.find((g) => g.ids.includes(active!));
  const inView = zoom ? [active] : (group?.ids ?? []);
  const atWork = new Set(
    catalog?.sessions.filter((s) => s.working && !s.ended).map((s) => s.id),
  );
  const done = new Set(
    catalog?.sessions.filter((s) => s.done && !s.ended).map((s) => s.id),
  );
  const order = groups.flatMap((g) => g.ids);
  const finished = order.filter((id) => id !== active && done.has(id));
  // A pane without the keyboard that needs attention, as the runtime reports
  // it, and a bell in any pane while this window was behind another app.
  const [rang, setRang] = useState<ReadonlySet<number>>(new Set());
  const away = useRef(!document.hasFocus());
  useEffect(() => {
    const leave = () => void (away.current = true);
    const back = () => {
      away.current = false;
      setRang((current) => (current.size ? new Set() : current));
    };
    window.addEventListener("blur", leave);
    window.addEventListener("focus", back);
    return () => {
      window.removeEventListener("blur", leave);
      window.removeEventListener("focus", back);
    };
  }, []);
  useTaskAttention(manager);
  const attention = () => {
    if (away.current) void manager.attention?.().catch(() => undefined);
  };
  const ring = (id: number) => {
    if (!away.current) return;
    setRang((current) => new Set(current).add(id));
    attention();
  };
  const bellOf = (id: number) =>
    catalog?.sessions.find((s) => s.id === id && !s.ended)?.bell;
  const waiting = order.filter((id) => id !== active && bellOf(id));
  // The panes of a list that have a bell, the most urgent reason first.
  const urgent = (ids: number[]) =>
    urgency.flatMap((why) => ids.filter((id) => bellOf(id) === why));
  // From a pane that waits itself, the next one is the one after it, so that a
  // person who gives no answer reaches them all. Or else it is the most urgent
  // one, and of those the one in view.
  const ranked = urgent(order);
  const nextWaiting = (
    bellOf(active!)
      ? [...ranked.slice(ranked.indexOf(active!) + 1), ...ranked]
      : urgent([
          ...order.filter((id) => inView.includes(id)),
          ...order.slice(order.indexOf(active!) + 1),
          ...order,
        ])
  ).find((id) => id !== active);
  // A pane that needs attention says that alone.
  const onlyDone = finished.filter((id) => !waiting.includes(id));
  const nextDone = onlyDone[0];
  // An agent can start to wait while the footer says that none does.
  useLayoutEffect(() => {
    if (nextWaiting || nextDone)
      setSaid((old) => (Object.values(noneWaits).includes(old) ? "" : old));
  }, [nextWaiting, nextDone]);
  const bells = [...new Set([...waiting, ...rang])];
  // The panes with a bell for each reason, the most urgent reason first.
  const reasons = urgency.map((why) => ({
    why,
    panes: bells.filter((id) => (bellOf(id) ?? "rang") === why),
  }));
  // A pane in view asks for attention itself, in `ring`.
  const heard = waiting.filter((id) => !inView.includes(id)).join();
  // A tab counts one time. In the tab in view, each pane counts.
  const count = (ids: number[]) =>
    groups
      .flatMap((g) => (g === group ? g.ids.map((id) => [id]) : [g.ids]))
      .filter((panes) => panes.some((id) => ids.includes(id))).length;
  // A screen reader hears a sign one time, with the names that the tabs had
  // then. A program can change its title each second.
  const told = useRef<Record<string, { ids: string; names: string }>>({});
  useEffect(() => {
    if (heard) attention();
    // Only a change of the panes with a bell asks again.
  }, [heard]);
  // The folder of a project that a tab is in.
  const placeOf = (id: number) => {
    const binding = bindings.get(id);
    return binding && binding.project + "/" + binding.folder;
  };
  const compatible = (id: number) => placeOf(id) === placeOf(active!);
  // Why the menu of a pane leaves out some tabs, or has none.
  const moveNote = () => {
    const others = groups.filter((g) => g !== group);
    const fit = others.filter((g) => compatible(g.id));
    if (fit.length === others.length) return;
    return (
      "This pane can move only to tabs " +
      (placeOf(active!) ? "in the same folder" : "outside a project")
    );
  };
  const views = useMemo(
    () =>
      new Map<
        number,
        {
          client: ReturnType<SessionManager["client"]>;
          selection: React.RefObject<(() => string) | null>;
          menu: React.RefObject<MenuActions | null>;
          turn: React.RefObject<ReadTurn | null>;
          screen: React.RefObject<((all?: boolean) => ScreenText) | null>;
          focus: React.RefObject<(() => void) | null>;
          typing: React.RefObject<Typing | null>;
          host: HTMLElement;
        }
      >(),
    [manager],
  );
  const readTerminalTurn = useCallback(
    (id: number) => (agent: boolean) =>
      views.get(id)?.turn.current?.(agent) ?? {},
    [views],
  );
  const view = (id: number) => {
    let item = views.get(id);
    if (!item) {
      item = {
        client: manager.client(id),
        selection: createRef<() => string>(),
        menu: createRef<MenuActions>(),
        turn: createRef<ReadTurn>(),
        screen: createRef<(all?: boolean) => ScreenText>(),
        focus: createRef<() => void>(),
        typing: createRef<Typing>(),
        host: Object.assign(document.createElement("div"), {
          className: "pane-host",
        }),
      };
      views.set(id, item);
    }
    return item;
  };
  const usage = useUsage(manager.usage);
  const update = useUpdate(manager.update);
  const focus = () => {
    if (!active) return;
    document
      .querySelector('[data-focused="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    view(active).focus.current?.();
  };

  useEffect(() => {
    let disposed = false;
    void manager
      .list()
      .then(async (initial) => {
        const metadata = await manager.projects?.().catch(() => undefined);
        if (disposed) return;
        if (metadata) setProjects(metadata);
        else if (manager.projects) {
          setMetadataMissing(true);
          setError(refreshError);
        }
        setExpanded(
          navigation === "sidebar" &&
            ("groups" in initial ? initial.groups : initial.sessions).length >
              1,
        );
        setCatalog(initial);
        void refreshTitles();
      })
      .catch(() => {
        if (!disposed)
          setError(
            "Could not load your terminals. Quit Canopy and open it again.",
          );
      });
    return () => {
      disposed = true;
    };
  }, [manager]);

  // Hidden terminals have no renderer. Refresh only their list metadata.
  const lookNow = useRef(async () => {});
  useEffect(() => {
    if (switching || !catalog) return;
    let disposed = false;
    let timer: number;
    const look = async () => {
      try {
        await writes.current;
        if (disposed || busy.current) return;
        const start = version.current;
        const update = await manager.list();
        const metadata = await manager.projects?.().catch(() => undefined);
        if (!disposed) void refreshTitles();
        if (!disposed && start === version.current && manager.projects) {
          setMetadataMissing(!metadata);
          if (!metadata) setError(refreshError);
        }
        if (!disposed && start === version.current && metadata) {
          setError((current) => (current === refreshError ? "" : current));
          setProjects((previous) =>
            JSON.stringify(previous) === JSON.stringify(metadata)
              ? previous
              : metadata,
          );
        }
        if (
          !disposed &&
          start === version.current &&
          JSON.stringify(update) !== JSON.stringify(catalog)
        ) {
          // The previous view may have closed while the runtime was spawning. A
          // tab that a task opens behind this one changes nothing here.
          if (
            update.sessions.length > catalog.sessions.length &&
            update.active !== catalog.active
          ) {
            reveal();
            setMenu(undefined);
          }
          setCatalog((current) => (current === catalog ? update : current));
        }
      } catch {
        // A transient failure shouldn't interrupt the foreground shell.
      }
    };
    const refresh = async () => {
      await look();
      if (!disposed) timer = window.setTimeout(refresh, 1000);
    };
    lookNow.current = look;
    timer = window.setTimeout(refresh, 1000);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [manager, switching, catalog]);

  useLayoutEffect(() => {
    if (active && footer && !switching && native) {
      void manager
        .ready?.(active)
        .catch(() =>
          setError(
            "Could not give the keyboard to this window. Click it, then type.",
          ),
        );
    }
  }, [active, footer, switching, manager, native?.window]);

  // No menu, dialog or board is open.
  const uncovered =
    !menu &&
    !closing &&
    !pasting &&
    !renaming &&
    !projectDialog &&
    !help &&
    !preview &&
    !settings &&
    (!board || board.hidden);
  // The terminal has the keyboard.
  const calm = uncovered && !switching;
  const state = useRef({ calm, focus, keys });
  state.current = { calm, focus, keys };
  useEffect(() => {
    // A press on an empty part of the window takes the keyboard from the
    // terminal and gives it to nothing, and so does a press that shuts a
    // menu. The terminal takes it back, so that no typing is lost.
    const back = () =>
      setTimeout(() => {
        const { calm, focus } = state.current;
        if (calm && document.activeElement === document.body) focus();
      });
    document.addEventListener("pointerdown", back, true);
    return () => document.removeEventListener("pointerdown", back, true);
  }, []);

  // A pane that goes without a word takes its divider with it, and the
  // divider can have the keyboard. The terminal takes it then. The Find
  // field of another pane keeps it. A tab in the list can go in the same way.
  useLayoutEffect(() => {
    if (calm && document.activeElement === document.body) focus();
  }, [group?.ids.length, groups.map((g) => g.id).join()]);
  useLayoutEffect(() => {
    if (group && active)
      recent.current = [
        ...recent.current.filter(
          (id) =>
            id !== active && groups.some((other) => other.ids.includes(id)),
        ),
        active,
      ];
    // Zoom lasts while its pane has the keyboard or its tab is out of
    // view. It ends when another pane of the tab takes the keyboard.
    const stays = (id: number) =>
      id === active ||
      (!group?.ids.includes(id) && groups.some((g) => g.ids.includes(id)));
    if (!zoomed.every(stays)) setZoomed((old) => old.filter(stays));
    if (calm) {
      // The new project is the last one. It shows even when the tab in use
      // then goes out of view.
      (made.current
        ? [...document.querySelectorAll(".project-section")].at(-1)
        : selected.current
      )?.scrollIntoView({ block: "nearest" });
      made.current = false;
      focus();
    }
  }, [
    active,
    expanded,
    switching,
    zoom,
    footer,
    renaming,
    projectDialog,
    help,
    preview,
    settings,
    board,
    closing,
    pasting,
  ]);

  // What a person types during a change is for the pane that the change
  // gives the keyboard. A change that fails gives it to none. After a command
  // that waited, it is for the terminal that has the keyboard "here".
  const receiver = useRef<number | "here">(undefined);
  const ahead = useMemo(() => typeAhead(() => state.current.keys), []);
  useEffect(() => () => ahead.dispose(), [ahead]);

  // Show drag updates immediately. Coalesce queued resize events and send the
  // final tree before any subsequent operation that changes group membership.
  const resizeGroup = (tree: Tree) => {
    if (!group || busy.current || tree === group.tree) return;
    if (!native) {
      setLayouts((old) => ({ ...old, [group.id]: tree }));
      return;
    }
    setCatalog({
      ...native,
      groups: native.groups.map((t) => (t === group.tree ? tree : t)),
    });
    const revision = ++version.current;
    writes.current = writes.current.then(async () => {
      if (revision !== version.current) return;
      try {
        const result = await manager.apply!({ kind: "resize", tree });
        if (revision === version.current && !busy.current) setCatalog(result);
      } catch {
        if (revision === version.current) setError(failed(tried.resize));
      }
    });
  };
  const apply = async (
    action:
      | ActionV1
      | ProjectActionV1
      | { kind: "edit"; id: number; name: string; folders: string[] }
      | { kind: "delete"; id: number }
      | {
          kind: "assign";
          id: number;
          project: number | null;
          folder: number | null;
        }
      | { kind: "reorder"; id: number; step: number }
      | { kind: "reopen" },
    maximize = false,
    // A change the person did not ask for, in a tab that is not in view:
    // it leaves the pane in use as it is.
    quiet = false,
  ): Promise<boolean> => {
    if (!manager.apply) return false;
    // A quiet change takes one round trip. What the person asks for in that
    // time waits for it, and is not lost.
    while (!quiet && background.current) {
      receiver.current = undefined;
      setSwitching(true);
      await background.current;
    }
    if (busy.current) return false;
    busy.current = true;
    let settle = () => {};
    // A shell can take a moment to start, and the keyboard waits for it.
    const slow =
      !quiet && ["create", "open", "reopen"].includes(action.kind)
        ? setTimeout(
            () =>
              setSaid(
                starting[action.kind === "create" && action.target ? 1 : 0],
              ),
            500,
          )
        : undefined;
    if (quiet)
      background.current = new Promise<void>((done) => (settle = done));
    else {
      receiver.current = undefined;
      setSwitching(true);
      setError("");
      setSaid("");
      setMenu(undefined);
    }
    try {
      await writes.current;
      if (action.kind === "move" && hasPendingInput(view(action.id).client)) {
        setError(
          "Canopy is still sending your text to this pane. Move it again in a moment.",
        );
        return true;
      }
      version.current++;
      const reopened =
        action.kind === "reopen" ? await manager.reopen!() : undefined;
      if (action.kind === "reopen") {
        setReopenable(reopened?.[1] ?? 0);
        if (!reopened) return true;
      }
      // One Ctrl+D too many closes a tab, so that tab can come back too.
      if (
        action.kind === "close" &&
        exited.includes(action.id) &&
        groups.some((g) => g.ids.length === 1 && g.id === action.id)
      )
        await manager.remember?.(action.id).then(setReopenable, () => {});
      const next = reopened
        ? reopened[0]
        : action.kind === "reorder"
          ? await manager.reorder!(action.id, action.step)
          : action.kind === "add" || action.kind === "open"
            ? await manager.project!(action)
            : action.kind === "edit"
              ? await manager.editProject!(
                  action.id,
                  action.name,
                  action.folders,
                )
              : action.kind === "delete"
                ? await manager.deleteProject!(action.id)
                : action.kind === "assign"
                  ? await manager.assignTab!(
                      action.id,
                      action.project,
                      action.folder,
                    )
                  : await manager.apply(action as ActionV1);
      if (["add", "edit", "delete"].includes(action.kind)) {
        setProjectDialog(undefined);
        keepDraft("id" in action ? action.id : undefined);
      }
      if (action.kind === "add") {
        made.current = true;
        if (active) setExpanded(true);
        else setEmptySidebar(true);
      }
      if (action.kind !== "select" && manager.projects) {
        try {
          const fresh = await manager.projects();
          setProjects(fresh);
          setMetadataMissing(false);
          // A folder that leaves its project leaves its tabs behind.
          if (action.kind === "edit") {
            const inside = (id: number, list: typeof fresh.bindings) =>
              list.some((b) => b.id === id && b.project === action.id);
            const out = groups.filter(
              ({ id }) =>
                inside(id, projects.bindings) && !inside(id, fresh.bindings),
            ).length;
            if (out)
              setSaid(
                `Moved ${out} ${out > 1 ? "tabs" : "tab"} out of ${action.name}`,
              );
          }
        } catch {
          setMetadataMissing(true);
          setError(refreshError);
        }
      }
      if (
        action.kind === "open" ||
        action.kind === "reopen" ||
        (action.kind === "create" && !action.target) ||
        (action.kind === "move" && action.window === next.window)
      )
        reveal();
      if (maximize) hide(next.active);
      // A pane that moves to another tab shows with the panes of that tab.
      if (action.kind === "move")
        setZoomed((old) => old.filter((id) => id !== action.id));
      // A first project leaves the keyboard in the terminal that was open.
      if (
        action.kind === "add" &&
        action.folders.length &&
        !projects.projects.length
      )
        setSaid(
          `Select “${fileName(action.folders[0])}” in the list to open a tab there.`,
        );
      if (action.kind === "assign")
        setSaid(
          action.project === null
            ? "Moved out of its project"
            : "Moved to " +
                projects.projects.find((p) => p.id === action.project)?.name,
        );
      setCatalog(next);
      // The keys after "exit" were for the shell that went, not for the pane
      // that has the keyboard next.
      if (!quiet && !(action.kind === "close" && exited.includes(action.id)))
        receiver.current = next.active;
      void refreshTitles();
    } catch (reason) {
      setError(
        action.kind === "add" || action.kind === "edit"
          ? projectFailed(reason, action.name)
          : failed(
              action.kind === "create" && action.target
                ? "Could not split the pane"
                : action.kind === "select" && group?.ids.includes(action.id)
                  ? "Could not go to that pane"
                  : tried[action.kind],
              reason,
            ),
      );
    } finally {
      busy.current = false;
      clearTimeout(slow);
      setSaid((old) => (starting.includes(old) ? "" : old));
      if (quiet) {
        background.current = undefined;
        settle();
      } else setSwitching(false);
    }
    return true;
  };
  const change = async (
    id?: number,
    axis?: "x" | "y",
    target = active,
    maximize = false,
  ) => {
    if (switching) return;
    if (id === active) {
      focus();
      return;
    }
    if (native)
      return apply(
        id === undefined
          ? {
              kind: "create",
              axis: axis ?? null,
              target: axis ? (target ?? null) : null,
            }
          : { kind: "select", id },
        maximize,
      );
    if (!group || !target) return;
    receiver.current = undefined;
    setSwitching(true);
    setError("");
    try {
      const next = await (id === undefined
        ? manager.create()
        : manager.select(id));
      if (axis) {
        setLayouts((old) => ({
          ...old,
          [group.id]: split(group.tree, target, next.active, axis),
        }));
      } else if (id === undefined) reveal();
      if (maximize) hide(next.active);
      setCatalog(next);
      receiver.current = next.active;
    } catch {
      setError(
        id === undefined
          ? "Could not open terminal"
          : "Could not switch terminal",
      );
    } finally {
      setSwitching(false);
    }
  };
  // A new window starts with a shell of its own, in the folder of the pane
  // that has the keyboard. The shell opens here as a tab and moves out
  // before this window shows it, and this window keeps its place.
  const openWindow = async () => {
    if (busy.current || !manager.apply || !native) return;
    busy.current = true;
    // The keys are for the new window, which is not this one.
    receiver.current = undefined;
    setSwitching(true);
    setError("");
    setMenu(undefined);
    let next: WindowStateV1 | undefined;
    try {
      await writes.current;
      version.current++;
      next = await manager.apply({ kind: "create", target: null, axis: null });
      next = await manager.apply({
        kind: "move",
        id: next.active,
        window: 0,
        target: null,
      });
      if (
        next.active !== native.active &&
        next.sessions.some((session) => session.id === native.active)
      )
        next = await manager.apply({ kind: "select", id: native.active });
    } catch (reason) {
      setError(
        failed(
          // Its shell started before the window failed.
          next
            ? "Could not open a new window, so its terminal is a tab here"
            : "Could not open a new window",
          reason,
        ),
      );
    } finally {
      // A shell that could not move out stays here as a tab.
      if (next) setCatalog(next);
      ahead.drop();
      busy.current = false;
      setSwitching(false);
    }
  };
  // The selection of a pane, or the output of its last command, or its
  // screen, as a document.
  const showScreen = (pane: number) => {
    const screen: ScreenText = view(pane).screen.current?.() ?? {
      text: "",
      origin: "Screen",
    };
    const shown: PreviewSource = {
      ...screen,
      pane,
      // A line that comes later would move the text that the person reads.
      last:
        screen.origin === "Screen" &&
        manager.agentReplies &&
        agentDrew(screen.text)
          ? { why: "looking" }
          : undefined,
    };
    setPreview(shown);
    if (!("origin" in shown)) return;
    // The screen can hold a diagram with its long lines cut. Each one gets
    // its source back, also in a selection and in an older reply.
    const restore = (from = shown) =>
      void manager.diagramReplies?.(pane).then(
        (replies) => {
          const text = restoreDiagrams(shown.text, diagramsIn(replies));
          if (text !== shown.text && Date.now() - asked < REPLY_WAIT)
            setPreview((now) => (now === from ? { ...from, text } : now));
        },
        () => {},
      );
    const asked = Date.now();
    if (shown.origin === "Selection") return restore();
    if (shown.origin !== "Screen") return;
    const instead = (next: typeof shown) =>
      setPreview((now) => (now === shown ? next : now));
    const none = () => {
      const plain = { ...shown, last: undefined };
      instead(plain);
      restore(plain);
    };
    // An agent draws its reply without the Markdown that it wrote. Its
    // session file has the reply as written: the code in its fences and
    // the diagram as a diagram. Preview is open by now, and takes the
    // reply if it still shows this screen.
    void manager.agentReplies?.(pane).then(
      (replies) => {
        const late = Date.now() - asked >= REPLY_WAIT;
        const reply = replyOnScreen(replies, shown.text);
        if (reply && !late)
          return instead({ pane, text: reply.text, origin: "Last reply" });
        // The person asked for a reply and gets the screen: say why.
        const offered =
          reply ??
          replyAbove(replies, view(pane).screen.current?.(true).text ?? "");
        if (!offered && !(replies.length && agentDrew(shown.text)))
          return none();
        const why = reply ? "late" : offered ? "above" : "whole";
        const said: typeof shown = {
          ...shown,
          last: { why, text: offered?.text },
        };
        instead(said);
        restore(said);
      },
      () => {
        if (agentDrew(shown.text))
          instead({ ...shown, last: { why: "failed" } });
      },
    );
  };
  // Tasks can close a pane in a background tab. Find its own group
  // without switching tabs or giving the terminal the keyboard.
  const closeTerminal = (target: number) => {
    const group = groups.find((g) => g.ids.includes(target));
    if (!group || switching) return;
    // Nothing is running in an ended session, so there is nothing to confirm.
    if (catalog?.sessions.find((s) => s.id === target)?.ended)
      void apply({ kind: "close", id: target });
    // The only pane of a tab takes the tab with it.
    else
      close(
        [target],
        group.ids.length === 1 ? quoted(group) : undefined,
        // A tab of several panes has one name, so the question takes what
        // this pane reports.
        tabLabel(
          titles.find((title) => title.id === target),
          "",
        ).label,
      );
  };
  const choose = (action: PaneAction, target = active) => {
    setMenu(undefined);
    if (!group || !target || !group.ids.includes(target) || switching) {
      // The pane of an open menu can go: its shell can exit.
      if (menu) focus();
      return;
    }
    if (typeof action === "object" && "copy" in action) {
      view(target).menu.current?.copy(action.copy);
      focus();
    } else if (typeof action === "object")
      void apply({ kind: "move", id: target, ...action });
    else if (action === "find") view(target).menu.current?.find();
    else if (action === "previous-prompt")
      view(target).menu.current?.prompt(-1);
    else if (action === "next-prompt") view(target).menu.current?.prompt(1);
    else if (action === "paste") view(target).menu.current?.paste();
    else if (action === "rename") renameGroup(group);
    else if (action === "preview") showScreen(target);
    else if (action === "close") closeTerminal(target);
    else if (action === "zoom") {
      if (group.ids.length < 2) return;
      if (target !== active) {
        void change(target, undefined, active, true);
      } else if (zoom) setZoomed((old) => old.filter((id) => id !== target));
      else hide(target);
    } else void change(undefined, action === "right" ? "x" : "y", target);
  };
  const closeAll = (ids: number[]) =>
    during(async () => {
      // A tab that closes whole can come back. Each tab is kept just before
      // it closes, so that its place is the one it has among the tabs left.
      const whole = groups.filter((g) => g.ids.every((id) => ids.includes(id)));
      // Another change can start before the first close, from a key or from a
      // shell that exits. The close waits for it, so that no tab is left.
      const shut = async (id: number) => {
        if (!manager.apply) return;
        for (let tries = 0; tries < 250; tries++) {
          if (await apply({ kind: "close", id })) return;
          await new Promise((done) => setTimeout(done, 20));
        }
      };
      // Canopy keeps the last tabs of a window, and not each one of many.
      let kept = 0;
      for (const g of whole) {
        kept = (await manager.remember?.(g.ids[0]).catch(() => kept)) ?? 0;
        setReopenable(kept);
        for (const id of g.ids) await shut(id);
      }
      const rest = ids.filter((id) => !whole.some((g) => g.ids.includes(id)));
      for (const id of rest) await shut(id);
      if (!whole.length) return;
      // A close can fail, so this counts the tabs that went.
      const now = await manager.list().catch(() => undefined);
      if (!now) return;
      const left = now.sessions.map((s) => s.id);
      const gone = whole.filter((g) => !g.ids.some((id) => left.includes(id)));
      if (!gone.length) return;
      const what =
        gone.length > 1 ? `${gone.length} tabs` : `“${labelOf(gone[0]).label}”`;
      const key = shortcutLabel("group.reopen", currentPlatform(), keys);
      const way = key ? `${key} reopens` : "Right-click a tab to reopen";
      const back =
        gone.length === 1
          ? "it"
          : (kept < gone.length ? `the last ${kept}, ` : "") + "one at a time";
      setSaid(`Closed ${what}` + (kept ? `. ${way} ${back}.` : ""));
    });
  // The panes of a question can go while it is open: their shells can
  // exit. The question is then about the panes that are left.
  useEffect(() => {
    if (!closing) return;
    const left = closing.ids.filter((id) =>
      groups.some((g) => g.ids.includes(id)),
    );
    if (left.length === closing.ids.length) return;
    const tabs = groups.filter((g) => g.ids.every((id) => left.includes(id)));
    setClosing(
      left.length
        ? {
            ids: left,
            running: closing.running,
            tab:
              closing.tab === undefined
                ? undefined
                : tabs.length > 1
                  ? tabs.length + " tabs"
                  : tabs[0] && quoted(tabs[0]),
          }
        : undefined,
    );
  });
  // A shell that waits at its prompt has nothing to lose, so its pane closes
  // with no question. A shell that runs a program asks first, and so does
  // one that the app cannot read. A second request waits for the first.
  const checking = useRef<Promise<void>>(undefined);
  const close = (ids: number[], tab?: string, pane?: string) => {
    const ask = (running?: number[]) => setClosing({ ids, tab, pane, running });
    const { busy } = manager;
    if (!busy) return ask();
    if (checking.current) return;
    // Each of several tabs answers for itself, so that the question names the
    // ones that run a program.
    const tabs = groups.filter((g) => g.ids.every((id) => ids.includes(id)));
    const parts = tabs.length > 1 ? tabs.map((g) => g.ids) : [ids];
    const check = Promise.all(parts.map((part) => busy(part)))
      .then(
        (answers) => {
          const running = parts.filter((_, i) => answers[i]).flat();
          if (!running.length) void closeAll(ids);
          else ask(tabs.length > 1 ? running : undefined);
        },
        () => ask(),
      )
      .finally(() => (checking.current = undefined));
    checking.current = check;
    // What a person types now is not for a pane that closes. It waits for
    // the answer, but not for good.
    receiver.current = "here";
    void during(() =>
      Promise.race([
        check,
        new Promise<void>((over) => setTimeout(over, CHECK_WAIT)),
      ]),
    );
  };
  // A file dropped on a pane types its path there, and that pane takes the
  // keyboard. A drop anywhere else goes to the pane that has it.
  const dropped = useRef<(drop: DropV1) => void>(undefined);
  dropped.current = ({ paths, x, y }) => {
    if (
      !active ||
      !group ||
      switching ||
      menu ||
      closing ||
      pasting ||
      renaming ||
      projectDialog ||
      help ||
      preview ||
      settings ||
      (board && !board.hidden)
    )
      return;
    const under = Number(
      document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-pane]")
        ?.dataset.pane,
    );
    const target = group.ids.includes(under) ? under : active;
    view(target).typing.current?.paste(dropText(paths, currentPlatform()));
    if (target === active) focus();
    else void change(target);
  };
  useEffect(
    () => manager.drops?.((drop) => dropped.current?.(drop)),
    [manager],
  );
  // Quit in the menu bar of macOS asks here before it ends every shell. Any
  // other item waits until this window has its tabs, or shows that it has
  // none: an item that is chosen with no window open brings the window back.
  const [quitting, setQuitting] = useState(false);
  const [chosen, setChosen] = useState<string>();
  useEffect(
    () =>
      manager.menu?.((item) =>
        item === "quit" ? setQuitting(true) : setChosen(item),
      ),
    [manager],
  );
  const quit = () =>
    void manager
      .client(1)({ kind: "quit" })
      .catch(() => setError(failed("Could not quit")));
  // It can come over the page of tasks, which is at the end of the body. So it
  // goes there too, and the last open dialog is the one on top.
  const question =
    quitting &&
    createPortal(
      <QuitQuestion
        answer={(confirmed) => {
          setQuitting(false);
          if (confirmed) quit();
        }}
        lost={focus}
      />,
      document.body,
    );
  // On macOS a shell that exits while this window has it closes its pane,
  // as Close pane does. A session that had already ended when the window
  // opened stays, to say so. Windows keeps every ended pane for now: its
  // desktop checks read them.
  const watched = useRef(new Set<number>());
  const [exited, setExited] = useState<number[]>([]);
  const exit = (id: number) => {
    if (watched.current.delete(id)) setExited((ids) => [...ids, id]);
  };
  useEffect(() => {
    if (!native || currentPlatform() !== "mac") return;
    for (const session of native.sessions)
      if (session.ended) exit(session.id);
      else watched.current.add(session.id);
  }, [native]);
  useEffect(() => {
    if (switching || !exited.length) return;
    const [id] = exited;
    const done = () => setExited((ids) => ids.filter((other) => other !== id));
    if (!native?.sessions.some((session) => session.id === id)) return done();
    // A close that could not start, because another change was on its way,
    // stays in the list. This runs again when that change ends.
    // A pane that is not in use goes without a word, so that the pane in
    // use keeps its zoom and its open Find.
    void apply({ kind: "close", id }, false, id !== active).then(
      (ran) => ran && done(),
    );
  }, [exited, switching]);
  // What the shell or the program of a pane reports.
  const titleOf = (pane: number) => {
    const report = titles.find((t) => t.id === pane);
    return report?.title && atWork.has(pane)
      ? { ...report, title: withoutSpinner(report.title) }
      : report;
  };
  // The pane a group last had in focus speaks for the whole group. In a tab
  // that is not in view, a pane that needs attention comes before it.
  const reportOf = (
    g: { id: number; ids: number[] },
    pane = g.ids.find((id) => id === active) ??
      urgent(g.ids)[0] ??
      lastOf(g.ids) ??
      g.id,
  ) => titleOf(pane);
  // What tells a pane from the others of its tab, which have one name.
  const paneTitle = (pane: number) =>
    tabLabel(titleOf(pane), "Terminal " + pane).label;
  // Every pane of a named tab holds the name.
  const nameOf = (g: { ids: number[] }) =>
    titles.find((t) => t.name && g.ids.includes(t.id))?.name;
  const labelOf = (g: { id: number; ids: number[] }, pane?: number) =>
    tabLabel(reportOf(g, pane), "Terminal " + g.id, nameOf(g));
  // The folder of a project that a tab is in.
  const pathOf = (g: { id: number }) => {
    const binding = bindings.get(g.id);
    return projects.projects.find((p) => p.id === binding?.project)?.folders[
      binding!.folder
    ];
  };
  // Two tabs of one name in a list show what differs in their folders. `pane`
  // speaks for the tab in view.
  const placesOf = (list: typeof groups, pane?: number) =>
    tellApart(
      list.map((g) => {
        const from = g === group ? pane : undefined;
        return {
          label: labelOf(g, from).label,
          folder: reportOf(g, from)?.cwd ?? pathOf(g),
        };
      }),
    );
  // The footer names a tab in full, as the strip does. The tab in view says
  // which of its panes it is about.
  const tabNameOf = (pane: number) => {
    const at = groups.findIndex((g) => g.ids.includes(pane));
    if (at < 0) return "Terminal " + pane;
    const from = groups[at] === group ? pane : undefined;
    return fullName(
      labelOf(groups[at], from).label,
      placesOf(groups, from)[at],
    );
  };
  // A screen reader says the name when the keyboard comes to the pane.
  const paneNameOf = (pane: number) => {
    const ids = groups.find((g) => g.ids.includes(pane))?.ids ?? [pane];
    return (
      tabNameOf(pane) +
      (ids.length > 1 ? `, pane ${ids.indexOf(pane) + 1} of ${ids.length}` : "")
    );
  };
  // How many more need attention than the one that the footer names.
  const others = count(waiting) - 1;
  const why = nextWaiting ? bellOf(nextWaiting) : undefined;
  const waits =
    why &&
    `${bellWords[why]}: ${tabNameOf(nextWaiting!)}` +
      (others > 0
        ? `. ${others} more ${others > 1 ? "need" : "needs"} attention`
        : "");
  const tabNames = (panes: number[]) =>
    [...new Set(panes.map(tabNameOf))].join(", ");
  const tell = (sign: string, panes: number[]) => {
    const ids = panes.join();
    if (told.current[sign]?.ids !== ids)
      told.current[sign] = { ids, names: tabNames(panes) };
    return ids && sign + ": " + told.current[sign].names;
  };
  const renameGroup = (g: { id: number; ids: number[] }) =>
    setRenaming({
      // The tab is the one that still has one of these panes: its first
      // pane can close while the tab waits for its name.
      ids: g.ids,
      name: nameOf(g) ?? "",
      title: tabLabel(reportOf(g), "Terminal " + g.id).label,
      error: "",
    });
  // The name of a tab in a question, as the one of a pane is there.
  const quoted = (g: { id: number; ids: number[] }) => `“${labelOf(g).label}”`;
  const closeGroup = (id: number) => {
    const target = groups.find((g) => g.id === id);
    if (!target || switching) return;
    const live = target.ids.some(
      (pane) => !catalog?.sessions.find((s) => s.id === pane)?.ended,
    );
    if (live) close(target.ids, quoted(target));
    else void closeAll(target.ids);
  };
  // The first pane of a tab names it, and that pane can go while the menu
  // of the tab is open. The menu keeps every pane, and so finds its tab.
  const tabMenu = (id: number, x: number, y: number) =>
    setMenu({
      id,
      x,
      y,
      tab: true,
      ids: groups.find((g) => g.id === id)?.ids,
    });
  const menuTab = menu?.tab
    ? (groups.find((g) => g.id === menu.id) ??
      groups.find((g) => menu.ids?.some((pane) => g.ids.includes(pane))))
    : undefined;
  // The menu of a tab closes that tab, every other tab, or the tabs after
  // it. Several tabs close with one question.
  const chooseTab = (action: TabAction, id: number) => {
    setMenu(undefined);
    const index = groups.findIndex((g) => g.id === id);
    // The tab can go while its menu is open: its shell can exit.
    if (index < 0 || switching) return focus();
    if (action === "new") return void change();
    if (action === "reopen") return void apply({ kind: "reopen" });
    if (action === "find") return command("tabs.focus")?.();
    if (action === "rename") return renameGroup(groups[index]);
    if (typeof action === "object")
      return void apply({
        kind: "assign",
        id,
        project: action.project,
        folder: null,
      });
    const targets =
      action === "close"
        ? [groups[index]]
        : action === "others"
          ? groups.filter((g) => g.id !== id)
          : groups.slice(index + 1);
    if (targets.length === 1) return closeGroup(targets[0].id);
    const ids = targets.flatMap((g) => g.ids);
    if (!ids.length) return;
    const live = ids.some(
      (pane) => !catalog?.sessions.find((s) => s.id === pane)?.ended,
    );
    const place = (g: (typeof groups)[number]) => bindings.get(g.id)?.project;
    const wide = targets.some((g) => place(g) !== place(groups[index]));
    if (live)
      close(
        ids,
        targets.length + " tabs" + (wide ? ", also in other projects" : ""),
      );
    else void closeAll(ids);
  };
  // The Quit button, on Windows. As in the menu bar of macOS, it asks before
  // it ends work, in any window. When the app cannot tell, it asks.
  const askQuit = () => {
    const ask = () => {
      // The terminal has the keyboard again when the person stays.
      focus();
      setQuitting(true);
    };
    if (!manager.quitAsks) return ask();
    void manager.quitAsks().then((asks) => (asks ? ask() : quit()), ask);
  };
  const moveGroup = async (id: number, steps: number) => {
    for (let i = 0; i < Math.abs(steps); i++)
      await apply({ kind: "reorder", id, step: Math.sign(steps) });
  };
  // A tab can go to another project, or out of its project.
  const canAssign = !!native && !!manager.assignTab;
  const { held, row: dragRow } = useTabDrag(
    groups.map((g) => g.id),
    canAssign && !switching
      ? (id, { project = null, folder = null }) =>
          void apply({ kind: "assign", id, project, folder })
      : undefined,
    manager.reorder && !switching
      ? (id, steps) => void moveGroup(id, steps)
      : undefined,
  );
  const sessionOf = (pane: number) =>
    catalog?.sessions.find((session) => session.id === pane);
  const taskOf = (pane: number) =>
    tasks.activity.find((task) => task.terminal === pane);
  // The sidebar and the strip show the same tabs in the same words.
  const tabOf = (g: (typeof groups)[number]): Tab => {
    return {
      id: g.id,
      ...labelOf(g),
      path: pathOf(g),
      current: g === group,
      working: g.ids.some(
        (pane) => atWork.has(pane) || phaseOf(taskOf(pane)) === "running",
      ),
      done: g.ids.some((pane) => finished.includes(pane)),
      bell:
        reasons.find(({ panes }) => g.ids.some((id) => panes.includes(id)))
          ?.why ??
        g.ids.map((pane) => taskBell(taskOf(pane))).find((why) => why) ??
        false,
      ended: !!g.ended,
      panes: g.ids.length,
      section: placeOf(g.id),
    };
  };
  const tabsOf = (list: typeof groups): Tab[] => {
    const places = placesOf(list);
    return list.map((g, i) => ({ ...tabOf(g), place: places[i] }));
  };
  // A tab opens at the pane that rang, or else at the one that is done.
  const showTab = (id: number) => {
    // The tab in view stays as it is: a click on it can be the first of a
    // double-click, and its footer shows what is done.
    if (id === group?.id) return focus();
    const panes = groups.find((g) => g.id === id)?.ids ?? [id];
    void change(
      urgent(panes)[0] ??
        panes.find((pane) => finished.includes(pane)) ??
        lastOf(panes) ??
        id,
    );
  };
  const openLink =
    manager.open &&
    ((url: string) =>
      void manager.open!(url).then(
        () => setError(""),
        () => setError(failed("Could not open the link in your browser")),
      ));
  // A document or an image, read through the pane that named it. A link in
  // Preview opens it over the document that has the link.
  // It shows only if no other file was asked for, and the preview did not
  // change, before the read ends.
  const showFile = (pane: number, path: string, heading?: string) => {
    const from = previewed.current;
    const turn = ++asked.current;
    const read = async (path: string) => ({
      path,
      data: await manager.readFile!(pane, path),
    });
    setOpening(undefined);
    const slow = setTimeout(
      () =>
        asked.current === turn && setOpening({ name: fileName(path), from }),
      400,
    );
    // "@docs/plan.md" is the file of that name, or a mention of
    // "docs/plan.md".
    return read(path)
      .catch((reason) =>
        path.startsWith("@") ? read(path.slice(1)) : Promise.reject(reason),
      )
      .then(({ path, data }) => {
        if (asked.current !== turn || previewed.current !== from) return;
        const file = { path, kind: fileKind(path)!, data };
        setPreview({ pane, file, from, heading });
      })
      .finally(() => {
        clearTimeout(slow);
        if (asked.current === turn) setOpening(undefined);
      });
  };
  // A command that does not apply here returns nothing, and its keys go on
  // to the terminal.
  const command = (id: CommandId): (() => void) | undefined => {
    // The tab that closed last comes back, in an empty window too.
    if (id === "group.reopen") {
      if (!manager.reopen) return;
      if (reopenable) return () => void apply({ kind: "reopen" });
      // A person can press it to get a pane of a split back.
      return active ? () => setSaid(noneClosed) : undefined;
    }
    // Settings and the list of keys are about the whole app, so a window with
    // no terminal has them too.
    if (catalog && id === "settings.open") return () => setSettings(true);
    if (catalog && id === "help.shortcuts") return () => setHelp(true);
    if (id === "project.new")
      return native && manager.project
        ? () => showProjectDialog({ kind: "new" })
        : undefined;
    // A window with no terminal can still open one, or another window, and
    // show or hide the projects.
    if (!active || !group)
      return !native
        ? undefined
        : id === "terminal.new"
          ? () => void change()
          : id === "window.new"
            ? () => void openWindow()
            : id === "sidebar.toggle" && manager.project
              ? () => setEmptySidebar((shown) => !shown)
              : id === "tabs.focus" && manager.project
                ? () => {
                    flushSync(() => setEmptySidebar(true));
                    askForName(
                      document.querySelector(
                        ".workspace nav :is(.open-folder, .add-folder, .new-project)",
                      ),
                    );
                  }
                : undefined;
    const panes = group.ids;
    const several = !zoom && panes.length > 1;
    const cycle = <T,>(items: T[], current: T, step: number) =>
      items[(items.indexOf(current) + step + items.length) % items.length];
    const side = /^pane\.focus-(left|right|up|down)$/.exec(id)?.[1];
    if (side)
      return several
        ? () => {
            const key = "Arrow" + side[0].toUpperCase() + side.slice(1);
            const next = neighbor(active, key);
            if (next) void change(next);
          }
        : undefined;
    const index = /^group\.select-(\d)$/.exec(id)?.[1];
    if (index)
      return () => {
        const target = groups[Number(index) - 1];
        if (target) showTab(target.id);
      };
    switch (id) {
      case "terminal.preview":
        return () => showScreen(active);
      case "board.open":
        return manager.board && (() => setBoard({}));
      case "board.draft":
        return (
          manager.board &&
          (() =>
            setBoard({
              initialText: view(active).selection.current?.() ?? "",
            }))
        );
      case "terminal.new":
        return () => void change();
      case "group.close":
        return native && group && (() => closeGroup(group.id));
      case "window.new":
        return native && (() => void openWindow());
      case "sidebar.toggle":
        return toggleSidebar;
      case "tabs.focus":
        return () => {
          // A window with one tab can show no list. The sidebar is one. The
          // person did not choose it, so the choice for later stays.
          if (!expanded && !strip) flushSync(() => setExpanded(true));
          askForName(
            document.querySelector(
              '.workspace nav [aria-current="true"], .tab-strip [aria-selected="true"]',
            ),
          );
        };
      case "group.previous":
        return () => showTab(cycle(groups, group, -1).id);
      case "group.next":
        return () => showTab(cycle(groups, group, 1).id);
      case "group.select-last":
        return () => showTab(groups[groups.length - 1].id);
      // The key is taken also when nothing waits: on Windows the shell would
      // read it as Ctrl+U and delete the line that the person types. A task
      // that needs the person or has a new result is on the page of tasks. A
      // visit takes the sign of a done agent away, so the key goes on from
      // there to the tasks.
      case "pane.attention":
        return () => {
          const next = nextWaiting ?? nextDone;
          if (next) return void change(next);
          const none = () =>
            setSaid(bellOf(active) ? noneWaits.other : noneWaits.any);
          if (!manager.progress) return none();
          void manager.progress({ kind: "list" }).then(
            ({ activity }) => {
              const seen = loadSeen(activity);
              if (
                activity.some(
                  (item) => phaseOf(item) === "needs" || isNew(item, seen),
                )
              )
                setBoard({});
              else none();
            },
            () => {},
          );
        };
      case "group.move-up":
      case "group.move-down":
        return (
          manager.reorder &&
          (() => {
            // A tab moves among the tabs of its folder. At the edge it stays
            // where it is.
            const mates = groups.filter(
              (g) => placeOf(g.id) === placeOf(group.id),
            );
            const step = id === "group.move-up" ? -1 : 1;
            if (mates[mates.indexOf(group) + step])
              void apply({ kind: "reorder", id: active, step });
          })
        );
      case "pane.previous":
        return several
          ? () => void change(cycle(panes, active, -1))
          : undefined;
      case "pane.next":
        return several ? () => void change(cycle(panes, active, 1)) : undefined;
      case "pane.menu":
        return () => setMenu({ id: active, x: 8, y: innerHeight });
      case "pane.split-right":
        return () => choose("right");
      case "pane.split-down":
        return () => choose("down");
      case "pane.zoom":
        return () => choose("zoom");
      case "pane.close":
        return native && (() => choose("close"));
      case "pane.resize-left":
      case "pane.resize-right":
      case "pane.resize-up":
      case "pane.resize-down": {
        if (!several || zoom) return;
        const back = id === "pane.resize-left" || id === "pane.resize-up";
        const axis = id.endsWith("left") || id.endsWith("right") ? "x" : "y";
        return () => {
          const area = document.querySelector(".splits")?.firstElementChild;
          resizeGroup(
            nudge(
              group.tree,
              active,
              axis,
              back ? -0.05 : 0.05,
              area
                ? { width: area.clientWidth, height: area.clientHeight }
                : undefined,
            ),
          );
        };
      }
      case "pane.equalize":
        return several && !zoom
          ? () => resizeGroup(equalize(group.tree))
          : undefined;
    }
  };
  // A menu or a dialog that was open when the last shell ended must not come
  // back with the next tab.
  const empty = !!native && !active;
  useEffect(() => {
    if (!empty) return;
    setMenu(undefined);
    setClosing(undefined);
    setPasting(undefined);
    setRenaming(undefined);
    setProjectDialog(undefined);
    setHelp(false);
    setSettings(false);
    setPreview(undefined);
  }, [empty]);
  // New tab waits for Enter. It takes no focus while the close that emptied
  // the window runs, because it is disabled then.
  const firstTab = useRef<HTMLButtonElement>(null);
  const alone = empty && !switching && !projectDialog && !help && !settings;
  useEffect(() => {
    if (alone && document.activeElement === document.body)
      firstTab.current?.focus();
  }, [alone]);
  useLayoutEffect(() => {
    const navigate = (event: KeyboardEvent) => {
      if (ahead.has(event)) return;
      // The page of tasks and Preview have keys of their own, so the list
      // opens over them too.
      const covered =
        (preview || (board && !board.hidden)) &&
        matchCommand(event, currentPlatform(), keys) !== "help.shortcuts";
      if (
        quitting ||
        projectDialog ||
        help ||
        settings ||
        covered ||
        (!empty && (menu || closing || pasting || renaming))
      ) {
        // On macOS Command+W that the page does not take goes to the menu
        // bar, which closes the window. It closes what is on top here.
        if (
          currentPlatform() === "mac" &&
          matchCommand(event, "mac", keys) === "pane.close"
        ) {
          event.preventDefault();
          if (event.repeat) return;
          // The item of the menu that had the keys goes with the menu.
          if (menu) {
            setMenu(undefined);
            focus();
          }
          closeTopDialog();
        }
        return;
      }
      const id = matchCommand(event, currentPlatform(), keys);
      const run = id && command(id);
      if (!run) return;
      event.preventDefault();
      event.stopPropagation();
      // A held key repeats only where a person expects it: it keeps moving
      // a divider.
      if ((!event.repeat || id.startsWith("pane.resize-")) && !switching) run();
    };
    document.addEventListener("keydown", navigate, true);
    return () => document.removeEventListener("keydown", navigate, true);
  });
  // This one comes after the fields and menus in the dialog, which can take
  // Escape for themselves.
  useEffect(() => {
    document.addEventListener("keydown", escapeDialog);
    return () => document.removeEventListener("keydown", escapeDialog);
  }, []);

  // An item of the menu bar presses its key, so that both do the same.
  useEffect(() => {
    if (!chosen || !(active || empty)) return;
    setChosen(undefined);
    const press = pressOf(chosen as CommandId);
    if (press) (document.activeElement ?? document.body).dispatchEvent(press);
  });

  // This comes after the listener above, which a command that waited needs.
  // Each such command is pressed again on its own render, so that it finds
  // the window as the one before it left it.
  const [, rerender] = useState({});
  // A command that waited is about to be pressed. A render that comes before
  // the press leaves what waits behind the command alone.
  const pressing = useRef(false);
  useLayoutEffect(() => {
    if (pressing.current) return;
    if (switching) {
      if (uncovered) ahead.start();
      return;
    }
    const after = receiver.current === "here";
    // A box or Find that the last command opened has the keyboard now.
    const came = after
      ? uncovered && document.activeElement instanceof HTMLTextAreaElement
      : !!active && active === receiver.current;
    // The first tab of an empty window shows one render later.
    if (came && !footer) return;
    // Find that the last command opened takes the text for its field.
    const field = document.activeElement;
    const found =
      after &&
      field instanceof HTMLInputElement &&
      field.closest(".terminal-find")
        ? intoField(field)
        : undefined;
    const press = ahead.finish((came && view(active!).typing.current) || found);
    if (!press) return;
    receiver.current = "here";
    // A close was for the pane that exited, or for one that did not come.
    const id = matchCommand(press, currentPlatform(), keys);
    const runs = after || came || (id !== "pane.close" && id !== "group.close");
    // The press and its render start after this render ended, or React takes
    // a long row of commands for a loop and stops it. They still come before
    // the next key can.
    pressing.current = true;
    queueMicrotask(() =>
      flushSync(() => {
        pressing.current = false;
        if (runs)
          (document.activeElement ?? document.body).dispatchEvent(press);
        // The next one runs, unless this one started a change of its own.
        rerender({});
      }),
    );
  });

  // The terminal has the keyboard again after the press.
  const copyElsewhere = elsewhere && error === openElsewhere(elsewhere) && (
    <span className="copy-elsewhere" onClick={focus}>
      <CopyButton label="Copy path" text={elsewhere} />
    </span>
  );
  const recovery = notice && (
    <span role="alert" className="recovery">
      <span title={notice}>{notice}</span>
      {notice.startsWith("Workspace save failed") && manager.discard && (
        <button
          onClick={() =>
            void manager.discard!().catch(() =>
              setError(failed("Could not quit")),
            )
          }
        >
          Quit without saving
        </button>
      )}
    </span>
  );
  const terminalRow = (tab: Tab) => {
    const { id } = tab;
    const label = fullName(tab.label, tab.place);
    return (
      <div
        key={id}
        className="terminal-row"
        data-held={held?.id === id || undefined}
        data-slot={
          held?.slot?.beside === id
            ? held.slot.after
              ? "after"
              : "before"
            : undefined
        }
      >
        <button
          ref={id === group?.id ? selected : null}
          {...dragRow(id, label, {
            project: bindings.get(id)?.project,
            folder: bindings.get(id)?.folder,
          })}
          aria-current={id === group?.id ? "true" : undefined}
          data-tab={id}
          data-ended={tab.ended || undefined}
          aria-keyshortcuts="Control+Shift+PageUp Control+Shift+PageDown"
          title={tabHint(tab)}
          aria-label={label}
          aria-description={tabDescription(tab)}
          disabled={switching}
          onClick={() => showTab(id)}
          // A row does what a tab does: a middle click closes
          // it, a double-click asks for its name, and a
          // right-click or the menu key opens its menu.
          onMouseDown={keepMiddlePress}
          onAuxClick={(event) => {
            if (event.button === 1 && native) closeGroup(id);
          }}
          onDoubleClick={() => {
            const target = groups.find((g) => g.id === id);
            if (manager.rename && target) renameGroup(target);
          }}
          onContextMenu={(event) => {
            if (!native || event.shiftKey) return;
            event.preventDefault();
            tabMenu(id, event.clientX, event.clientY);
          }}
          onKeyDown={(event) => {
            if (
              !native ||
              !(
                event.key === "ContextMenu" ||
                (event.key === "F10" && event.shiftKey)
              )
            )
              return;
            event.preventDefault();
            const box = event.currentTarget.getBoundingClientRect();
            tabMenu(id, box.right, box.top);
          }}
        >
          {/* The sign has a place of its own, so no name moves. */}
          <span className="tab-sign">
            <TabSign {...tab} />
          </span>
          <TabName name={tab.label} place={tab.place} />
          <TabPanes {...tab} />
        </button>
        {native && (
          <button
            className="close-terminal"
            aria-label={"Close " + label}
            title="Close tab"
            tabIndex={-1}
            disabled={switching}
            onClick={() => closeGroup(id)}
          >
            <svg aria-hidden="true" viewBox="0 0 16 16">
              <path d="m4.5 4.5 7 7m0-7-7 7" />
            </svg>
          </button>
        )}
      </div>
    );
  };
  const over = held?.over;
  const leaveSidebar = active
    ? focus
    : () =>
        document.querySelector<HTMLElement>(".empty-window button")?.focus();
  const sidebar = (
    <>
      <nav
        ref={watchRows}
        style={{ width: terminals.width }}
        aria-label="Terminals"
        aria-keyshortcuts="Control+PageUp Control+PageDown"
        data-dragging={!!held || undefined}
        onKeyDown={(event) =>
          listKeys(
            event,
            "[data-tab], .open-folder, .add-folder, .task-row, .new-project",
            ["ArrowUp", "ArrowDown"],
            leaveSidebar,
          )
        }
      >
        {/* An empty list of tabs with no project says nothing in a window with no tab. */}
        {!empty && (
          <div
            className="project-section"
            data-project=""
            data-drop={(over && over.project === undefined) || undefined}
          >
            <h2>
              {manager.project && !metadataMissing ? "No project" : "Terminals"}
            </h2>
            {tabsOf(scratch).map(terminalRow)}
          </div>
        )}
        {sections.map(({ project, folders }) => (
          <div
            key={project.id}
            className="project-section"
            data-project={project.id}
            data-drop={
              (over?.project === project.id && over.folder === undefined) ||
              undefined
            }
          >
            <div className="project-heading">
              <h2 title={project.name}>{project.name}</h2>
              {manager.editProject && (
                <button
                  className="edit-project"
                  aria-label={"Edit project " + project.name}
                  title="Edit project"
                  aria-haspopup="dialog"
                  disabled={switching}
                  onClick={() => showProjectDialog({ kind: "edit", project })}
                >
                  <svg aria-hidden="true" viewBox="0 0 16 16">
                    <path d="m11 2.5 2.5 2.5-8 8-3.5 1 1-3.5zM9.5 4 12 6.5" />
                  </svg>
                </button>
              )}
            </div>
            {/* A project with no folder can open no tab, so its row asks for
                one, in the place where the folder goes. */}
            {folders.length === 0 && manager.editProject && (
              <button
                className="add-folder"
                aria-label={"Add a folder to " + project.name}
                aria-haspopup="dialog"
                disabled={switching}
                onClick={() => showProjectDialog({ kind: "edit", project })}
              >
                <svg aria-hidden="true" viewBox="0 0 16 16">
                  <path d="M1.5 3h5l2 2h6v8h-13z" />
                </svg>
                <span className="tab-label">Add a folder…</span>
              </button>
            )}
            {folders.map(({ path, name, parent, tabs }, folder) => (
              <div
                key={folder}
                className="project-folder"
                data-folder={folder}
                data-drop={
                  (over?.project === project.id && over.folder === folder) ||
                  undefined
                }
              >
                <div className="folder-heading" title={path}>
                  <svg aria-hidden="true" viewBox="0 0 16 16">
                    <path d="M1.5 3h5l2 2h6v8h-13z" />
                  </svg>
                  <TabName name={name} place={parent} />
                  <button
                    title={"New tab in " + fullName(name, parent)}
                    aria-label={"New tab in " + fullName(name, parent)}
                    className="open-folder"
                    disabled={switching}
                    onClick={(event) => {
                      // A double-click asks for one tab, which keeps the keyboard.
                      if (event.detail > 1) focus();
                      else
                        void apply({
                          kind: "open",
                          project: project.id,
                          folder,
                        });
                    }}
                  >
                    <svg aria-hidden="true" viewBox="0 0 16 16">
                      <path d="M8 3v10M3 8h10" />
                    </svg>
                  </button>
                </div>
                {tabsOf(tabs).map(terminalRow)}
              </div>
            ))}
            {busyRows
              .filter(
                ({ card, terminal }) =>
                  card.draft.project === project.name &&
                  !(terminal && sessionOf(terminal)),
              )
              .map((step) => (
                <TaskRow
                  key={step.card.id}
                  step={step}
                  open={() =>
                    setBoard({
                      at: { project: project.name, task: step.card.id },
                    })
                  }
                />
              ))}
          </div>
        ))}
        {manager.project && (
          <button
            className="new-project"
            disabled={switching}
            aria-haspopup="dialog"
            aria-keyshortcuts={ariaShortcut(
              "project.new",
              currentPlatform(),
              keys,
            )}
            title={`New project (${shortcutLabel("project.new", currentPlatform(), keys)})`}
            onClick={() => showProjectDialog({ kind: "new" })}
          >
            <svg aria-hidden="true" viewBox="0 0 16 16">
              <path d="M8 2v12M2 8h12" />
            </svg>
            New project…
          </button>
        )}
      </nav>
      <SideEdge {...terminals} label="Resize sidebar" leave={leaveSidebar} />
    </>
  );
  const edited =
    projectDialog?.kind === "edit" ? projectDialog.project : undefined;
  const projectQuestion =
    projectDialog?.kind === "delete" ? (
      <DeleteProject
        name={projectDialog.project.name}
        busy={switching}
        error={error}
        close={() => showProjectDialog({ ...projectDialog, kind: "edit" })}
        confirm={() =>
          void apply({ kind: "delete", id: projectDialog.project.id })
        }
      />
    ) : (
      projectDialog && (
        <ProjectDialog
          project={edited}
          draft={drafts.get(edited?.id)}
          busy={switching}
          error={error}
          clear={() => setError("")}
          choose={
            manager.chooseFolders && (() => manager.chooseFolders!(false))
          }
          listFolders={manager.listFolders}
          close={(draft) => {
            keepDraft(edited?.id, draft);
            showProjectDialog();
          }}
          save={(name, folders) =>
            void apply(
              edited
                ? { kind: "edit", id: edited.id, name, folders }
                : { kind: "add", name, folders },
            )
          }
          remove={(draft) => {
            if (!edited) return;
            keepDraft(edited.id, draft);
            showProjectDialog({ kind: "delete", project: edited });
          }}
        />
      )
    );
  // The terminals of this window, in the order of the sidebar. Each pane of a
  // split is one, because each has work of its own.
  openTerminals.current = same(
    openTerminals.current,
    groups.flatMap((g) =>
      g.ids.flatMap((id): OpenTerminal[] => {
        const session = sessionOf(id);
        if (!session || session.ended) return [];
        const report = titles.find((title) => title.id === id);
        const { label } =
          g.ids.length > 1 ? tabLabel(report, "Terminal " + id) : labelOf(g);
        const { agent, doing, working } = session;
        return [
          {
            id,
            title: label,
            project:
              projects.projects.find(
                (p) => p.id === bindings.get(g.id)?.project,
              )?.name ?? "",
            cwd: report?.cwd ?? tabOf(g).path ?? "",
            agent,
            doing,
            working: !!working,
            done: finished.includes(id),
            bell: bells.includes(id) && bellWords[bellOf(id) ?? "rang"],
          },
        ];
      }),
    ),
  );
  const tasksPage =
    board &&
    manager.board &&
    createPortal(
      <Board
        request={manager.board}
        control={manager.control}
        progress={manager.progress}
        managed={manager.managed}
        visibleBoard={!board.hidden}
        queue={manager.queue}
        taskImages={manager.taskImages}
        chooseFolders={manager.chooseFolders}
        checkFolder={manager.checkFolder}
        suggest={manager.suggest}
        listModels={manager.listModels}
        listFolders={manager.listFolders}
        projects={projects.projects}
        current={here?.name ?? ""}
        folder={at && here?.folders[at.folder]}
        at={board.at}
        terminals={openTerminals.current}
        closeTerminal={closeTerminal}
        watchTerminal={setWatching}
        readTurn={readTerminalTurn}
        showTerminal={(id) => {
          // The page goes first, so that the terminal can take the keyboard.
          flushSync(() => setBoard({ hidden: true }));
          if (id === active) focus();
          else void change(id);
        }}
        lookAtTerminals={() => lookNow.current()}
        openLink={(url) => void manager.open?.(url)}
        initialText={board.initialText}
        close={() => setBoard({ hidden: true })}
      />,
      document.body,
      // One page, also when the last tab goes or the first one comes.
      "tasks",
    );
  const appDialogs = (
    <>
      {help &&
        // After the page of tasks and Preview, which it can cover: the last
        // dialog is the one that closes first.
        createPortal(
          <ShortcutHelp
            keys={keys}
            about={preview && "Preview"}
            onChange={setKeys}
            onGuide={manager.open && (() => void manager.open!(guide))}
            onClose={() => setHelp(false)}
          />,
          document.body,
        )}
      {settings && <SettingsDialog onClose={() => setSettings(false)} />}
    </>
  );
  const platform = currentPlatform();
  const hint = (id: CommandId) => shortcutLabel(id, platform, keys);
  const aria = (id: CommandId) => ariaShortcut(id, platform, keys);
  // The footer has these with a tab and with none.
  const appButtons = (
    <>
      <button
        aria-label="Settings"
        aria-keyshortcuts={aria("settings.open")}
        title={`Settings (${hint("settings.open")})`}
        aria-haspopup="dialog"
        disabled={switching}
        onClick={() => setSettings(true)}
      >
        <svg aria-hidden="true" viewBox="0 0 16 16">
          <path d="M2 4.5h7M12 4.5h2M2 11.5h2M7 11.5h7" />
          <circle cx="10.5" cy="4.5" r="1.5" />
          <circle cx="5.5" cy="11.5" r="1.5" />
        </svg>
      </button>
      <button
        aria-label="Keyboard shortcuts"
        aria-keyshortcuts={aria("help.shortcuts")}
        title={`Keyboard shortcuts (${hint("help.shortcuts")})`}
        aria-haspopup="dialog"
        disabled={switching}
        onClick={() => setHelp(true)}
      >
        <svg aria-hidden="true" viewBox="0 0 16 16">
          <circle cx="8" cy="8" r="6" />
          <path
            d="M6.4 6.4a1.7 1.7 0 1 1 2.5 1.5c-.6.3-.9.7-.9 1.3M8 11.3h.01"
            strokeLinecap="round"
          />
        </svg>
      </button>
    </>
  );
  if (native && !active) {
    // macOS shows the key beside the name.
    const mac = platform === "mac";
    const message = (
      <div className="empty-window">
        <p>No tabs in this window</p>
        <button
          ref={firstTab}
          disabled={switching}
          aria-keyshortcuts={
            mac ? ariaShortcut("terminal.new", "mac", keys) : undefined
          }
          onClick={() => void change()}
        >
          {mac ? (
            <>
              New tab <kbd>{shortcutLabel("terminal.new", "mac", keys)}</kbd>
            </>
          ) : (
            "New tab"
          )}
        </button>
        {manager.reopen && reopenable > 0 && (
          <button
            disabled={switching}
            aria-keyshortcuts={
              mac ? ariaShortcut("group.reopen", "mac", keys) : undefined
            }
            onClick={() => void apply({ kind: "reopen" })}
          >
            Reopen closed tab
            {mac && <kbd>{shortcutLabel("group.reopen", "mac", keys)}</kbd>}
          </button>
        )}
        <button
          className="quit"
          title="Quit Canopy and end all terminals"
          onClick={askQuit}
        >
          Quit
        </button>
        {question}
        {error && <p role="alert">{error}</p>}
        {recovery}
        <UpdateNotice {...update} done={() => {}} />
      </div>
    );
    if (!manager.project)
      return (
        <>
          {message}
          {appDialogs}
        </>
      );
    return (
      <div className="workspace" data-empty>
        {emptySidebar && sidebar}
        {tasksPage}
        {projectQuestion}
        {appDialogs}
        <div className="pane-area">{message}</div>
        <div className="workspace-footer">
          <footer>{appButtons}</footer>
        </div>
      </div>
    );
  }
  if (!catalog || !active || !group)
    return error ? <p role="alert">{error}</p> : null;
  const multiple = group.ids.length > 1;
  // How many panes a zoomed one hides.
  const behind = group.ids.length - 1;
  // A pane keeps its terminal after its first time in view, until its
  // session goes away: its scroll position, selection and pictures stay
  // when the person visits another tab or zooms another pane.
  for (const id of inView) kept.add(id);
  if (watching !== undefined) kept.add(watching);
  for (const id of kept)
    if (!rawGroups.some((g) => g.ids.includes(id))) kept.delete(id);
  // The title of the window says what the row of the tab says.
  const own = bindings.get(group.id);
  const row = tabsOf(tabsIn(own?.project, own?.folder)).find(
    (tab) => tab.id === group.id,
  )!;
  const windowTitle = fullName(row.label, row.place);
  // One navigator at a time: the tab strip stands in for the sidebar.
  const strip = !expanded && (overlay || groups.length > 1);
  return (
    <div className="workspace" data-strip={strip || undefined}>
      <div
        className="activity-announcement"
        aria-live="polite"
        aria-atomic="true"
      >
        {[
          ...reasons.map(({ why, panes }) => tell(bellWords[why], panes)),
          tell("Done", onlyDone),
        ]
          .filter(Boolean)
          .join(". ")}
      </div>
      {tasksPage}{" "}
      {documents.map((source, depth) => (
        <Preview
          key={depth}
          source={source}
          readFile={
            manager.readFile && ((path) => manager.readFile!(source.pane, path))
          }
          openFile={
            manager.readFile &&
            ((path, heading) => showFile(source.pane, path, heading))
          }
          opening={opening?.from === source ? opening.name : undefined}
          onLink={openLink}
          onBack={source.from && (() => setPreview(source.from))}
          onReply={(text) =>
            setPreview({ pane: source.pane, text, origin: "Last reply" })
          }
          onClose={() => setPreview(undefined)}
        />
      ))}
      {appDialogs}
      {overlay && expanded && (
        <header className="window-title" title={windowTitle}>
          {windowTitle}
        </header>
      )}
      {strip && (
        <TabStrip
          doubleClickCreates={!overlay}
          tabs={tabsOf(groups)}
          disabled={switching}
          newHint={hint("terminal.new")}
          select={showTab}
          leave={focus}
          create={() => void change()}
          close={native ? closeGroup : undefined}
          menu={native ? (id, x, y) => tabMenu(id, x, y) : undefined}
          rename={
            manager.rename
              ? (id) => {
                  const target = groups.find((g) => g.id === id);
                  if (target && !switching) renameGroup(target);
                }
              : undefined
          }
          move={
            manager.reorder ? (id, by) => void moveGroup(id, by) : undefined
          }
        />
      )}
      {expanded && sidebar}
      {held && (
        <div
          className="dragged-tab"
          aria-hidden="true"
          style={{ translate: `${held.x + 12}px ${held.y + 8}px` }}
        >
          {held.label}
        </div>
      )}
      {projectQuestion}
      <div className="pane-area" data-multiple={multiple && !zoom}>
        {footer && (
          <Splits
            tree={zoom ? active : group.tree}
            onChange={resizeGroup}
            onResizeEnd={focus}
            renderPane={(id) => <PaneSlot host={view(id).host} />}
          />
        )}
        {footer &&
          [...kept].map((id) =>
            createPortal(
              <section
                data-pane={id}
                data-focused={id === active}
                data-waiting={waiting.includes(id) ? bellOf(id) : undefined}
                aria-label={paneNameOf(id)}
                aria-description={
                  bellOf(id)
                    ? bellWords[bellOf(id)!]
                    : onlyDone.includes(id)
                      ? "Done"
                      : undefined
                }
                onFocusCapture={(event) => {
                  if (
                    event.target instanceof HTMLTextAreaElement &&
                    id !== active
                  )
                    void change(id);
                }}
                onContextMenu={(event) => {
                  if (event.shiftKey) return;
                  event.preventDefault();
                  setMenu({
                    id,
                    x: event.clientX,
                    y: event.clientY,
                    link: view(id).menu.current?.link(),
                  });
                }}
              >
                {/* A screen reader has the name of the section. */}
                {multiple && inView.includes(id) && (
                  <span className="pane-name" aria-hidden="true">
                    {zoom ? (
                      `${behind} ${behind > 1 ? "panes" : "pane"} hidden. ${hint("pane.zoom")} restores ${behind > 1 ? "them" : "it"}.`
                    ) : (
                      <>
                        <TabSign
                          bell={bellOf(id) || false}
                          done={onlyDone.includes(id)}
                          working={atWork.has(id)}
                        />
                        <span title={paneTitle(id)}>{paneTitle(id)}</span>
                      </>
                    )}
                  </span>
                )}
                <App
                  client={view(id).client}
                  focused={id === active}
                  screenReader={
                    screenReader &&
                    !menu &&
                    !help &&
                    !preview &&
                    !settings &&
                    !projectDialog &&
                    (!board || !!board.hidden)
                  }
                  footerHost={footer}
                  switching={switching}
                  close={native && (() => void apply({ kind: "close", id }))}
                  shown={inView.includes(id) || watching === id}
                  bell={() => ring(id)}
                  askQuit={askQuit}
                  askPaste={askPaste}
                  readSelection={view(id).selection}
                  menuActions={view(id).menu}
                  readTurn={view(id).turn}
                  readScreen={view(id).screen}
                  focusTerminal={view(id).focus}
                  typing={view(id).typing}
                  keys={keys}
                  ended={() => exit(id)}
                  openLink={openLink}
                  diagramReplies={
                    manager.diagramReplies &&
                    (() => manager.diagramReplies!(id))
                  }
                  openDiagram={(text, drawn, at) => {
                    const enlarge = () =>
                      setPreview({ pane: id, text, origin: "Diagram", drawn });
                    if (at) setMenu({ id, ...at, enlarge });
                    else enlarge();
                  }}
                  openFile={
                    manager.readFile &&
                    ((path) => {
                      setError(fileKind(path) ? "" : openElsewhere(path));
                      setElsewhere(path);
                      if (fileKind(path))
                        void showFile(id, path).catch((reason) =>
                          setError(fileFailed(path, reason)),
                        );
                    })
                  }
                  openPasted={
                    manager.pastedImage && currentPlatform() === "mac"
                      ? (number) => {
                          setError("");
                          void manager.pastedImage!(id, number)
                            .then((path) => showFile(id, path))
                            .catch((reason) =>
                              setError(imageFailed(number, reason)),
                            );
                        }
                      : undefined
                  }
                  meters={
                    <UsageMeter
                      {...usage}
                      connect={manager.connectClaude}
                      done={focus}
                    />
                  }
                  controls={
                    <>
                      <button
                        aria-label="Projects"
                        aria-expanded={expanded}
                        title={
                          (expanded ? "Hide projects" : "Show projects") +
                          (hint("sidebar.toggle") &&
                            ` (${hint("sidebar.toggle")})`)
                        }
                        onClick={toggleSidebar}
                      >
                        <svg aria-hidden="true" viewBox="0 0 16 16">
                          <rect
                            x="1.5"
                            y="2.5"
                            width="13"
                            height="11"
                            rx="1.5"
                          />
                          <path d="M6 3v10" />
                        </svg>
                        <span className="footer-word">Projects</span>
                      </button>
                      <button
                        aria-label="New tab"
                        aria-keyshortcuts={aria("terminal.new")}
                        title={`New tab (${hint("terminal.new")})`}
                        disabled={switching}
                        onClick={() => void change()}
                      >
                        <svg aria-hidden="true" viewBox="0 0 16 16">
                          <path d="M8 2v12M2 8h12" />
                        </svg>
                      </button>
                      <button
                        aria-label="Pane actions"
                        disabled={switching}
                        title={`Pane actions (${hint("pane.menu")})`}
                        aria-keyshortcuts={aria("pane.menu")}
                        aria-haspopup="menu"
                        onClick={(event) => {
                          const box =
                            event.currentTarget.getBoundingClientRect();
                          setMenu({
                            id: active,
                            x: box.left,
                            y: box.top - 6,
                            above: true,
                          });
                        }}
                      >
                        <svg aria-hidden="true" viewBox="0 0 16 16">
                          <path
                            d="M3 8h.01M8 8h.01M13 8h.01"
                            strokeWidth="2.6"
                            strokeLinecap="round"
                          />
                        </svg>
                      </button>
                      {appButtons}
                      {manager.board && (
                        <TasksButton
                          activity={tasks.activity}
                          seen={tasks.seen}
                          lost={tasks.lost}
                          aria-keyshortcuts={aria("board.open")}
                          title={`Tasks (${hint("board.open")})`}
                          aria-haspopup="dialog"
                          disabled={switching}
                          onClick={() => setBoard({})}
                        />
                      )}{" "}
                      {nextWaiting && (
                        <button
                          className="tab-news bell"
                          data-why={why}
                          aria-label={waits}
                          aria-keyshortcuts={aria("pane.attention")}
                          title={`${waits} (${hint("pane.attention")})`}
                          disabled={switching}
                          onClick={() => void change(nextWaiting)}
                        >
                          <TabBell why={why!} />
                          <span>
                            {(why === "asks" || why === "failed") && (
                              <span className="why">
                                {why === "asks" ? "Waits: " : "Error: "}
                              </span>
                            )}
                            {tabNameOf(nextWaiting)}
                          </span>
                          {others > 0 && "+" + others}
                        </button>
                      )}
                      {onlyDone.length > 0 && (
                        <button
                          className="tab-news"
                          aria-label={"Done: " + tabNames(onlyDone)}
                          // The key goes to an agent that waits first.
                          aria-keyshortcuts={
                            nextWaiting ? undefined : aria("pane.attention")
                          }
                          title={
                            "Done: " +
                            tabNames(onlyDone) +
                            (nextWaiting ? "" : ` (${hint("pane.attention")})`)
                          }
                          disabled={switching}
                          onClick={() => void change(nextDone)}
                        >
                          Done ({count(onlyDone)})
                        </button>
                      )}
                      {multiple && zoom && (
                        // The pane menu and the key zoom a pane. This button
                        // says that one pane hides the others.
                        <button
                          className="zoom"
                          disabled={switching}
                          aria-label="Restore panes"
                          aria-pressed
                          aria-keyshortcuts={aria("pane.zoom")}
                          title={`Restore panes (${hint("pane.zoom")})`}
                          onClick={() => choose("zoom")}
                        >
                          <svg aria-hidden="true" viewBox="0 0 16 16">
                            <path d="M6.5 2.5v4h-4M9.5 13.5v-4h4M6.5 6.5 2 2M9.5 9.5 14 14" />
                          </svg>
                        </button>
                      )}
                      {error && !projectDialog && (
                        <Message
                          text={error}
                          over={
                            error === refreshError
                              ? undefined
                              : () => setError("")
                          }
                          back={focus}
                        >
                          {copyElsewhere}
                        </Message>
                      )}
                      {said && (
                        <Message
                          role="status"
                          text={said}
                          over={
                            starting.includes(said)
                              ? undefined
                              : () => setSaid("")
                          }
                          back={focus}
                        />
                      )}
                      {opening && !opening.from && !preview && (
                        <Message
                          role="status"
                          text={`Opening ${opening.name}…`}
                        />
                      )}
                      {recovery}
                    </>
                  }
                />
              </section>,
              view(id).host,
              String(id),
            ),
          )}
      </div>
      <UpdateNotice {...update} done={focus} />
      <div className="workspace-footer" ref={setFooter} />
      {question}
      {closing && (
        <ClosePane
          ids={closing.ids}
          tab={closing.tab}
          pane={closing.pane}
          running={groups
            .filter((g) => g.ids.some((id) => closing.running?.includes(id)))
            .map(quoted)}
          tabs={
            groups.filter((g) => g.ids.every((id) => closing.ids.includes(id)))
              .length
          }
          close={(confirmed) => {
            setClosing(undefined);
            if (confirmed) void closeAll(closing.ids);
          }}
        />
      )}
      {pasting && (
        <PasteQuestion
          lines={pasting.lines}
          answer={(paste) => {
            setPasting(undefined);
            pasting.answer(paste);
          }}
        />
      )}
      {renaming && (
        <RenameTab
          name={renaming.name}
          title={renaming.title}
          error={renaming.error}
          close={() => setRenaming(undefined)}
          rename={(name) => {
            // The tab can go while it waits for its name: its shell can exit.
            const pane = groups
              .flatMap((g) => g.ids)
              .find((id) => renaming.ids.includes(id));
            if (pane === undefined) return setRenaming(undefined);
            void manager.rename!(pane, name).then(
              () => {
                setRenaming(undefined);
                void refreshTitles();
              },
              (reason) =>
                setRenaming({
                  ...renaming,
                  error: failed("Could not rename the tab", reason),
                }),
            );
          }}
        />
      )}
      {menu?.tab && (
        <TabMenu
          keys={keys}
          position={menu}
          reopen={!!manager.reopen && reopenable > 0}
          rename={!!manager.rename}
          destinations={
            canAssign
              ? [
                  { project: null, label: "Move out of its project" },
                  ...projects.projects.map(({ id, name }) => ({
                    project: id,
                    label: `“${name}”`,
                  })),
                ].filter(
                  ({ project }) =>
                    project !==
                    (bindings.get(menuTab?.id ?? menu.id)?.project ?? null),
                )
              : []
          }
          others={groups.length > 1}
          after={groups.indexOf(menuTab!) < groups.length - 1}
          below={expanded}
          choose={(action) => chooseTab(action, menuTab?.id ?? menu.id)}
          close={(restore) => {
            setMenu(undefined);
            if (restore) focus();
          }}
        />
      )}
      {menu && !menu.tab && (
        <PaneMenu
          keys={keys}
          position={menu}
          zoom={zoom}
          several={multiple}
          selection={() => view(menu.id).selection.current?.() ?? ""}
          hasMouse={() => !!view(menu.id).menu.current?.hasMouse()}
          rename={!!manager.rename}
          destinations={
            native
              ? {
                  current: native.window,
                  groups: tabsOf(
                    groups.filter((g) => g !== group && compatible(g.id)),
                  ).map(({ id, label, place }) => ({
                    id,
                    label: fullName(label, place),
                  })),
                  windows: native.windows.filter((w) => w !== native.window),
                  note: moveNote(),
                }
              : undefined
          }
          choose={(action) => choose(action, menu.id)}
          close={(restore) => {
            setMenu(undefined);
            if (restore) focus();
          }}
        />
      )}
    </div>
  );
}
