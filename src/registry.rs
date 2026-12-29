use crate::{
    catalog::SessionInfoV1,
    launch::Launch,
    layout::{ActionV1, Tree, WindowStateV1},
    projects::{self, BindingV1, ProjectActionV1, ProjectV1, ProjectsV1},
    session::{ReplyV1, RequestV1, Session},
    storage::{self, Saved, SavedFolder, SavedName, SavedWindow},
    titles::TitleV1,
};
use anyhow::{ensure, Context, Result};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard, RwLock, TryLockError},
    time::{Duration, Instant},
};

const MAX_SESSIONS: usize = 32;
const MAX_WINDOWS: usize = 32;
/// How many closed tabs of a window can come back.
const MAX_CLOSED: usize = 10;
/// How long a new tab, a split or a reopened tab waits for the shells that
/// another request starts. A tab of 31 panes takes about 1.5 seconds on a
/// Mac, and Windows starts a shell more slowly. A start that takes longer
/// than this hangs, as one on a dead network drive does.
const START_WAIT: Duration = Duration::from_secs(if cfg!(test) { 2 } else { 15 });
/// How long Quit waits for them.
#[cfg(target_os = "macos")]
const QUIT_WAIT: Duration = Duration::from_secs(if cfg!(test) { 2 } else { 3 });

impl Tree {
    fn visit_ids(&self, visit: &mut impl FnMut(u32)) {
        match self {
            Self::Leaf(id) => visit(*id),
            Self::Branch { first, second, .. } => {
                first.visit_ids(visit);
                second.visit_ids(visit);
            }
        }
    }

    fn contains(&self, id: u32) -> bool {
        match self {
            Self::Leaf(i) => *i == id,
            Self::Branch { first, second, .. } => first.contains(id) || second.contains(id),
        }
    }

    fn leftmost(&self) -> u32 {
        match self {
            Self::Leaf(i) => *i,
            Self::Branch { first, .. } => first.leftmost(),
        }
    }

    fn rightmost(&self) -> u32 {
        match self {
            Self::Leaf(i) => *i,
            Self::Branch { second, .. } => second.rightmost(),
        }
    }

    /// The nearest pane of the other half of the split that `id` is in.
    fn beside(&self, id: u32) -> Option<u32> {
        let Self::Branch { first, second, .. } = self else {
            return None;
        };
        match (&**first, &**second) {
            (Self::Leaf(i), _) if *i == id => Some(second.leftmost()),
            (_, Self::Leaf(i)) if *i == id => Some(first.rightmost()),
            _ => first.beside(id).or_else(|| second.beside(id)),
        }
    }

    /// The same split with other panes in it.
    fn renamed(&self, ids: &BTreeMap<u32, u32>) -> Self {
        match self {
            Self::Leaf(id) => Self::Leaf(ids[id]),
            Self::Branch {
                axis,
                ratio,
                first,
                second,
            } => Self::Branch {
                axis: axis.clone(),
                ratio: *ratio,
                first: Box::new(first.renamed(ids)),
                second: Box::new(second.renamed(ids)),
            },
        }
    }

    fn split(&mut self, target: u32, id: u32, axis: &str) {
        match self {
            Self::Leaf(_) => {
                *self = Self::Branch {
                    axis: axis.into(),
                    ratio: 0.5,
                    first: Box::new(Self::Leaf(target)),
                    second: Box::new(Self::Leaf(id)),
                }
            }
            Self::Branch { first, second, .. } => if first.contains(target) {
                first
            } else {
                second
            }
            .split(target, id, axis),
        }
    }

    // Collapse only the immediate parent. Ancestors retain their geometry.
    fn remove(&mut self, id: u32) -> bool {
        match self {
            Self::Leaf(i) => *i == id,
            Self::Branch { first, second, .. } => {
                if first.remove(id) {
                    *self = (**second).clone()
                } else if second.remove(id) {
                    *self = (**first).clone()
                }
                false
            }
        }
    }

    fn accepts(&self, proposed: &Self) -> bool {
        match (self, proposed) {
            (
                Self::Branch {
                    axis,
                    first,
                    second,
                    ..
                },
                Self::Branch {
                    axis: a,
                    ratio,
                    first: f,
                    second: s,
                },
            ) => axis == a && *ratio > 0. && *ratio < 1. && first.accepts(f) && second.accepts(s),
            _ => self == proposed,
        }
    }
}

/// The project of a pane and the place of its folder in that project.
type Repository = (u32, u32);

#[derive(Default, Clone)]
struct Window {
    active: u32,
    focus_after_move: Option<u32>,
    groups: Vec<Tree>,
    // The panes that had the keyboard, the latest last.
    used: Vec<u32>,
}

impl Window {
    fn owns(&self, id: u32) -> bool {
        self.groups.iter().any(|g| g.contains(id))
    }

    fn check(&self, id: u32) -> Result<()> {
        ensure!(self.owns(id), "unknown session {id} in this window");
        Ok(())
    }

    fn add(&mut self, id: u32, target: Option<u32>, axis: &str) {
        if let Some(t) = target {
            self.groups
                .iter_mut()
                .find(|g| g.contains(t))
                .unwrap()
                .split(t, id, axis);
        } else {
            self.groups.push(Tree::Leaf(id));
        }
        self.focus(id);
    }

    fn focus(&mut self, id: u32) {
        self.used.retain(|pane| *pane != id);
        self.used.push(id);
        self.active = id;
    }

    fn tab(&self, pane: u32) -> Result<&Tree> {
        let tab = self.groups.iter().find(|tab| tab.contains(pane));
        tab.context("unknown pane")
    }

    /// The pane of this tab that had the keyboard last.
    fn last_used(&self, tab: &Tree) -> u32 {
        let last = self.used.iter().rev().find(|pane| tab.contains(**pane));
        last.copied().unwrap_or_else(|| tab.leftmost())
    }
}

struct Entry {
    // Only panes created in this process have a PTY.
    session: Option<Session>,
    // The folder from the saved file. A pane whose shell did not start gives
    // it to the next one.
    folder: Option<PathBuf>,
    // Held while the pane takes a new size, and while it moves. Take it
    // before the registry lock.
    resizing: RwLock<()>,
}

impl Entry {
    fn shutdown(&self) {
        if let Some(session) = &self.session {
            session.shutdown();
        }
    }
}

/// A tab as it was when it closed: where it was in the strip, its split,
/// and for each pane the folder of its shell and its project.
#[derive(Clone)]
struct ClosedTab {
    index: usize,
    tree: Tree,
    /// The pane that had the keyboard last.
    active: u32,
    panes: Vec<ClosedPane>,
}

#[derive(Clone)]
struct ClosedPane {
    id: u32,
    name: Option<String>,
    size: (u16, u16),
    cwd: Option<PathBuf>,
    repository: Option<Repository>,
}

#[derive(Clone)]
struct State {
    projects: Vec<ProjectV1>,
    /// The ID that the last added project got. An ID is never used again
    /// in a run, so a window with an old list cannot act on another project.
    last_project: u32,
    /// The panes that are in a project.
    repositories: BTreeMap<u32, Repository>,
    windows: BTreeMap<u32, Window>,
    last_window: u32,
    sessions: BTreeMap<u32, Arc<Entry>>,
    last_id: u32,
    // The tabs of each window that closed, oldest first. They are gone
    // when Canopy ends.
    closed: BTreeMap<u32, Vec<ClosedTab>>,
    /// The name that a person gave to the tab of a pane. Every pane of a
    /// named tab holds the name, so that the tab keeps it while one pane
    /// of it is left.
    names: BTreeMap<u32, String>,
}

impl State {
    fn bindings(&self, include: impl Fn(u32) -> bool) -> Vec<BindingV1> {
        self.repositories
            .iter()
            .filter(|(id, _)| include(**id))
            .map(|(&id, &(project, folder))| BindingV1 {
                id,
                project,
                folder,
            })
            .collect()
    }

    fn window(&self, id: u32) -> Result<&Window> {
        self.windows.get(&id).context("unknown window")
    }

    fn project_index(&self, id: u32) -> Result<usize> {
        let index = self.projects.iter().position(|p| p.id == id);
        index.context("unknown project")
    }

    /// Refuses a name that another project has, in any case of letters.
    fn check_name(&self, project: &ProjectV1) -> Result<()> {
        let key = project.name.to_lowercase();
        ensure!(
            !self
                .projects
                .iter()
                .any(|p| p.id != project.id && p.name.to_lowercase() == key),
            "project name already exists"
        );
        Ok(())
    }

    /// Takes the panes of a project, open and closed, from the old list of
    /// its folders to the new one. A pane follows its folder, and leaves the
    /// project when the new list does not have it.
    fn rebind(&mut self, project: u32, old: &[String], new: &[String]) {
        let follow = |(of, folder): Repository| {
            if of != project {
                return Some((of, folder));
            }
            let path = &old[folder as usize];
            let folder = new.iter().position(|other| other == path)?;
            Some((project, folder as u32))
        };
        self.repositories
            .retain(|_, repository| follow(*repository).map(|to| *repository = to).is_some());
        let tabs = self.closed.values_mut().flatten();
        for pane in tabs.flat_map(|tab| &mut tab.panes) {
            pane.repository = pane.repository.and_then(follow);
        }
    }

    fn insert(
        &mut self,
        window: u32,
        target: Option<u32>,
        axis: &str,
        session: Session,
        repository: Option<Repository>,
    ) -> Result<()> {
        self.window(window)?;
        if let Some(t) = target {
            self.window(window)?.check(t)?;
        }
        let id = self
            .last_id
            .checked_add(1)
            .context("session IDs exhausted")?;
        self.last_id = id;
        self.sessions.insert(
            id,
            Arc::new(Entry {
                session: Some(session),
                folder: None,
                resizing: RwLock::new(()),
            }),
        );
        if let Some(repository) = repository {
            self.repositories.insert(id, repository);
        }
        self.windows.get_mut(&window).unwrap().add(id, target, axis);
        // A pane that splits a named tab is of that tab.
        if let Some(name) = target.and_then(|t| self.names.get(&t).cloned()) {
            self.names.insert(id, name);
        }
        Ok(())
    }

    /// The tab beside this one in the strip: the one after it, or the one
    /// before it at the end. The strip shows the tabs of no project first,
    /// and then those of each project, folder by folder. This is `sections`
    /// in workspace.tsx.
    fn beside<'a>(&self, tabs: &'a [Tree], index: usize) -> Option<&'a Tree> {
        let mut strip: Vec<usize> = (0..tabs.len()).collect();
        strip.sort_by_key(|&tab| self.repositories.get(&tabs[tab].leftmost()));
        let place = strip.iter().position(|&tab| tab == index)?;
        let next = strip.get(place + 1).or(strip.get(place.wrapping_sub(1)))?;
        tabs.get(*next)
    }

    /// Takes a pane out of its window.
    fn leave(&mut self, window: u32, id: u32) {
        let local = &self.windows[&window];
        let index = local.groups.iter().position(|g| g.contains(id)).unwrap();
        // A pane of a split leaves the keyboard to the pane beside it. A
        // tab leaves it to the pane that the tab beside it used last.
        let next = local.groups[index].beside(id).or_else(|| {
            let tab = self.beside(&local.groups, index)?;
            Some(local.last_used(tab))
        });
        let local = self.windows.get_mut(&window).unwrap();
        if local.groups[index].remove(id) {
            local.groups.remove(index);
            if let Some(closed) = self.closed.get_mut(&window) {
                shift_places(closed, index, id, &self.sessions);
            }
        }
        local.used.retain(|pane| *pane != id);
        if local.active == id {
            match next {
                Some(pane) => local.focus(pane),
                None => local.active = 0,
            }
        }
    }

    fn transfer(&mut self, source: u32, id: u32, dest: u32, target: Option<u32>) -> Result<()> {
        self.window(source)?.check(id)?;
        let destination = if dest == 0 {
            ensure!(target.is_none(), "fresh window cannot have a target");
            // The saved file has a place for window 1 also when it is gone.
            let others = self.windows.keys().filter(|id| **id != 1).count();
            ensure!(others + 1 < MAX_WINDOWS, "window limit reached");
            let next = self
                .last_window
                .checked_add(1)
                .context("window IDs exhausted")?;
            self.last_window = next;
            self.windows.insert(next, Window::default());
            next
        } else {
            let window = self.window(dest)?;
            if let Some(t) = target {
                ensure!(t != id, "cannot split beside self");
                window.check(t)?;
                ensure!(
                    self.repositories.get(&id) == self.repositories.get(&t),
                    "different repository assignments"
                );
            }
            dest
        };
        // The name is of the tab. A pane that joins a tab takes the name of
        // that tab, and a pane that leaves others behind for a tab of its
        // own leaves the name with them.
        let mut left = 0;
        if let Some(group) = self.windows[&source].groups.iter().find(|g| g.contains(id)) {
            group.visit_ids(&mut |_| left += 1);
        }
        match target.map(|t| self.names.get(&t).cloned()) {
            Some(Some(name)) => {
                self.names.insert(id, name);
            }
            Some(None) => {
                self.names.remove(&id);
            }
            None if left > 1 => {
                self.names.remove(&id);
            }
            None => {}
        }
        self.leave(source, id);
        self.windows
            .get_mut(&destination)
            .unwrap()
            .add(id, target, "x");
        if source != destination {
            self.windows.get_mut(&destination).unwrap().focus_after_move = Some(id);
        }
        Ok(())
    }

    // Read grid locks only after releasing the registry lock.
    fn snapshot(mut self, window: u32) -> Result<WindowStateV1> {
        let windows = self.windows.keys().copied().collect();
        let local = self.windows.remove(&window).context("unknown window")?;
        // The pane that gets the keyboard can have read its news before.
        let typed_in = self.sessions.get(&local.active);
        if let Some(session) = typed_in.and_then(|entry| entry.session.as_ref()) {
            session.look();
        }
        let sessions = self
            .sessions
            .into_iter()
            .filter(|(id, _)| local.owns(*id))
            .map(|(id, entry)| {
                let live = entry.session.as_ref().filter(|session| !session.ended());
                (id, live.map(Session::work), entry)
            })
            .map(|(id, work, entry)| SessionInfoV1 {
                id,
                doing: work.as_ref().and_then(|work| work.doing.clone()),
                agent: work.and_then(|work| work.agent),
                ended: entry.session.as_ref().is_none_or(Session::ended),
                working: entry
                    .session
                    .as_ref()
                    .is_some_and(Session::has_working)
                    .then_some(true),
                done: entry
                    .session
                    .as_ref()
                    .is_some_and(Session::has_done)
                    .then_some(true),
                bell: entry.session.as_ref().and_then(Session::bell),
            })
            .collect();
        Ok(WindowStateV1 {
            window,
            active: local.active,
            sessions,
            groups: local.groups,
            windows,
            used: Some(local.used),
        })
    }
}

// The first size of a new shell, from the rows and columns of the pane that
// it opens beside. A split gives the shell less than half of that pane,
// because each pane has its own margin and a divider sits between the two.
// The size must not be more than the pane gets: zsh fills the width it is
// told with spaces before its first prompt, and in a narrower pane those
// spaces wrap and leave a stray mark above the prompt.
/// A folder as a prompt shows it: the home folder is `~`.
#[cfg(target_os = "macos")]
fn folder_label(dir: &std::path::Path, home: Option<&std::path::Path>) -> String {
    match home.and_then(|home| dir.strip_prefix(home).ok()) {
        Some(rest) if rest.as_os_str().is_empty() => "~".into(),
        Some(rest) => format!("~/{}", rest.display()),
        None => dir.display().to_string(),
    }
}

fn first_size((rows, cols): (u16, u16), split: Option<&str>) -> (u16, u16) {
    match split {
        Some("x") => (rows, (cols.saturating_sub(10) / 2).max(2)),
        Some(_) => ((rows.saturating_sub(2) / 2).max(2), cols),
        None => (rows, cols),
    }
}

// A project pane stays inside its project folder. The folder asked for is
// one a shell told, so it counts only by the place it really is: a path
// through `..` or through a link can start inside the project and end
// outside it.
fn inside(home: PathBuf, wanted: Option<PathBuf>) -> PathBuf {
    wanted
        .and_then(|dir| projects::directory(dir.to_str()?).ok())
        .map(PathBuf::from)
        .filter(|dir| dir.starts_with(&home))
        .unwrap_or(home)
}

/// Starts a shell in the folder it wants. When no shell can enter that
/// folder, it starts in the nearest folder around it that lets one in. A
/// project pane stays inside its project folder. Any other pane whose folder
/// is gone, or has no such folder around it, starts where a new terminal
/// does.
fn start_shell(
    launch: &Launch,
    project: Option<&Path>,
    wanted: Option<PathBuf>,
    size: (u16, u16),
) -> Result<Session> {
    let mut places: Vec<PathBuf> = vec![];
    if let Some(home) = project {
        let dir = inside(home.to_owned(), wanted);
        let around = dir.ancestors().take_while(|dir| dir.starts_with(home));
        places.extend(around.map(Path::to_owned));
    } else {
        if let Some(dir) = wanted.filter(|dir| dir.is_dir()) {
            // The root of the disk is no better place than the home folder.
            let around = dir.ancestors().skip(1).filter(|d| d.parent().is_some());
            places.push(dir.clone());
            places.extend(around.map(Path::to_owned));
        }
        places.push(launch.cwd.clone());
    }
    let mut failure = anyhow::anyhow!("no folder for the shell");
    for cwd in places {
        let shell = launch.shell.clone();
        match Session::start_sized(&Launch { shell, cwd }, size) {
            Ok(session) => return Ok(session),
            Err(error) => failure = error,
        }
    }
    Err(failure)
}

/// Keeps the places of the closed tabs right when the tab of this pane
/// leaves the strip from `index`. The place of a closed tab counts the tabs
/// before it as they were when it closed.
fn shift_places(closed: &mut [ClosedTab], index: usize, id: u32, open: &BTreeMap<u32, Arc<Entry>>) {
    let mut gone = index;
    for tab in closed.iter_mut().rev() {
        // A tab that comes back is put before the older ones come back, so
        // it still counts for them.
        if tab.panes.iter().any(|pane| pane.id == id) {
            tab.index = gone;
            return;
        }
        // A tab that is kept and did not close yet is still in the strip.
        if tab.panes.iter().any(|pane| open.contains_key(&pane.id)) {
            continue;
        }
        if tab.index <= gone {
            gone += 1;
        } else {
            tab.index -= 1;
        }
    }
}

pub struct Registry {
    state: Mutex<State>,
    launch: Mutex<Option<Launch>>,
}

impl Registry {
    #[cfg(test)]
    fn restore_with_launch(saved: &Saved, launch: Launch) -> Self {
        Self::restore(saved, launch, |_, _, _, _| None)
    }

    // Storage has already checked tree membership, IDs and bindings.
    // The saved shells ended with the last run, so each pane gets a fresh
    // one, in the folder the pane was in if a shell can still enter it. A
    // pane whose shell cannot start, such as one in a missing project
    // folder, stays ended and keeps its folder for the next launch.
    //
    // A window with no tab does not come back. With no tab in any window,
    // the first window starts with a new shell, as at the first launch.
    pub fn restore(
        saved: &Saved,
        launch: Launch,
        mut resume: impl FnMut(u32, &Launch, Option<&Path>, Option<&Path>) -> Option<Session>,
    ) -> Self {
        let mut start = |id, repository: Option<Repository>, kept: Option<PathBuf>| {
            let home = match repository {
                Some((project, folder)) => {
                    let project = saved.projects.iter().find(|p| p.id == project)?;
                    Some(project.cwd(folder).ok()?)
                }
                None => None,
            };
            resume(id, &launch, home.as_deref(), kept.as_deref())
                .or_else(|| start_shell(&launch, home.as_deref(), kept, crate::session::START).ok())
        };
        let mut windows = BTreeMap::new();
        let mut sessions = BTreeMap::new();
        let mut repositories = BTreeMap::new();
        for window in &saved.windows {
            if window.groups.is_empty() {
                continue;
            }
            let owned = |id: &u32| window.groups.iter().any(|g| g.contains(*id));
            let mut used: Vec<u32> = saved.used.iter().copied().filter(owned).collect();
            used.push(window.active);
            windows.insert(
                window.id,
                Window {
                    active: window.active,
                    groups: window.groups.clone(),
                    focus_after_move: None,
                    used,
                },
            );
            for group in &window.groups {
                group.visit_ids(&mut |id| {
                    let repository = saved
                        .bindings
                        .iter()
                        .find(|b| b.id == id)
                        .map(|b| (b.project, b.folder));
                    if let Some(repository) = repository {
                        repositories.insert(id, repository);
                    }
                    let folder = saved
                        .folders
                        .iter()
                        .find(|folder| folder.id == id)
                        .map(|folder| PathBuf::from(&folder.cwd));
                    sessions.insert(
                        id,
                        Arc::new(Entry {
                            session: start(id, repository, folder.clone()),
                            folder,
                            resizing: RwLock::new(()),
                        }),
                    );
                });
            }
        }
        let mut state = State {
            projects: saved.projects.clone(),
            last_project: saved.projects.iter().map(|p| p.id).max().unwrap_or(0),
            repositories,
            last_window: windows.keys().next_back().copied().unwrap_or(1),
            last_id: sessions.keys().next_back().copied().unwrap_or(0),
            windows,
            sessions,
            closed: BTreeMap::new(),
            names: saved
                .names
                .iter()
                .map(|name| (name.id, name.name.clone()))
                .collect(),
        };
        if state.windows.is_empty() {
            state.windows.insert(1, Window::default());
            let started = Session::start(&launch)
                .and_then(|session| state.insert(1, None, "x", session, None));
            if let Err(error) = started {
                eprintln!("Could not start a shell: {error:#}");
            }
        }
        Self {
            state: Mutex::new(state),
            launch: Mutex::new(Some(launch)),
        }
    }

    pub fn saved(&self) -> Saved {
        let state = self.state.lock().unwrap();
        // Every version of Canopy reads only a file that numbers the
        // projects 1, 2, 3 in order.
        let numbers: BTreeMap<u32, u32> = state.projects.iter().map(|p| p.id).zip(1..).collect();
        let mut projects = state.projects.clone();
        for project in &mut projects {
            project.id = numbers[&project.id];
        }
        let mut bindings = state.bindings(|_| true);
        for binding in &mut bindings {
            binding.project = numbers[&binding.project];
        }
        let mut saved = Saved {
            version: 1,
            focused: 1,
            projects,
            bindings,
            windows: state
                .windows
                .iter()
                .filter(|(_, w)| !w.groups.is_empty())
                .map(|(&id, w)| SavedWindow {
                    id,
                    active: w.active,
                    groups: w.groups.clone(),
                    bounds: None,
                })
                .collect(),
            folders: vec![],
            names: vec![],
            used: vec![],
        };
        // Every version of Canopy reads only a file that has window 1.
        if !saved.windows.iter().any(|w| w.id == 1) {
            let empty = SavedWindow {
                id: 1,
                active: 0,
                groups: vec![],
                bounds: None,
            };
            saved.windows.insert(0, empty);
        }
        for window in state.windows.values() {
            for tab in &window.groups {
                // The other tabs open at the pane that this says already.
                let last = window.last_used(tab);
                if last != tab.leftmost() && last != window.active {
                    saved.used.push(last);
                }
            }
        }
        let mut panes = vec![];
        for window in &saved.windows {
            for group in &window.groups {
                group.visit_ids(&mut |id| {
                    panes.extend(state.sessions.get(&id).cloned().map(|e| (id, e)))
                });
            }
        }
        saved.names = panes
            .iter()
            .filter_map(|(id, _)| {
                let name = state.names.get(id)?.clone();
                Some(SavedName { id: *id, name })
            })
            .collect();
        drop(state);
        // Read each shell only after releasing the registry lock. A folder
        // that the workspace file cannot hold is left out, so that it
        // cannot stop the save.
        saved.folders = panes
            .into_iter()
            .filter_map(|(id, entry)| {
                let cwd = match &entry.session {
                    Some(session) => session.cwd(),
                    None => entry.folder.clone(),
                };
                let cwd = cwd?.to_str()?.to_owned();
                storage::valid_folder(&cwd).then_some(SavedFolder { id, cwd })
            })
            .collect();
        saved
    }

    pub fn reorder(&self, window: u32, id: u32, step: i32) -> Result<WindowStateV1> {
        ensure!(matches!(step, -1 | 1), "invalid reorder direction");
        let mut state = self.state.lock().unwrap();
        let groups = &state.window(window)?.groups;
        let index = groups
            .iter()
            .position(|g| g.contains(id))
            .context("unknown pane")?;
        // The tabs of one folder are together, so a tab moves among those.
        let place = |pane: u32| state.repositories.get(&pane);
        let sibling = |&i: &usize| place(groups[i].leftmost()) == place(id);
        let other = if step < 0 {
            (0..index).rfind(sibling)
        } else {
            (index + 1..groups.len()).find(sibling)
        }
        .context("no adjacent group")?;
        state
            .windows
            .get_mut(&window)
            .unwrap()
            .groups
            .swap(index, other);
        let snapshot = state.clone();
        drop(state);
        snapshot.snapshot(window)
    }

    pub(crate) fn open(launch: Launch) -> Result<Self> {
        let mut state = State {
            projects: vec![],
            last_project: 0,
            repositories: BTreeMap::new(),
            windows: BTreeMap::from([(1, Window::default())]),
            last_window: 1,
            sessions: BTreeMap::new(),
            last_id: 0,
            closed: BTreeMap::new(),
            names: BTreeMap::new(),
        };
        state.insert(1, None, "x", Session::start(&launch)?, None)?;
        Ok(Self {
            state: Mutex::new(state),
            launch: Mutex::new(Some(launch)),
        })
    }

    /// Waits for the shells that another request starts, because shells start
    /// one at a time. Take this before the registry lock, which the request
    /// that starts them needs at its end.
    fn turn(&self, limit: Duration) -> Result<MutexGuard<'_, Option<Launch>>> {
        let asked = Instant::now();
        loop {
            match self.launch.try_lock() {
                Ok(turn) => return Ok(turn),
                Err(TryLockError::WouldBlock) if asked.elapsed() < limit => {
                    std::thread::sleep(Duration::from_millis(10));
                }
                Err(TryLockError::WouldBlock) => anyhow::bail!("session launch busy"),
                Err(TryLockError::Poisoned(_)) => anyhow::bail!("session launch failed"),
            }
        }
    }

    /// Include hidden panes. Process queries must not hold the registry lock.
    #[cfg(target_os = "macos")]
    pub fn has_work(&self) -> bool {
        let entries: Vec<_> = self
            .state
            .lock()
            .unwrap()
            .sessions
            .values()
            .cloned()
            .collect();
        entries
            .iter()
            .filter_map(|entry| entry.session.as_ref())
            .any(Session::keeps_awake)
    }

    /// How many panes wait for a person, in all windows.
    #[cfg(target_os = "macos")]
    pub fn waiting(&self) -> usize {
        let state = self.state.lock().unwrap();
        let sessions = state.sessions.values();
        sessions
            .filter_map(|entry| entry.session.as_ref())
            .filter(|session| session.bell().is_some())
            .count()
    }

    fn entry(&self, window: u32, id: u32) -> Result<Arc<Entry>> {
        let state = self.state.lock().unwrap();
        state.window(window)?.check(id)?;
        Ok(state.sessions[&id].clone())
    }

    pub fn route(&self, window: u32, id: u32, request: RequestV1) -> Result<ReplyV1> {
        let entry = self.entry(window, id)?;
        // A move of the pane waits for the end of this resize. A move that
        // came first can have given the pane to another window.
        let _sizing = if matches!(request, RequestV1::Resize { .. }) {
            let sizing = entry.resizing.read().unwrap();
            self.state.lock().unwrap().window(window)?.check(id)?;
            Some(sizing)
        } else {
            None
        };
        let reads = matches!(request, RequestV1::Read { .. });
        let reply = match (&entry.session, request) {
            (Some(session), request) => session.handle(request)?,
            (None, RequestV1::Read { .. }) => ReplyV1::Ended,
            (None, _) => anyhow::bail!("session ended"),
        };
        // Work that ends is news in each pane without the keyboard, also when
        // that pane is in view.
        let state = self.state.lock().unwrap();
        let typed_in = state.window(window).is_ok_and(|w| w.active == id);
        drop(state);
        if let Some(session) = entry.session.as_ref().filter(|_| reads && typed_in) {
            session.look();
        }
        Ok(reply)
    }

    pub(crate) fn output_watch(
        &self,
        window: u32,
        id: u32,
    ) -> Result<Option<Arc<crate::session::OutputWatch>>> {
        Ok({
            let state = self.state.lock().unwrap();
            state.window(window)?.check(id)?;
            let session = state.sessions[&id].session.as_ref();
            session.map(Session::output_watch)
        })
    }

    pub fn windows(&self) -> Vec<u32> {
        self.state.lock().unwrap().windows.keys().copied().collect()
    }

    /// The windows that open at a launch or at a press of the Dock icon. A
    /// window with no tab opens only when no window has one.
    pub fn to_show(&self) -> Vec<u32> {
        let state = self.state.lock().unwrap();
        let open = state.windows.iter().filter(|(_, w)| !w.groups.is_empty());
        let with_tabs: Vec<u32> = open.map(|(&id, _)| id).collect();
        if with_tabs.is_empty() {
            return state.windows.keys().copied().collect();
        }
        with_tabs
    }

    pub fn destroyed(&self, id: u32) {
        let mut state = self.state.lock().unwrap();
        // The last window stays, so that there is one to open again.
        if state.windows.len() > 1 && state.windows.get(&id).is_some_and(|w| w.groups.is_empty()) {
            state.windows.remove(&id);
        }
        // The page that counted the closed tabs of this window is gone.
        state.closed.remove(&id);
    }

    pub fn accept_focus(&self, window: u32, id: u32) -> bool {
        let mut state = self.state.lock().unwrap();
        let Some(local) = state.windows.get_mut(&window) else {
            return false;
        };
        if local.active == id && local.focus_after_move == Some(id) {
            local.focus_after_move = None;
            return true;
        }
        false
    }

    pub fn list(&self, window: u32) -> Result<WindowStateV1> {
        let state = self.state.lock().unwrap().clone();
        state.snapshot(window)
    }

    pub fn apply(&self, window: u32, action: ActionV1) -> Result<WindowStateV1> {
        self.apply_scoped(window, action, None)
    }

    /// Opens a tab that runs a program, behind the tab in use. It goes to a
    /// window that has a tab of the same project, or else to the first one.
    #[cfg(target_os = "macos")]
    pub fn open_program(
        &self,
        window: Option<u32>,
        project: &str,
        cwd: &Path,
        name: &str,
        program: &crate::launch::Program,
    ) -> Result<u32> {
        let turn = self.turn(START_WAIT)?;
        let settings = turn.as_ref().context("Canopy is closing")?;
        let ensure_room = |state: &State| {
            ensure!(
                state.sessions.len() < MAX_SESSIONS,
                "{MAX_SESSIONS} terminals are open. Close one, and run the task again"
            );
            Ok(())
        };
        ensure_room(&self.state.lock().unwrap())?;
        let session = Session::start_program(
            &Launch {
                shell: settings.shell.clone(),
                cwd: cwd.to_owned(),
            },
            program,
        )?;
        let mut state = self.state.lock().unwrap();
        let repository = state
            .projects
            .iter()
            .find(|p| p.name == project && p.folders.iter().any(|f| cwd.starts_with(f)))
            .and_then(|p| Some((p.id, p.clone().place(None, Some(cwd)).ok()?)));
        let near = |window: &Window| {
            repository.is_some_and(|(project, _)| {
                state
                    .repositories
                    .iter()
                    .any(|(pane, (of, _))| *of == project && window.owns(*pane))
            })
        };
        let all = &state.windows;
        let window = window
            .filter(|window| all.contains_key(window))
            .or_else(|| all.iter().find(|(_, w)| near(w)).map(|(id, _)| *id))
            .or_else(|| all.keys().next().copied())
            .context("No window is open")?;
        let (active, used) = {
            let window = &state.windows[&window];
            (window.active, window.used.clone())
        };
        state.insert(window, None, "x", session, repository)?;
        let id = state.last_id;
        let local = state.windows.get_mut(&window).unwrap();
        if active != 0 {
            // The person keeps the tab that they use.
            local.active = active;
            local.used = [vec![id], used].concat();
        }
        drop(state);
        // A name that a tab cannot have leaves the title of the program.
        let _ = self.rename(window, id, name);
        Ok(id)
    }

    #[cfg(target_os = "macos")]
    fn session<T>(&self, id: u32, look: impl FnOnce(&Session) -> T) -> Option<T> {
        let entry = self.state.lock().unwrap().sessions.get(&id)?.clone();
        entry.session.as_ref().filter(|s| !s.ended()).map(look)
    }

    #[cfg(target_os = "macos")]
    pub fn owns(&self, window: u32, pane: u32) -> bool {
        self.state
            .lock()
            .unwrap()
            .windows
            .get(&window)
            .is_some_and(|w| w.owns(pane))
    }

    /// What a live terminal of any window does.
    #[cfg(target_os = "macos")]
    pub fn work(&self, id: u32) -> Option<crate::session::Work> {
        self.session(id, Session::work)
    }

    /// The terminal of a task, also when its shell ended.
    #[cfg(target_os = "macos")]
    pub fn of_task<T>(&self, id: u32, look: impl FnOnce(&Session) -> T) -> Option<T> {
        let entry = self.state.lock().unwrap().sessions.get(&id)?.clone();
        entry.session.as_ref().map(look)
    }

    /// The tab of this pane is the one in use in its window.
    #[cfg(target_os = "macos")]
    pub fn in_use(&self, id: u32) -> bool {
        let state = self.state.lock().unwrap();
        let mut windows = state.windows.values();
        windows.any(|w| w.tab(id).is_ok_and(|tab| tab.contains(w.active)))
    }

    /// The program of a task reads each key itself, as for a question.
    #[cfg(target_os = "macos")]
    pub fn takes_keys(&self, id: u32) -> bool {
        self.session(id, |session| !session.has_working()) == Some(true)
    }

    /// Shows this pane in its window.
    #[cfg(target_os = "macos")]
    pub fn show(&self, id: u32) {
        let mut state = self.state.lock().unwrap();
        if let Some(window) = state.windows.values_mut().find(|w| w.owns(id)) {
            window.focus(id);
        }
    }

    /// Whether a program runs in the shell of a live terminal.
    #[cfg(target_os = "macos")]
    pub fn runs(&self, id: u32) -> bool {
        self.session(id, Session::busy) == Some(true)
    }

    #[cfg(target_os = "macos")]
    pub fn screen(&self, id: u32) -> Option<(String, Option<PathBuf>)> {
        self.session(id, |session| (session.screen(), session.cwd()))
    }

    #[cfg(target_os = "macos")]
    pub fn press(&self, id: u32, keys: &str) {
        let data = keys.to_owned();
        self.session(id, |session| session.handle(RequestV1::Input { data }));
    }

    /// Ends what runs in a terminal. Its tab stays.
    #[cfg(target_os = "macos")]
    pub fn end(&self, id: u32) {
        self.session(id, Session::shutdown);
    }

    /// Closes the tab of a program that rests.
    #[cfg(target_os = "macos")]
    pub fn close(&self, id: u32) -> Result<()> {
        let window = {
            let state = self.state.lock().unwrap();
            let owner = state.windows.iter().find(|(_, w)| w.owns(id));
            owner.map(|(window, _)| *window)
        };
        if let Some(window) = window {
            self.apply(window, ActionV1::Close { id })?;
        }
        Ok(())
    }

    /// Gives the tab of this pane a name, which it shows in place of the
    /// title of its program. An empty name takes the name away.
    pub fn rename(&self, window: u32, id: u32, name: &str) -> Result<()> {
        let name: String = name.chars().filter(|c| !c.is_control()).collect();
        let name: String = name.trim().chars().take(storage::NAME_LIMIT).collect();
        // A cut can end on a joiner, which then joins nothing. A space can
        // stand before it, so both go together.
        let name = name.trim_end_matches(|c: char| c == '\u{200d}' || c.is_whitespace());
        // A name of marks that do not show would leave the tab blank.
        let hidden = |c: char| {
            c.is_whitespace()
                || matches!(
                    c,
                    '\u{ad}' | '\u{180e}' | '\u{200b}'..='\u{200f}' | '\u{2060}'..='\u{2064}' | '\u{feff}'
                )
        };
        let name = if name.chars().all(hidden) { "" } else { name };
        // A name that the saved file refuses would stop every later save.
        ensure!(
            name.is_empty() || storage::valid_name(name),
            "tab name is not valid"
        );
        let mut state = self.state.lock().unwrap();
        let groups = &state.window(window)?.groups;
        let group = groups
            .iter()
            .find(|g| g.contains(id))
            .context("unknown pane")?;
        let mut panes = vec![];
        group.visit_ids(&mut |id| panes.push(id));
        for pane in panes {
            if name.is_empty() {
                state.names.remove(&pane);
            } else {
                state.names.insert(pane, name.to_owned());
            }
        }
        Ok(())
    }

    /// Keeps the tab of this pane as it is now, for `reopen`. The window
    /// calls this before it closes the panes of the tab. Returns how many
    /// tabs of the window can come back.
    pub fn remember(&self, window: u32, id: u32) -> Result<u32> {
        let (index, tree, active, entries) = {
            let state = self.state.lock().unwrap();
            let local = state.window(window)?;
            let groups = &local.groups;
            let index = groups
                .iter()
                .position(|g| g.contains(id))
                .context("unknown pane")?;
            let mut entries = vec![];
            groups[index].visit_ids(&mut |id| entries.push((id, state.sessions.get(&id).cloned())));
            let active = local.last_used(&groups[index]);
            (index, groups[index].clone(), active, entries)
        };
        // Read the sessions only after releasing the registry lock.
        let panes: Vec<_> = entries
            .into_iter()
            .map(|(id, entry)| {
                let session = entry.as_ref().and_then(|e| e.session.as_ref());
                ClosedPane {
                    id,
                    name: None,
                    size: session.map_or(crate::session::START, Session::size),
                    // The folder of a shell that exited is not known on macOS
                    // when the shell never reported it.
                    cwd: session.map(|s| s.cwd().unwrap_or_else(|| s.started().to_owned())),
                    repository: None,
                }
            })
            .collect();
        let mut state = self.state.lock().unwrap();
        let panes: Vec<_> = panes
            .into_iter()
            .map(|pane| ClosedPane {
                name: state.names.get(&pane.id).cloned(),
                repository: state.repositories.get(&pane.id).copied(),
                ..pane
            })
            .collect();
        let open: Vec<u32> = state.windows.keys().copied().collect();
        state.closed.retain(|window, _| open.contains(window));
        let closed = state.closed.entry(window).or_default();
        // A pane closes one time. An older copy of it is of a close that
        // did not happen, and it must not come back as a second tab.
        closed.retain(|tab| {
            !tab.panes
                .iter()
                .any(|old| panes.iter().any(|pane| pane.id == old.id))
        });
        closed.push(ClosedTab {
            index,
            tree,
            active,
            panes,
        });
        if closed.len() > MAX_CLOSED {
            closed.remove(0);
        }
        Ok(closed.len() as u32)
    }

    /// Opens the tab that closed last in this window again: the same split
    /// in the same place, with a new shell in each pane that starts in the
    /// folder the old shell was in. Returns the window and how many more
    /// tabs can come back, or nothing when no tab can.
    pub fn reopen(&self, window: u32) -> Result<Option<(WindowStateV1, u32)>> {
        let launch = self.turn(START_WAIT)?;
        let settings = launch.as_ref().context("runtime shutting down")?;
        let mut state = self.state.lock().unwrap();
        state.window(window)?;
        let tab = loop {
            let Some(tab) = state.closed.get_mut(&window).and_then(Vec::pop) else {
                return Ok(None);
            };
            // A tab that stayed open after all is not a closed tab.
            if !tab
                .panes
                .iter()
                .any(|pane| state.sessions.contains_key(&pane.id))
            {
                break tab;
            }
        };
        let opened = self.open_closed(state, settings, window, &tab);
        if opened.is_err() {
            // The tab can still come back once the cause is gone.
            let mut state = self.state.lock().unwrap();
            state.closed.entry(window).or_default().push(tab);
        }
        opened.map(Some)
    }

    fn open_closed(
        &self,
        state: std::sync::MutexGuard<State>,
        settings: &Launch,
        window: u32,
        tab: &ClosedTab,
    ) -> Result<(WindowStateV1, u32)> {
        ensure!(
            state.sessions.len() + tab.panes.len() <= MAX_SESSIONS,
            "session limit reached ({MAX_SESSIONS})"
        );
        // The panes of a tab are all of one project, or of none.
        let binding = tab.panes.first().and_then(|pane| pane.repository);
        let project =
            binding.and_then(|(id, _)| state.projects.iter().find(|p| p.id == id).cloned());
        drop(state);
        // Read the folders and start the shells only after releasing the
        // registry lock. Each shell starts at the size its pane had, so that
        // its first prompt fits the pane.
        let start = |home: Option<&Path>| -> Result<Vec<Session>> {
            let panes = tab.panes.iter();
            panes
                .map(|pane| start_shell(settings, home, pane.cwd.clone(), pane.size))
                .collect()
        };
        // A tab of a project whose folder is gone, or lets no shell in,
        // comes back as plain terminals.
        let in_project = binding.zip(project).and_then(|(binding, project)| {
            let home = project.cwd(binding.1).ok()?;
            Some((binding, start(Some(&home)).ok()?))
        });
        let (repository, sessions) = match in_project {
            Some((binding, sessions)) => (Some(binding), sessions),
            None => (None, start(None)?),
        };
        let mut state = self.state.lock().unwrap();
        if state.window(window).is_err() {
            sessions.iter().for_each(Session::shutdown);
            anyhow::bail!("unknown window");
        }
        let mut ids = BTreeMap::new();
        for (pane, session) in tab.panes.iter().zip(sessions) {
            let id = state
                .last_id
                .checked_add(1)
                .context("session IDs exhausted")?;
            state.last_id = id;
            state.sessions.insert(
                id,
                Arc::new(Entry {
                    session: Some(session),
                    folder: None,
                    resizing: RwLock::new(()),
                }),
            );
            if let Some(repository) = repository {
                state.repositories.insert(id, repository);
            }
            if let Some(name) = &pane.name {
                state.names.insert(id, name.clone());
            }
            ids.insert(pane.id, id);
        }
        let tree = tab.tree.renamed(&ids);
        let local = state.windows.get_mut(&window).unwrap();
        local.focus(ids[&tab.active]);
        let index = tab.index.min(local.groups.len());
        local.groups.insert(index, tree);
        let left = state.closed.get(&window).map_or(0, Vec::len) as u32;
        let snapshot = state.clone();
        drop(state);
        Ok((snapshot.snapshot(window)?, left))
    }

    /// Titles of this window's sessions that report one.
    /// The folder a pane of this window is in, if it is known.
    pub fn folder(&self, window: u32, id: u32) -> Result<Option<std::path::PathBuf>> {
        let entry = {
            let state = self.state.lock().unwrap();
            ensure!(state.window(window)?.owns(id), "pane is not in this window");
            state.sessions.get(&id).cloned()
        };
        // Read the session only after releasing the registry lock.
        Ok(entry.and_then(|entry| entry.session.as_ref()?.cwd()))
    }

    /// Resolve a marker only in the live program of this pane.
    #[cfg(target_os = "macos")]
    pub fn pasted_image(
        &self,
        window: u32,
        id: u32,
        number: u32,
        profile: &Path,
    ) -> Result<PathBuf> {
        let entry = {
            let state = self.state.lock().unwrap();
            ensure!(state.window(window)?.owns(id), "pane is not in this window");
            state.sessions.get(&id).cloned()
        };
        // Read the session only after releasing the registry lock.
        let session = entry
            .as_ref()
            .and_then(|entry| entry.session.as_ref())
            .context("no program runs in this pane")?;
        let group = session
            .foreground()
            .context("no program runs in this pane")?;
        if crate::codex_images::is_codex(group) {
            return session
                .codex_paste(group, number)
                .context("Codex image not found")?
                .find(&std::env::temp_dir());
        }
        let sources = crate::usage::Sources::from_env(profile).context("no home folder")?;
        crate::claude_images::find(
            &sources.claude,
            &crate::claude_images::folder(),
            group,
            number,
        )
    }

    /// True when one of these sessions of the window can lose work if it
    /// ends now.
    pub fn busy(&self, window: u32, ids: &[u32]) -> Result<bool> {
        let sessions: Vec<_> = {
            let state = self.state.lock().unwrap();
            let local = state.window(window)?;
            ids.iter()
                .map(|id| local.check(*id).map(|()| state.sessions.get(id).cloned()))
                .collect::<Result<_>>()?
        };
        // Read the sessions only after releasing the registry lock.
        Ok(sessions
            .into_iter()
            .flatten()
            .any(|entry| entry.session.as_ref().is_some_and(|s| s.busy())))
    }

    pub fn titles(&self, window: u32) -> Result<Vec<TitleV1>> {
        let sessions: Vec<_> = {
            let state = self.state.lock().unwrap();
            let local = state.window(window)?;
            state
                .sessions
                .iter()
                .filter(|(id, _)| local.owns(**id))
                .map(|(id, entry)| (*id, entry.clone(), state.names.get(id).cloned()))
                .collect()
        };
        // Read grid locks only after releasing the registry lock.
        Ok(sessions
            .into_iter()
            .filter_map(|(id, entry, name)| {
                // A pane whose shell ended keeps the name of its tab.
                let Some(session) = entry.session.as_ref() else {
                    return name.map(|name| TitleV1 {
                        id,
                        title: None,
                        cwd: None,
                        name: Some(name),
                    });
                };
                let (title, cwd) = session.title();
                // A shell that reports no folder still has one on macOS, so
                // its tab can show the folder and not a number.
                #[cfg(target_os = "macos")]
                let cwd = session
                    .cwd()
                    .map(|dir| folder_label(&dir, std::env::home_dir().as_deref()))
                    .or(cwd);
                (title.is_some() || cwd.is_some() || name.is_some()).then_some(TitleV1 {
                    id,
                    title,
                    cwd,
                    name,
                })
            })
            .collect())
    }

    pub fn projects(&self, window: u32) -> Result<ProjectsV1> {
        let state = self.state.lock().unwrap();
        let local = state.window(window)?;
        let bindings = state.bindings(|id| local.owns(id));
        Ok(ProjectsV1 {
            projects: state.projects.clone(),
            bindings,
        })
    }

    pub fn project(&self, window: u32, action: ProjectActionV1) -> Result<WindowStateV1> {
        match action {
            ProjectActionV1::Add { name, folders } => {
                // Resolve paths off the registry lock. Assign an ID only after
                // validating the complete request and rechecking uniqueness.
                let mut project = projects::validate(0, name, folders, &[])?;
                let mut state = self.state.lock().unwrap();
                state.window(window)?;
                ensure!(state.projects.len() < 64, "project limit reached");
                state.check_name(&project)?;
                state.last_project = state
                    .last_project
                    .checked_add(1)
                    .context("project IDs exhausted")?;
                project.id = state.last_project;
                state.projects.push(project);
                drop(state);
                self.list(window)
            }
            ProjectActionV1::Open { project, folder } => self.apply_scoped(
                window,
                ActionV1::Create {
                    target: None,
                    axis: None,
                },
                Some((project, folder)),
            ),
        }
    }

    /// Changes the name and folders of a project, which keeps its place in
    /// the list. No shell ends: see `rebind` for the panes.
    pub fn edit_project(
        &self,
        window: u32,
        id: u32,
        name: String,
        folders: Vec<String>,
    ) -> Result<WindowStateV1> {
        let known = {
            let state = self.state.lock().unwrap();
            state.window(window)?;
            state.projects[state.project_index(id)?].folders.clone()
        };
        // Resolve paths off both locks: a folder on a network can be slow, and
        // new tabs wait for the turn.
        let project = projects::validate(id, name, folders, &known)?;
        // A shell start holds this turn from the time it reads a project
        // until its pane is in, so no pane arrives with an old folder index.
        let _turn = self.turn(START_WAIT)?;
        let mut state = self.state.lock().unwrap();
        state.window(window)?;
        state.check_name(&project)?;
        let index = state.project_index(id)?;
        // Another window can have changed the folders since they were read.
        let old = std::mem::take(&mut state.projects[index].folders);
        state.rebind(id, &old, &project.folders);
        state.projects[index] = project;
        drop(state);
        self.list(window)
    }

    /// Takes a project off the list. Its terminals keep running in no
    /// project, and its folders stay on the disk.
    pub fn delete_project(&self, window: u32, id: u32) -> Result<WindowStateV1> {
        // As for an edit: no shell of the project may be on its way.
        let _turn = self.turn(START_WAIT)?;
        let mut state = self.state.lock().unwrap();
        state.window(window)?;
        let index = state.project_index(id)?;
        let project = state.projects.remove(index);
        state.rebind(id, &project.folders, &[]);
        drop(state);
        self.list(window)
    }

    /// Puts the tab of this pane in a project, or in none. Its shells run on
    /// where they are. With no folder named, the tab gets the folder of the
    /// project that its shell is in, or else the first one. A project with no
    /// folder gets the one that the shell is in.
    pub fn assign(
        &self,
        window: u32,
        id: u32,
        to: Option<(u32, Option<u32>)>,
    ) -> Result<WindowStateV1> {
        // As for an edit: a split that is on its way would join the tab with
        // the project that the tab had.
        let _turn = self.turn(START_WAIT)?;
        let entry = {
            let state = self.state.lock().unwrap();
            let local = state.window(window)?;
            let pane = local.last_used(local.tab(id)?);
            state.sessions.get(&pane).cloned()
        };
        // Read the session only after releasing the registry lock.
        let cwd = entry
            .and_then(|entry| match &entry.session {
                // A shell on Windows can keep its folder to itself. It is
                // then most likely where it started.
                Some(session) => session.cwd().or_else(|| Some(session.started().into())),
                None => entry.folder.clone(),
            })
            .and_then(|dir| projects::directory(dir.to_str()?).ok())
            .map(PathBuf::from);
        let mut state = self.state.lock().unwrap();
        // Every pane of a tab has the same project and folder. A tab that is
        // gone by now must not leave its folder in the project.
        let mut panes = vec![];
        state
            .window(window)?
            .tab(id)?
            .visit_ids(&mut |pane| panes.push(pane));
        let repository = match to {
            Some((project, folder)) => {
                let index = state.project_index(project)?;
                let place = state.projects[index].place(folder, cwd.as_deref())?;
                Some((project, place))
            }
            None => None,
        };
        for pane in panes {
            match repository {
                Some(repository) => state.repositories.insert(pane, repository),
                None => state.repositories.remove(&pane),
            };
        }
        drop(state);
        self.list(window)
    }

    fn apply_scoped(
        &self,
        window: u32,
        action: ActionV1,
        requested: Option<(u32, u32)>,
    ) -> Result<WindowStateV1> {
        let launch = match action {
            ActionV1::Create { .. } => Some(self.turn(START_WAIT)?),
            _ => None,
        };
        // A size from the old window must not land after one from the new
        // window, so a move waits for a resize of its pane. It does not hold
        // the registry lock then. A read or a write of the pane can go on.
        let moving = match action {
            ActionV1::Move { id, .. } => Some(self.entry(window, id)?),
            _ => None,
        };
        let _settled = moving.as_ref().map(|entry| entry.resizing.write().unwrap());
        let mut state = self.state.lock().unwrap();
        let local = state.window(window)?;
        let mut removed = None;
        match action {
            ActionV1::Create { target, axis } => {
                ensure!(
                    matches!(
                        (target, axis.as_deref()),
                        (None, None) | (Some(_), Some("x" | "y"))
                    ),
                    "invalid split"
                );
                if let Some(t) = target {
                    local.check(t)?;
                }
                ensure!(
                    state.sessions.len() < MAX_SESSIONS,
                    "session limit reached ({MAX_SESSIONS})"
                );
                let settings = launch
                    .as_deref()
                    .and_then(Option::as_ref)
                    .context("runtime shutting down")?;
                // A split and a new tab are in the project of the pane that
                // they come from.
                let source = target.unwrap_or(local.active);
                let repository = requested.or_else(|| state.repositories.get(&source).copied());
                let project = repository
                    .map(|(id, folder)| {
                        state
                            .projects
                            .iter()
                            .find(|p| p.id == id)
                            .cloned()
                            .map(|p| (p, folder))
                            .context("unknown project")
                    })
                    .transpose()?;
                let beside = state.sessions.get(&source).cloned();
                // They also start in the folder that its shell is in.
                let neighbour = beside.clone().filter(|_| requested.is_none());
                drop(state);
                // Read the session only after releasing the registry lock.
                let inherited = neighbour.and_then(|entry| entry.session.as_ref()?.cwd());
                let size = beside
                    .and_then(|entry| Some(entry.session.as_ref()?.size()))
                    .map_or(crate::session::START, |size| {
                        first_size(size, target.and(axis.as_deref()))
                    });
                let in_project = project.map(|(project, folder)| {
                    let home = project.cwd(folder)?;
                    start_shell(settings, Some(&home), inherited.clone(), size)
                });
                let (repository, session) = match in_project {
                    Some(Ok(session)) => (repository, session),
                    // A split, or a folder that the person chose, has to be
                    // in the project. A new tab opens all the same when the
                    // folder is gone.
                    Some(Err(error)) if target.is_some() || requested.is_some() => {
                        return Err(error)
                    }
                    _ => (None, start_shell(settings, None, inherited, size)?),
                };
                // The target can be gone by now. The insert checks it again.
                state = self.state.lock().unwrap();
                state.insert(
                    window,
                    target,
                    axis.as_deref().unwrap_or("x"),
                    session,
                    repository,
                )?;
            }
            ActionV1::Select { id } => {
                local.check(id)?;
                state.windows.get_mut(&window).unwrap().focus(id);
            }
            ActionV1::Move {
                id,
                window: dest,
                target,
            } => state.transfer(window, id, dest, target)?,
            ActionV1::Close { id } => {
                local.check(id)?;
                state.leave(window, id);
                removed = state.sessions.remove(&id);
                state.names.remove(&id);
                state.repositories.remove(&id);
            }
            ActionV1::Resize { tree } => {
                let current = state
                    .windows
                    .get_mut(&window)
                    .unwrap()
                    .groups
                    .iter_mut()
                    .find(|g| g.accepts(&tree))
                    .context("invalid split layout")?;
                *current = tree;
            }
        }
        let snapshot = state.clone();
        drop(state);
        if let Some(entry) = removed {
            entry.shutdown();
        }
        snapshot.snapshot(window)
    }

    #[cfg(target_os = "macos")]
    pub fn shutdown(&self) {
        // Quit does not wait for a shell start that hangs. The process ends
        // after this, so that start can open nothing a person would see.
        if let Ok(mut launch) = self.turn(QUIT_WAIT) {
            launch.take();
        }
        let sessions = self.state.lock().unwrap().sessions.clone();
        for entry in sessions.values() {
            entry.shutdown();
        }
    }
}

#[cfg(all(test, target_os = "macos"))]
mod workspace_tests;

#[cfg(test)]
mod project_tests;

// One window with a tab for each pane, and no shell that runs.
#[cfg(test)]
pub(crate) fn plain_workspace(panes: &[u32]) -> Registry {
    let saved = Saved {
        version: 1,
        focused: 1,
        windows: vec![SavedWindow {
            id: 1,
            active: panes[0],
            groups: panes.iter().map(|&id| Tree::Leaf(id)).collect(),
            bounds: None,
        }],
        projects: vec![],
        bindings: vec![],
        folders: vec![],
        names: vec![],
        used: vec![],
    };
    Registry::restore_with_launch(
        &saved,
        Launch {
            shell: Default::default(),
            cwd: Default::default(),
        },
    )
}

#[cfg(test)]
fn restored_workspace() -> Registry {
    let saved = Saved {
        version: 1,
        focused: 7,
        windows: vec![
            SavedWindow {
                id: 1,
                active: 12,
                groups: vec![
                    Tree::Leaf(4),
                    Tree::Leaf(2),
                    Tree::Branch {
                        axis: "y".into(),
                        ratio: 0.37,
                        first: Box::new(Tree::Leaf(6)),
                        second: Box::new(Tree::Leaf(12)),
                    },
                    Tree::Leaf(9),
                ],
                bounds: None,
            },
            SavedWindow {
                id: 7,
                active: 8,
                groups: vec![Tree::Leaf(8)],
                bounds: None,
            },
        ],
        projects: vec![ProjectV1 {
            id: 1,
            name: "Demo".into(),
            folders: vec!["missing-a".into(), "missing-b".into()],
        }],
        bindings: [4, 6, 12, 8]
            .into_iter()
            .map(|id| BindingV1 {
                id,
                project: 1,
                folder: u32::from(id == 4),
            })
            .collect(),
        folders: vec![],
        names: vec![],
        used: vec![],
    };
    Registry::restore_with_launch(
        &saved,
        Launch {
            shell: Default::default(),
            cwd: Default::default(),
        },
    )
}

#[test]
fn retiring_secondary_window_on_restart() -> Result<()> {
    let registry = restored_workspace();
    registry.apply(7, ActionV1::Close { id: 8 })?;
    assert_eq!(registry.saved().windows.len(), 1);
    Ok(())
}

#[test]
fn restore_starts_fresh_shells_in_saved_layout() -> Result<()> {
    let saved = Saved {
        version: 1,
        focused: 1,
        windows: vec![SavedWindow {
            id: 1,
            active: 5,
            groups: vec![
                Tree::Branch {
                    axis: "x".into(),
                    ratio: 0.5,
                    first: Box::new(Tree::Leaf(3)),
                    second: Box::new(Tree::Leaf(5)),
                },
                Tree::Leaf(9),
            ],
            bounds: None,
        }],
        projects: vec![ProjectV1 {
            id: 1,
            name: "Gone".into(),
            folders: vec!["missing".into()],
        }],
        bindings: vec![BindingV1 {
            id: 9,
            project: 1,
            folder: 0,
        }],
        folders: vec![],
        names: vec![],
        used: vec![],
    };
    #[cfg(windows)]
    let shell =
        std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join(r"System32\cmd.exe");
    #[cfg(not(windows))]
    let shell = std::path::PathBuf::from("/bin/sh");
    let registry = Registry::restore_with_launch(
        &saved,
        Launch {
            shell,
            cwd: std::env::temp_dir(),
        },
    );
    let state = registry.list(1)?;
    assert_eq!(state.active, 5);
    assert_eq!(state.groups, saved.windows[0].groups);
    // Scratch panes run again. The pane in the missing folder stays ended.
    let ended: Vec<_> = state.sessions.iter().map(|s| (s.id, s.ended)).collect();
    assert_eq!(ended, [(3, false), (5, false), (9, true)]);
    for id in [3, 5] {
        assert!(matches!(
            registry.route(1, id, RequestV1::Read { after: None })?,
            ReplyV1::Frame { .. }
        ));
        registry.route(1, id, RequestV1::Resize { rows: 20, cols: 70 })?;
    }
    assert!(matches!(
        registry.route(1, 9, RequestV1::Read { after: None })?,
        ReplyV1::Ended
    ));
    // New panes continue after the highest saved ID.
    let next = registry.apply(
        1,
        ActionV1::Create {
            target: None,
            axis: None,
        },
    )?;
    assert_eq!(next.active, 10);
    Ok(())
}

// This launch has no shell, so every pane stays ended.
#[test]
fn restore_preserves_ended_panes_and_window_ownership() -> Result<()> {
    let registry = restored_workspace();
    assert!(registry.output_watch(1, 12)?.is_none());
    assert!(registry.output_watch(7, 12).is_err());
    assert!(registry.output_watch(1, 99).is_err());
    for (window, active, count) in [(1, 12, 5), (7, 8, 1)] {
        let local = registry.list(window)?;
        assert_eq!(local.active, active);
        assert_eq!(local.sessions.len(), count);
        for session in local.sessions {
            assert!(session.ended);
            assert!(matches!(
                registry.route(window, session.id, RequestV1::Read { after: None })?,
                ReplyV1::Ended
            ));
        }
    }
    for request in [
        RequestV1::Input {
            data: "echo".into(),
        },
        RequestV1::Resize { rows: 24, cols: 80 },
    ] {
        assert!(registry.route(1, 12, request).is_err());
    }
    assert!(registry
        .route(7, 12, RequestV1::Read { after: None })
        .is_err());
    assert_eq!(registry.state.lock().unwrap().last_id, 12);
    registry.apply(
        1,
        ActionV1::Move {
            id: 12,
            window: 0,
            target: None,
        },
    )?;
    assert_eq!(registry.windows(), [1, 7, 8]);
    assert!(registry.output_watch(1, 12).is_err());
    assert!(registry.output_watch(8, 12)?.is_none());
    assert_eq!(registry.projects(8)?.bindings[0].id, 12);
    assert!(registry
        .apply(8, ActionV1::Close { id: 12 })?
        .sessions
        .is_empty());
    assert_eq!(registry.saved().bindings.len(), 3);
    Ok(())
}

#[test]
fn reorder_swaps_whole_groups_within_one_folder() -> Result<()> {
    let registry = restored_workspace();
    // Tab 4 is in the other folder of the project of tab 12.
    assert!(registry.reorder(1, 12, -1).is_err());
    registry.assign(1, 4, Some((1, Some(0))))?;
    let mut expected = registry.list(1)?.groups;
    for (id, step) in [(4, -1), (12, 1), (2, -1), (8, 1), (4, 0), (4, 2)] {
        assert!(registry.reorder(1, id, step).is_err());
    }
    expected.swap(0, 2);
    assert_eq!(registry.reorder(1, 12, -1)?.groups, expected);
    expected.swap(1, 3);
    assert_eq!(registry.reorder(1, 2, 1)?.groups, expected);
    let saved = registry.saved();
    assert_eq!(saved.windows[0].groups, expected);
    assert_eq!(saved.windows[0].active, 12);
    assert_eq!(saved.windows[1].groups, [Tree::Leaf(8)]);
    assert_eq!(saved.projects[0].name, "Demo");
    assert_eq!(
        saved
            .bindings
            .iter()
            .map(|b| (b.id, b.project, b.folder))
            .collect::<Vec<_>>(),
        [(4, 1, 0), (6, 1, 0), (8, 1, 0), (12, 1, 0)]
    );
    Ok(())
}

#[cfg(test)]
#[test]
fn a_tab_keeps_the_name_a_person_gives_it() -> Result<()> {
    #[cfg(windows)]
    let shell =
        std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join(r"System32\cmd.exe");
    #[cfg(not(windows))]
    let shell = std::path::PathBuf::from("/bin/sh");
    let launch = || Launch {
        shell: shell.clone(),
        cwd: std::env::temp_dir(),
    };
    let registry = Registry::open(launch())?;
    let name = |id: u32| -> Result<Option<String>> {
        Ok(registry
            .titles(1)?
            .into_iter()
            .find(|title| title.id == id)
            .and_then(|title| title.name))
    };
    assert_eq!(name(1)?, None);
    // The name is one line of at most sixty characters.
    registry.rename(1, 1, "  api\treview\n ")?;
    assert_eq!(name(1)?.as_deref(), Some("apireview"));
    registry.rename(1, 1, &"é".repeat(80))?;
    assert_eq!(name(1)?.map(|n| n.chars().count()), Some(60));
    registry.rename(1, 1, "review")?;
    // A pane that splits the tab is of the named tab, and the tab keeps
    // its name when its first pane closes.
    registry.apply(
        1,
        ActionV1::Create {
            target: Some(1),
            axis: Some("x".into()),
        },
    )?;
    assert_eq!(name(2)?.as_deref(), Some("review"));
    registry.apply(1, ActionV1::Close { id: 1 })?;
    assert_eq!(name(2)?.as_deref(), Some("review"));
    // A new tab has no name, and a name goes to every pane of its tab.
    registry.apply(
        1,
        ActionV1::Create {
            target: None,
            axis: None,
        },
    )?;
    assert_eq!(name(3)?, None);
    registry.apply(
        1,
        ActionV1::Create {
            target: Some(3),
            axis: Some("y".into()),
        },
    )?;
    registry.rename(1, 4, "logs")?;
    assert_eq!(
        [name(2)?, name(3)?, name(4)?],
        [
            Some("review".into()),
            Some("logs".into()),
            Some("logs".into())
        ]
    );
    assert!(registry.rename(1, 9, "none").is_err());
    assert!(registry.rename(2, 3, "other window").is_err());
    // A name of marks that do not show is no name.
    registry.rename(1, 3, "\u{200b}\u{feff} \u{ad}")?;
    assert_eq!(name(3)?, None);
    // A name that ends in a space and a joiner keeps neither, and every
    // name the registry holds is one that the saved file accepts.
    for odd in [
        "api \u{200d}",
        "api\u{200d} \u{200d} ",
        " \u{200d}api \u{200d}\u{200d}",
    ] {
        registry.rename(1, 3, odd)?;
        let kept = name(3)?.unwrap();
        assert!(storage::valid_name(&kept), "{kept:?}");
        assert!(kept.ends_with("api"), "{kept:?}");
    }
    registry.rename(1, 3, "logs")?;
    // A pane that moves into another tab takes the name of that tab, or
    // loses its own when that tab has none.
    let moved = |id: u32, target: Option<u32>| {
        registry.apply(
            1,
            ActionV1::Move {
                id,
                window: 1,
                target,
            },
        )
    };
    moved(4, Some(2))?;
    assert_eq!(
        [name(2)?, name(3)?, name(4)?],
        [
            Some("review".into()),
            Some("logs".into()),
            Some("review".into())
        ]
    );
    registry.rename(1, 3, "")?;
    moved(4, Some(3))?;
    assert_eq!(
        [name(2)?, name(3)?, name(4)?],
        [Some("review".into()), None, None]
    );
    // A pane that leaves a tab for a tab of its own leaves the name behind.
    // A tab of one pane that moves keeps its name.
    registry.rename(1, 3, "logs")?;
    moved(4, None)?;
    assert_eq!([name(3)?, name(4)?], [Some("logs".into()), None]);
    moved(3, None)?;
    assert_eq!(name(3)?.as_deref(), Some("logs"));
    moved(4, Some(3))?;
    assert_eq!(
        registry.list(1)?.groups,
        vec![
            Tree::Leaf(2),
            Tree::Branch {
                axis: "x".into(),
                ratio: 0.5,
                first: Box::new(Tree::Leaf(3)),
                second: Box::new(Tree::Leaf(4)),
            }
        ]
    );
    // The names are in the saved workspace, and come back from it.
    let saved = registry.saved();
    assert_eq!(saved.names.len(), 3);
    assert!(saved.names.iter().all(|n| storage::valid_name(&n.name)));
    let restored = Registry::restore_with_launch(&saved, launch());
    let names: Vec<_> = restored
        .titles(1)?
        .into_iter()
        .map(|title| (title.id, title.name))
        .collect();
    assert_eq!(
        names,
        [
            (2, Some("review".into())),
            (3, Some("logs".into())),
            (4, Some("logs".into()))
        ]
    );
    for session in restored.list(1)?.sessions {
        restored.apply(1, ActionV1::Close { id: session.id })?;
    }
    // A closed tab comes back with its name, and an empty name takes the
    // name away.
    registry.remember(1, 3)?;
    registry.apply(1, ActionV1::Close { id: 3 })?;
    registry.apply(1, ActionV1::Close { id: 4 })?;
    assert_eq!(registry.saved().names.len(), 1);
    let (state, _) = registry.reopen(1)?.context("no tab came back")?;
    assert_eq!(name(state.active)?.as_deref(), Some("logs"));
    registry.rename(1, state.active, "   ")?;
    assert_eq!(name(state.active)?, None);
    assert_eq!(registry.saved().names.len(), 1);
    for session in registry.list(1)?.sessions {
        registry.apply(1, ActionV1::Close { id: session.id })?;
    }
    Ok(())
}

// Real shells: /bin/sh, and cmd.exe on Windows. The folders are read on
// macOS, where the folder of the shell process is known.
#[cfg(test)]
#[test]
fn a_closed_tab_comes_back_with_its_split_in_its_place() -> Result<()> {
    let root = std::env::temp_dir().join(format!("canopy-reopen-{}", std::process::id()));
    std::fs::create_dir_all(root.join("deep dir"))?;
    // The folders are compared on macOS, where the temporary folder is a link.
    #[cfg(target_os = "macos")]
    let root = root.canonicalize()?;
    #[cfg(windows)]
    let shell =
        std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join(r"System32\cmd.exe");
    #[cfg(not(windows))]
    let shell = std::path::PathBuf::from("/bin/sh");
    let registry = Registry::open(Launch {
        shell,
        cwd: root.clone(),
    })?;
    let apply = |action| registry.apply(1, action);
    // Nothing closed yet.
    assert!(registry.reopen(1)?.is_none());
    #[cfg(target_os = "macos")]
    let folder = |id: u32| {
        let entry = registry.state.lock().unwrap().sessions[&id].clone();
        entry.session.as_ref().unwrap().cwd()
    };
    #[cfg(target_os = "macos")]
    {
        registry.route(
            1,
            1,
            RequestV1::Input {
                data: "cd 'deep dir'\n".into(),
            },
        )?;
        let moved = std::time::Instant::now();
        while folder(1) != Some(root.join("deep dir")) {
            ensure!(
                moved.elapsed().as_secs() < 10,
                "shell did not change folder"
            );
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }
    // Tab one is panes 1 and 2, one above the other. Tab two is pane 3,
    // which starts in the folder of pane 2 and goes back up from there.
    apply(ActionV1::Create {
        target: Some(1),
        axis: Some("y".into()),
    })?;
    apply(ActionV1::Create {
        target: None,
        axis: None,
    })?;
    apply(ActionV1::Resize {
        tree: Tree::Branch {
            axis: "y".into(),
            ratio: 0.3,
            first: Box::new(Tree::Leaf(1)),
            second: Box::new(Tree::Leaf(2)),
        },
    })?;
    registry.route(1, 1, RequestV1::Resize { rows: 9, cols: 61 })?;
    registry.route(1, 2, RequestV1::Resize { rows: 17, cols: 61 })?;
    // A tab kept two times is one closed tab.
    assert_eq!(registry.remember(1, 2)?, 1);
    assert_eq!(registry.remember(1, 1)?, 1);
    apply(ActionV1::Close { id: 1 })?;
    let after = apply(ActionV1::Close { id: 2 })?;
    assert_eq!(after.groups, vec![Tree::Leaf(3)]);

    let (state, left) = registry.reopen(1)?.context("no tab came back")?;
    assert_eq!(left, 0);
    // The tab is first again, with new panes in the same split.
    assert_eq!(
        state.groups,
        vec![
            Tree::Branch {
                axis: "y".into(),
                ratio: 0.3,
                first: Box::new(Tree::Leaf(4)),
                second: Box::new(Tree::Leaf(5)),
            },
            Tree::Leaf(3),
        ]
    );
    // Pane 2 had the keyboard last, and pane 5 is in its place.
    assert_eq!(state.active, 5);
    assert_eq!(state.sessions.len(), 3);
    assert!(state.sessions.iter().all(|session| !session.ended));
    // Each new shell starts at the size of the pane it replaces.
    let size = |id: u32| {
        let entry = registry.state.lock().unwrap().sessions[&id].clone();
        entry.session.as_ref().unwrap().size()
    };
    assert_eq!([size(4), size(5)], [(9, 61), (17, 61)]);
    #[cfg(target_os = "macos")]
    {
        assert_eq!(folder(4), Some(root.join("deep dir")));
        assert_eq!(folder(5), Some(root.join("deep dir")));
    }
    assert!(registry.reopen(1)?.is_none());

    // A tab that the window kept, and did not close, does not come back.
    assert_eq!(registry.remember(1, 3)?, 1);
    assert!(registry.reopen(1)?.is_none());
    assert_eq!(registry.list(1)?.groups.len(), 2);

    // The oldest of more than ten closed tabs is let go, and the newest
    // comes back first.
    for _ in 0..MAX_CLOSED + 1 {
        let tab = apply(ActionV1::Create {
            target: None,
            axis: None,
        })?
        .active;
        registry.remember(1, tab)?;
        apply(ActionV1::Close { id: tab })?;
    }
    let before = registry.list(1)?.groups.len();
    let (state, left) = registry.reopen(1)?.context("no tab came back")?;
    assert_eq!(left as usize, MAX_CLOSED - 1);
    assert_eq!(state.groups.len(), before + 1);

    // A split tab that closes one pane at a time is kept as its last pane:
    // the copy of the whole tab does not come back as well.
    let tab = state.active;
    let other = apply(ActionV1::Create {
        target: Some(tab),
        axis: Some("x".into()),
    })?
    .active;
    registry.remember(1, tab)?;
    apply(ActionV1::Close { id: tab })?;
    assert_eq!(registry.remember(1, other)? as usize, MAX_CLOSED);
    apply(ActionV1::Close { id: other })?;
    let sessions = registry.list(1)?.sessions.len();
    let (state, left) = registry.reopen(1)?.context("no tab came back")?;
    assert_eq!(left as usize, MAX_CLOSED - 1);
    assert_eq!(state.sessions.len(), sessions + 1);

    // Tabs that close one after the other come back each to its place: the
    // last one closed comes back first, so the newest pane is the first of
    // the three.
    for _ in 0..3 {
        apply(ActionV1::Create {
            target: None,
            axis: None,
        })?;
    }
    let strip = registry.list(1)?.groups;
    let first = strip.len() - 3;
    for _ in 0..3 {
        let tab = registry.list(1)?.groups[first].leftmost();
        registry.remember(1, tab)?;
        apply(ActionV1::Close { id: tab })?;
    }
    for _ in 0..3 {
        registry.reopen(1)?.context("no tab came back")?;
    }
    let again = registry.list(1)?.groups;
    assert_eq!(again[..first], strip[..first]);
    let ids: Vec<u32> = again[first..].iter().map(Tree::leftmost).collect();
    assert_eq!(ids.len(), 3);
    assert!(ids[0] > ids[1] && ids[1] > ids[2], "{ids:?}");

    // A window that goes away takes its closed tabs with it.
    let state = registry.list(1)?;
    registry.remember(1, state.active)?;
    registry.destroyed(1);
    assert!(registry.reopen(1)?.is_none());

    // A pane whose folder is gone starts where a new terminal starts.
    #[cfg(target_os = "macos")]
    {
        let lost = root.join("lost");
        std::fs::create_dir(&lost)?;
        let tab = state.active;
        registry.route(
            1,
            tab,
            RequestV1::Input {
                data: "cd ../lost 2>/dev/null || cd lost\n".into(),
            },
        )?;
        let moved = std::time::Instant::now();
        while folder(tab) != Some(lost.clone()) {
            ensure!(
                moved.elapsed().as_secs() < 10,
                "shell did not change folder"
            );
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        registry.remember(1, tab)?;
        apply(ActionV1::Close { id: tab })?;
        std::fs::remove_dir(&lost)?;
        let (state, _) = registry.reopen(1)?.context("no tab came back")?;
        assert_eq!(folder(state.active), Some(root.clone()));
    }
    for session in registry.list(1)?.sessions {
        apply(ActionV1::Close { id: session.id })?;
    }
    // A shell on Windows can hold its folder for a moment after it ends.
    let _ = std::fs::remove_dir_all(&root);
    Ok(())
}

// The window keeps a tab whose shell exited after the shell has gone. The new
// shell starts where the old one started, because it reported no folder.
#[cfg(all(test, target_os = "macos"))]
#[test]
fn a_tab_whose_shell_exited_comes_back_in_the_folder_where_it_started() -> Result<()> {
    let root = std::env::temp_dir().join(format!("canopy-exited-{}", std::process::id()));
    std::fs::create_dir_all(&root)?;
    let root = root.canonicalize()?;
    let registry = Registry::open(Launch {
        shell: "/bin/sh".into(),
        cwd: root.clone(),
    })?;
    // Another place to start, to tell the two apart.
    registry.launch.lock().unwrap().as_mut().unwrap().cwd = std::env::temp_dir();
    let data = "exit\n".to_owned();
    registry.route(1, 1, RequestV1::Input { data })?;
    let start = Instant::now();
    while !registry.list(1)?.sessions[0].ended {
        ensure!(start.elapsed().as_secs() < 10, "the shell did not exit");
        std::thread::sleep(Duration::from_millis(20));
    }
    registry.remember(1, 1)?;
    registry.apply(1, ActionV1::Close { id: 1 })?;
    let (state, _) = registry.reopen(1)?.context("no tab came back")?;
    let entry = registry.state.lock().unwrap().sessions[&state.active].clone();
    let folder = entry.session.as_ref().unwrap().cwd();
    registry.shutdown();
    std::fs::remove_dir_all(&root)?;
    assert_eq!(folder, Some(root));
    Ok(())
}

// /bin/sh reports no folder, so this reads the folder of the shell process.
#[cfg(all(test, target_os = "macos"))]
#[test]
fn new_panes_start_in_the_folder_of_their_neighbour() -> Result<()> {
    let root = std::env::temp_dir().join(format!("canopy-cwd-{}", std::process::id()));
    std::fs::create_dir_all(root.join("deep dir"))?;
    let root = root.canonicalize()?;
    let deep = root.join("deep dir");
    let registry = Registry::open(Launch {
        shell: "/bin/sh".into(),
        cwd: root.clone(),
    })?;
    let folder = |id: u32| {
        let entry = registry.state.lock().unwrap().sessions[&id].clone();
        entry.session.as_ref().unwrap().cwd()
    };
    let create = |target: Option<u32>| {
        registry
            .apply(
                1,
                ActionV1::Create {
                    target,
                    axis: target.map(|_| "y".into()),
                },
            )
            .map(|state| state.active)
    };
    assert_eq!(folder(1), Some(root.clone()));
    registry.route(
        1,
        1,
        RequestV1::Input {
            data: "cd 'deep dir'\n".into(),
        },
    )?;
    let moved = std::time::Instant::now();
    while folder(1) != Some(deep.clone()) {
        ensure!(
            moved.elapsed().as_secs() < 10,
            "shell did not change folder"
        );
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    // A split follows the pane it splits. A new terminal follows the active
    // pane, which is now that split.
    let split = create(Some(1))?;
    assert_eq!(folder(split), Some(deep.clone()));
    let tab = create(None)?;
    assert_eq!(folder(tab), Some(deep.clone()));
    // A folder that is gone is not inherited.
    registry.shutdown();
    let registry = Registry::open(Launch {
        shell: "/bin/sh".into(),
        cwd: deep.clone(),
    })?;
    let folder = |id: u32| {
        let entry = registry.state.lock().unwrap().sessions[&id].clone();
        entry.session.as_ref().unwrap().cwd()
    };
    assert_eq!(folder(1), Some(deep.clone()));
    std::fs::remove_dir(&deep)?;
    assert_eq!(folder(1), None);
    registry.shutdown();
    std::fs::remove_dir(&root)?;
    Ok(())
}

// A shell that starts wider than its pane prints its first prompt for the
// wrong width.
#[cfg(test)]
#[cfg(target_os = "macos")]
#[test]
fn a_shell_that_reports_no_title_is_named_by_its_folder() -> Result<()> {
    use std::path::Path;
    let home = Path::new("/Users/me");
    assert_eq!(folder_label(home, Some(home)), "~");
    assert_eq!(
        folder_label(Path::new("/Users/me/code/app"), Some(home)),
        "~/code/app"
    );
    assert_eq!(
        folder_label(Path::new("/Users/meg"), Some(home)),
        "/Users/meg"
    );
    assert_eq!(folder_label(Path::new("/srv/www"), None), "/srv/www");

    let folder = std::env::temp_dir()
        .join(format!("canopy-title-{}", std::process::id()))
        .join("my repo");
    std::fs::create_dir_all(&folder)?;
    let folder = folder.canonicalize()?;
    let registry = Registry::open(Launch {
        shell: "/bin/sh".into(),
        cwd: folder.clone(),
    })?;
    let expected = folder_label(&folder, std::env::home_dir().as_deref());
    assert_eq!(
        registry.titles(1)?,
        [TitleV1 {
            id: 1,
            title: None,
            cwd: Some(expected),
            name: None,
        }]
    );
    registry.shutdown();
    std::fs::remove_dir_all(folder.parent().unwrap())?;
    Ok(())
}

#[test]
fn a_new_shell_starts_at_the_size_of_the_pane_it_gets() -> Result<()> {
    #[cfg(windows)]
    let shell = PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join(r"System32\cmd.exe");
    #[cfg(not(windows))]
    let shell = PathBuf::from("/bin/sh");
    let registry = Registry::open(Launch {
        shell,
        cwd: std::env::temp_dir(),
    })?;
    let size = |id| match registry.route(1, id, RequestV1::Read { after: None }) {
        Ok(ReplyV1::Frame { rows, cols, .. }) => (rows, cols),
        _ => panic!("expected a live shell"),
    };
    let create = |target, axis: Option<&str>| {
        registry.apply(
            1,
            ActionV1::Create {
                target,
                axis: axis.map(str::to_owned),
            },
        )
    };
    registry.route(
        1,
        1,
        RequestV1::Resize {
            rows: 40,
            cols: 120,
        },
    )?;
    // A split to the right shares the columns, and a split below the rows.
    assert_eq!(create(Some(1), Some("x"))?.active, 2);
    assert_eq!(size(2), (40, 55));
    assert_eq!(create(Some(1), Some("y"))?.active, 3);
    assert_eq!(size(3), (19, 120));
    // A new tab starts at the size of the active pane.
    registry.apply(1, ActionV1::Select { id: 2 })?;
    assert_eq!(create(None, None)?.active, 4);
    assert_eq!(size(4), (40, 55));
    assert_eq!(size(1), (40, 120));
    // A pane too small to share still gives a size that a shell can take.
    assert_eq!(first_size((2, 2), Some("x")), (2, 2));
    assert_eq!(first_size((2, 2), Some("y")), (2, 2));
    #[cfg(target_os = "macos")]
    registry.shutdown();
    Ok(())
}

// A program that the shell ran, such as ssh or another shell, can report a
// folder. The shell then changes folder and reports none.
#[cfg(all(test, target_os = "macos"))]
#[test]
fn the_folder_of_the_shell_process_outranks_an_old_report() -> Result<()> {
    let root = std::env::temp_dir().join(format!("canopy-report-{}", std::process::id()));
    std::fs::create_dir_all(root.join("elsewhere"))?;
    let root = root.canonicalize()?;
    let elsewhere = root.join("elsewhere");
    let registry = Registry::open(Launch {
        shell: "/bin/sh".into(),
        cwd: root.clone(),
    })?;
    let session = registry.state.lock().unwrap().sessions[&1].clone();
    let session = session.session.as_ref().unwrap();
    registry.route(
        1,
        1,
        RequestV1::Input {
            data: "printf '\\033]7;file://%s\\007' \"$PWD/elsewhere\"\n".into(),
        },
    )?;
    let sent = std::time::Instant::now();
    while session.title().1.map(PathBuf::from) != Some(elsewhere.clone()) {
        ensure!(sent.elapsed().as_secs() < 10, "no report arrived");
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    assert_eq!(session.cwd(), Some(root.clone()));
    registry.shutdown();
    std::fs::remove_dir(&elsewhere)?;
    std::fs::remove_dir(&root)?;
    Ok(())
}

#[cfg(all(test, unix))]
#[test]
fn a_project_pane_starts_only_at_a_real_place_inside_its_project() -> Result<()> {
    let root = std::env::temp_dir().join(format!("canopy-inside-{}", std::process::id()));
    std::fs::create_dir_all(root.join("project/sub"))?;
    std::fs::create_dir_all(root.join("outside"))?;
    let root = root.canonicalize()?;
    let project = root.join("project");
    std::os::unix::fs::symlink(root.join("outside"), project.join("link"))?;
    let start = |wanted: &str| inside(project.clone(), Some(project.join(wanted)));
    assert_eq!(start("sub"), project.join("sub"));
    assert_eq!(start("sub/../sub"), project.join("sub"));
    // Each of these paths starts with the project folder and ends outside.
    assert_eq!(start("../outside"), project);
    assert_eq!(start("link"), project);
    assert_eq!(start("missing"), project);
    assert_eq!(inside(project.clone(), None), project);
    std::fs::remove_file(project.join("link"))?;
    for dir in ["project/sub", "project", "outside", ""] {
        std::fs::remove_dir(root.join(dir))?;
    }
    Ok(())
}

// /bin/sh reports no folder, so this reads the folder of the shell process.
#[cfg(all(test, target_os = "macos"))]
#[test]
fn restored_panes_return_to_their_folders() -> Result<()> {
    use crate::projects::{BindingV1, ProjectV1};
    let root = std::env::temp_dir().join(format!("canopy-restore-{}", std::process::id()));
    std::fs::create_dir_all(root.join("deep dir"))?;
    let root = root.canonicalize()?;
    let deep = root.join("deep dir");
    let launch = || Launch {
        shell: "/bin/sh".into(),
        cwd: root.clone(),
    };
    let folder = |registry: &Registry, id: u32| {
        let entry = registry.state.lock().unwrap().sessions[&id].clone();
        entry.session.as_ref().unwrap().cwd()
    };
    let kept = |id: u32, dir: &std::path::Path| SavedFolder {
        id,
        cwd: dir.to_str().unwrap().to_owned(),
    };

    let registry = Registry::open(launch())?;
    let tab = registry
        .apply(
            1,
            ActionV1::Create {
                target: None,
                axis: None,
            },
        )?
        .active;
    registry.route(
        1,
        tab,
        RequestV1::Input {
            data: "cd 'deep dir'\n".into(),
        },
    )?;
    let moved = std::time::Instant::now();
    while folder(&registry, tab) != Some(deep.clone()) {
        ensure!(
            moved.elapsed().as_secs() < 10,
            "shell did not change folder"
        );
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    let mut saved = registry.saved();
    assert_eq!(saved.folders, [kept(1, &root), kept(tab, &deep)]);
    registry.shutdown();

    // Each pane starts where it was.
    let restored = Registry::restore_with_launch(&saved, launch());
    assert_eq!(folder(&restored, 1), Some(root.clone()));
    assert_eq!(folder(&restored, tab), Some(deep.clone()));
    restored.shutdown();

    // A project pane stays inside its project folder.
    saved.projects = vec![ProjectV1 {
        id: 1,
        name: "Deep".into(),
        folders: vec![deep.to_str().unwrap().to_owned()],
    }];
    saved.bindings = vec![BindingV1 {
        id: 1,
        project: 1,
        folder: 0,
    }];
    let restored = Registry::restore_with_launch(&saved, launch());
    assert_eq!(folder(&restored, 1), Some(deep.clone()));
    restored.shutdown();
    saved.projects.clear();
    saved.bindings.clear();

    // A folder that is gone: the pane starts where a new terminal does.
    std::fs::remove_dir(&deep)?;
    let restored = Registry::restore_with_launch(&saved, launch());
    assert_eq!(folder(&restored, tab), Some(root.clone()));
    restored.shutdown();
    std::fs::remove_dir(&root)?;
    Ok(())
}

// Two agents side by side: the end of the work of one is news until its pane
// has the keyboard, also when the pane is in view and draws it.
#[cfg(all(test, target_os = "macos"))]
#[test]
fn done_in_a_pane_beside_the_keyboard_is_news_until_a_person_goes_there() -> Result<()> {
    let registry = Registry::open(Launch {
        shell: "/bin/sh".into(),
        cwd: std::env::temp_dir(),
    })?;
    registry.apply(
        1,
        ActionV1::Create {
            target: Some(1),
            axis: Some("x".into()),
        },
    )?;
    // The pane reads all of its output, as a pane in view does.
    let finish = |id: u32, turn: &str| -> Result<()> {
        let data = format!("printf '\\033]7501;state=done\\007%s-%s\\n' over {turn}\n");
        registry.route(1, id, RequestV1::Input { data })?;
        let start = Instant::now();
        loop {
            let read = RequestV1::Read { after: None };
            let ReplyV1::Frame { bytes, .. } = registry.route(1, id, read)? else {
                anyhow::bail!("the shell ended");
            };
            if String::from_utf8_lossy(&bytes).contains(&format!("over-{turn}")) {
                return Ok(());
            }
            ensure!(start.elapsed().as_secs() < 10, "the shell printed nothing");
            std::thread::sleep(Duration::from_millis(20));
        }
    };
    let done = || -> Result<Vec<u32>> {
        let sessions = registry.list(1)?.sessions.into_iter();
        Ok(sessions
            .filter(|s| s.done.is_some())
            .map(|s| s.id)
            .collect())
    };
    finish(1, "one")?;
    assert_eq!(done()?, [1]);
    registry.apply(1, ActionV1::Select { id: 1 })?;
    assert!(done()?.is_empty());
    // Work that ends under the keyboard is no news later.
    finish(1, "two")?;
    registry.apply(1, ActionV1::Select { id: 2 })?;
    assert!(done()?.is_empty());
    Ok(())
}

#[cfg(all(test, target_os = "macos"))]
#[test]
fn a_pane_that_waits_counts_in_each_window_until_it_has_its_answer() -> Result<()> {
    let registry = Registry::open(Launch {
        shell: "/bin/sh".into(),
        cwd: std::env::temp_dir(),
    })?;
    let create = ActionV1::Create {
        target: None,
        axis: None,
    };
    let second = registry.apply(1, create)?.active;
    let to_new_window = ActionV1::Move {
        id: second,
        window: 0,
        target: None,
    };
    registry.apply(1, to_new_window)?;
    let windows = registry.list(1)?.windows;
    let other = *windows.iter().find(|id| **id != 1).unwrap();
    assert_eq!(registry.waiting(), 0);
    let report = |window: u32, id: u32, state: &str, count: usize| -> Result<()> {
        let data = format!("printf '\\033]7501;state={state}\\007'\n");
        registry.route(window, id, RequestV1::Input { data })?;
        let sent = Instant::now();
        while registry.waiting() != count {
            ensure!(sent.elapsed().as_secs() < 10, "no report arrived");
            std::thread::sleep(Duration::from_millis(20));
        }
        Ok(())
    };
    report(1, 1, "blocked", 1)?;
    report(other, second, "blocked", 2)?;
    // A look at the pane is no answer.
    registry.route(1, 1, RequestV1::Read { after: None })?;
    assert_eq!(registry.waiting(), 2);
    report(1, 1, "working", 1)?;
    report(other, second, "done", 0)
}

#[cfg(all(test, windows))]
#[test]
fn independent_terminals() -> Result<()> {
    let registry = Registry::open(Launch {
        shell: std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap())
            .join(r"System32\cmd.exe"),
        cwd: std::env::temp_dir(),
    })?;
    assert_eq!(registry.list(1)?.sessions.len(), 1);
    assert_eq!(registry.list(1)?.active, 1);
    let second = registry.apply(
        1,
        ActionV1::Create {
            target: None,
            axis: None,
        },
    )?;
    assert_eq!(second.active, 2);
    assert_eq!(second.sessions.len(), 2);
    assert_eq!((second.sessions[0].id, second.sessions[1].id), (1, 2));
    for id in [0, 3, u32::MAX] {
        assert!(registry.apply(1, ActionV1::Select { id }).is_err());
        assert!(registry
            .route(1, id, RequestV1::Read { after: None })
            .is_err());
    }
    assert!(registry.route(1, 2, RequestV1::Quit).is_err());
    assert_eq!(registry.list(1)?.active, 2);
    registry.apply(1, ActionV1::Select { id: 1 })?;
    registry.route(1, 2, RequestV1::Resize { rows: 20, cols: 70 })?;
    for (id, expected) in [(1, (30, 100)), (2, (20, 70))] {
        let ReplyV1::Frame { rows, cols, .. } =
            registry.route(1, id, RequestV1::Read { after: None })?
        else {
            panic!("expected a live shell");
        };
        assert_eq!((rows, cols), expected);
    }
    // A failed spawn must never replace an existing shell or change focus.
    registry.launch.lock().unwrap().as_mut().unwrap().shell = std::env::temp_dir();
    assert!(registry
        .apply(
            1,
            ActionV1::Create {
                target: None,
                axis: None
            }
        )
        .is_err());
    let last = registry.list(1)?;
    assert_eq!(last.active, 1);
    assert_eq!(last.sessions.len(), 2);
    assert!(last.sessions.iter().all(|s| !s.ended));
    Ok(())
}

#[cfg(all(test, windows))]
#[test]
fn transfer_revokes_access_and_close_terminates_only_its_job() -> Result<()> {
    use ActionV1::*;
    let registry = Registry::open(Launch {
        shell: std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap())
            .join(r"System32\cmd.exe"),
        cwd: std::env::temp_dir(),
    })?;
    let split = registry.apply(
        1,
        Create {
            target: Some(1),
            axis: Some("y".into()),
        },
    )?;
    let mut tree = split.groups[0].clone();
    let Tree::Branch { ratio, .. } = &mut tree else {
        panic!()
    };
    *ratio = 0.37;
    registry.apply(1, Resize { tree: tree.clone() })?;
    for bad in [
        Tree::Leaf(2),
        Tree::Branch {
            axis: "y".into(),
            ratio: 1.,
            first: Box::new(Tree::Leaf(1)),
            second: Box::new(Tree::Leaf(2)),
        },
    ] {
        assert!(registry.apply(1, Resize { tree: bad }).is_err());
    }
    assert_eq!(registry.list(1)?.groups, vec![tree]);
    let detach = || Move {
        id: 2,
        window: 0,
        target: None,
    };
    // A detached waiter must not hold up a move or consume pending bytes.
    let watch = registry.output_watch(1, 2)?.unwrap();
    let ReplyV1::Frame { seq, .. } = registry.route(1, 2, RequestV1::Read { after: None })? else {
        panic!("missing shell")
    };
    let (ready, registered) = std::sync::mpsc::channel();
    let source = std::thread::scope(|scope| -> Result<_> {
        let pending = scope.spawn(|| {
            watch.wait_for(seq, std::time::Duration::from_secs(5), || {
                ready.send(()).unwrap()
            })
        });
        registered.recv()?;
        let source = registry.apply(1, detach())?;
        assert!(registry.output_watch(1, 2).is_err());
        registry.route(
            2,
            2,
            RequestV1::Input {
                data: "echo CANOPY_TRANSFER\r".into(),
            },
        )?;
        assert!(!pending.join().unwrap().unwrap().timed_out());
        let ReplyV1::Frame { bytes, .. } =
            registry.route(2, 2, RequestV1::Read { after: Some(seq) })?
        else {
            panic!("lost shell")
        };
        assert!(!bytes.is_empty());
        Ok(source)
    })?;
    assert_eq!(source.groups, vec![Tree::Leaf(1)]);
    assert_eq!(source.active, 1);
    assert_eq!(source.windows, vec![1, 2]);
    assert_eq!(registry.list(2)?.active, 2);
    registry.destroyed(2);
    assert!(!registry.accept_focus(2, 1));
    assert!(registry.accept_focus(2, 2));
    assert!(!registry.accept_focus(2, 2));
    for request in [
        RequestV1::Read { after: None },
        RequestV1::Input {
            data: "exit\r".into(),
        },
        RequestV1::Resize { rows: 10, cols: 40 },
    ] {
        assert!(registry.route(1, 2, request).is_err());
    }
    for action in [
        Select { id: 2 },
        Close { id: 2 },
        detach(),
        Move {
            id: 1,
            window: 2,
            target: Some(1),
        },
        Move {
            id: 1,
            window: 3,
            target: None,
        },
        Create {
            target: Some(2),
            axis: Some("x".into()),
        },
    ] {
        assert!(registry.apply(1, action).is_err());
    }
    assert_eq!(registry.windows(), vec![1, 2]);
    assert_eq!(
        registry
            .apply(
                2,
                Move {
                    id: 2,
                    window: 1,
                    target: Some(1)
                }
            )?
            .active,
        0
    );
    assert_eq!(registry.list(1)?.active, 2);
    assert_eq!(
        registry
            .apply(
                1,
                Move {
                    id: 2,
                    window: 1,
                    target: None
                }
            )?
            .groups,
        vec![Tree::Leaf(1), Tree::Leaf(2)]
    );
    let held = registry.state.lock().unwrap().sessions[&2].clone();
    registry.destroyed(2);
    assert_eq!(registry.windows(), vec![1]);
    assert!(registry.list(2).is_err());
    registry.apply(1, Close { id: 2 })?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while !held.session.as_ref().unwrap().ended() {
        assert!(
            std::time::Instant::now() < deadline,
            "closed shell survived"
        );
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    assert!(!registry.list(1)?.sessions[0].ended);
    assert_eq!(
        registry
            .apply(
                1,
                Create {
                    target: None,
                    axis: None
                }
            )?
            .active,
        3
    );
    Ok(())
}

#[cfg(all(test, windows))]
#[test]
fn project_assignments_follow_splits_and_transfers() -> Result<()> {
    use ActionV1::{Create, Move};
    use ProjectActionV1::{Add, Open};
    let registry = Registry::open(Launch {
        shell: std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap())
            .join(r"System32\cmd.exe"),
        cwd: std::env::temp_dir(),
    })?;
    let add = |name: &str| Add {
        name: name.into(),
        folders: vec![std::env::temp_dir().display().to_string()],
    };
    assert_eq!(registry.project(1, add("Demo"))?.sessions.len(), 1);
    assert!(registry.project(1, add(" demo ")).is_err());
    assert!(registry
        .project(
            1,
            Open {
                project: 1,
                folder: 1
            }
        )
        .is_err());
    assert!(registry
        .project(
            1,
            Open {
                project: 0,
                folder: 0
            }
        )
        .is_err());
    assert_eq!(
        registry
            .project(
                1,
                Open {
                    project: 1,
                    folder: 0
                }
            )?
            .active,
        2
    );
    registry.apply(
        1,
        Create {
            target: Some(2),
            axis: Some("y".into()),
        },
    )?;
    let projects = registry.projects(1)?;
    assert_eq!(projects.bindings.len(), 2);
    assert!(projects
        .bindings
        .iter()
        .all(|b| b.id != 1 && b.project == 1 && b.folder == 0));
    assert!(registry
        .apply(
            1,
            Move {
                id: 3,
                window: 1,
                target: Some(1)
            }
        )
        .is_err());
    registry.apply(
        1,
        Move {
            id: 3,
            window: 0,
            target: None,
        },
    )?;
    assert_eq!(registry.projects(2)?.bindings[0].id, 3);
    assert_eq!(registry.projects(1)?.bindings.len(), 1);
    registry.apply(2, ActionV1::Close { id: 3 })?;
    assert!(registry.projects(2)?.bindings.is_empty());
    Ok(())
}

#[test]
fn closing_a_pane_gives_the_keyboard_to_the_pane_beside_it() -> Result<()> {
    let registry = plain_workspace(&[1, 2, 3]);
    {
        let mut state = registry.state.lock().unwrap();
        let leaf = |id| Box::new(Tree::Leaf(id));
        let window = state.windows.get_mut(&1).unwrap();
        // Pane 1 at the left, and pane 2 over pane 3 at the right.
        window.groups = vec![Tree::Branch {
            axis: "x".into(),
            ratio: 0.5,
            first: leaf(1),
            second: Box::new(Tree::Branch {
                axis: "y".into(),
                ratio: 0.5,
                first: leaf(2),
                second: leaf(3),
            }),
        }];
        window.active = 3;
    }
    let state = registry.apply(1, ActionV1::Close { id: 3 })?;
    assert_eq!(state.active, 2);
    // The first half of a split gives it to the nearest pane of the other.
    let state = registry.apply(1, ActionV1::Select { id: 1 })?;
    assert_eq!(state.active, 1);
    let state = registry.apply(1, ActionV1::Close { id: 1 })?;
    assert_eq!(state.active, 2);
    Ok(())
}

#[test]
fn closing_a_tab_returns_to_the_pane_that_the_next_tab_used_last() -> Result<()> {
    let registry = plain_workspace(&[1, 2, 3]);
    {
        let mut state = registry.state.lock().unwrap();
        let window = state.windows.get_mut(&1).unwrap();
        window.groups = vec![
            Tree::Branch {
                axis: "x".into(),
                ratio: 0.5,
                first: Box::new(Tree::Leaf(1)),
                second: Box::new(Tree::Leaf(2)),
            },
            Tree::Leaf(3),
        ];
    }
    registry.apply(1, ActionV1::Select { id: 2 })?;
    registry.apply(1, ActionV1::Select { id: 3 })?;
    let state = registry.apply(1, ActionV1::Close { id: 3 })?;
    assert_eq!(state.active, 2);
    Ok(())
}
