use anyhow::{ensure, Context, Result};
use canopy_orchestration::{complete_shell, Check, Completion, Dispatcher};
use canopy_scheduler::{Id, Key, Selection, Store, Target};
use serde::Deserialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Condvar, Mutex,
    },
    thread::{self, JoinHandle},
    time::{SystemTime, UNIX_EPOCH},
};
use ts_rs::TS;

#[cfg(target_os = "macos")]
use crate::task_terminal::Terminals;

/// How many tasks run at the same time.
const PLACES: usize = 4;

#[derive(Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub enum QueueActionV1 {
    /// Each task starts when the tasks before it are done, and not before
    /// `at`, in milliseconds since 1970. With `turns`, their chains go in line,
    /// in the order of `ids`, and run one after the other. Without a value, a
    /// task does what its chain does.
    Run {
        ids: Vec<u32>,
        at: Option<String>,
        #[ts(optional)]
        turns: Option<bool>,
    },
    /// Take tasks out of the queue and stop the ones that run.
    Stop { ids: Vec<u32> },
    /// Make a task of the work in an open terminal, so that others can
    /// start after it.
    Join {
        terminal: u32,
        title: String,
        project: String,
    },
    /// Go on with the session of a task in a new terminal.
    Open { id: u32 },
    /// The chains of these tasks take turns, in the order of `ids`, or each
    /// starts at its own time. It holds for tasks that still wait, and starts
    /// none.
    Turns { ids: Vec<u32>, turns: bool },
    /// Put the tasks that never ran because Canopy closed back in the queue, in
    /// their old order. Each keeps its start time, and none starts before `at`.
    PutBack { at: Option<String> },
}

struct Live {
    run: Option<Id>,
    stop: Arc<AtomicBool>,
    folder: Option<PathBuf>,
    agent: bool,
    followed: bool,
}
/// Tasks that wait for each other, near or far, as the page shows them.
#[derive(Clone, PartialEq, serde::Serialize, Deserialize)]
pub(crate) struct Chain {
    project: String,
    tasks: BTreeSet<Id>,
    /// It had the last turn in its project.
    turn: bool,
}
#[derive(Default)]
struct Work {
    waiting: Vec<(Id, i64)>,
    live: BTreeMap<Id, Live>,
    /// The chains that take turns, in order. A task is in one of them at most.
    line: Vec<Chain>,
    /// The tasks that waited when Canopy closed, in order, each with its start
    /// time. The person says whether they still run.
    missed: Vec<(Id, i64)>,
    /// What the file of the queue has now, with the line.
    saved: (Vec<(Id, i64)>, Vec<Chain>),
    /// Why a task could not start, until it is asked to run again.
    problems: BTreeMap<Id, String>,
    driver: Option<JoinHandle<()>>,
    driving: bool,
    stopped: bool,
    /// A thread looks for more work in the terminals of tasks.
    #[cfg(target_os = "macos")]
    following: bool,
}
#[derive(Default)]
struct Shared {
    work: Mutex<Work>,
    changed: Condvar,
    #[cfg(target_os = "macos")]
    terminals: std::sync::OnceLock<Terminals>,
}
impl Shared {
    /// The prerequisites of a task that starts keep the result that it got.
    fn use_results(&self, _sources: impl Iterator<Item = Id>) {
        #[cfg(target_os = "macos")]
        if let Some(terminals) = self.terminals.get() {
            let mut all = terminals.bound();
            for source in _sources {
                if let Some(bound) = all.get_mut(&source) {
                    bound.used = true;
                }
            }
        }
    }

    /// The person goes on in the terminal of this task, and no other task
    /// has its result yet.
    fn changes(&self, _task: Id) -> bool {
        #[cfg(target_os = "macos")]
        if let Some(terminals) = self.terminals.get() {
            let bound = terminals.bound().get(&_task).copied();
            return bound.is_some_and(|b| !b.used && terminals.news(b) == Some(true));
        }
        false
    }

    /// Nothing goes on in the terminal where this task waits for work.
    fn rests(&self, _task: Id, _live: &Live) -> bool {
        #[cfg(target_os = "macos")]
        if let Some(terminals) = self.terminals.get() {
            return _live.followed && terminals.rests(_task);
        }
        false
    }

    /// Tasks run or wait for their time. A terminal where nothing goes on can
    /// stay so for days.
    fn busy(&self, work: &Work) -> bool {
        let time = now();
        work.waiting.iter().any(|(_, at)| *at > time)
            || work.live.iter().any(|(id, live)| !self.rests(*id, live))
            || work.driving && work.live.is_empty()
    }

    fn joined(&self, _task: Id) -> bool {
        #[cfg(target_os = "macos")]
        if let Some(terminals) = self.terminals.get() {
            return terminals.bound().contains_key(&_task);
        }
        false
    }

    fn terminals_of_tasks(&self) -> BTreeMap<Id, u32> {
        #[cfg(target_os = "macos")]
        if let Some(terminals) = self.terminals.get() {
            let mut all: BTreeMap<_, _> = terminals
                .bound()
                .iter()
                .map(|(id, b)| (*id, b.pane))
                .collect();
            all.retain(|_, pane| terminals.registry.work(*pane).is_some());
            return all;
        }
        BTreeMap::new()
    }
}
/// The status and the words of an attempt that runs now.
pub type Doing = (&'static str, String);

impl Work {
    /// Keep what has not run yet, for when Canopy ends before it does. Quit
    /// empties the queue, and that is no change of plan.
    fn save(&mut self, db: &Store, path: &Path) {
        if self.stopped {
            return;
        }
        let starts = |live: &Live| live.run.is_none() && !live.stop.load(Ordering::Acquire);
        let starting = self.live.iter().filter(|(_, live)| starts(live));
        let left: Vec<_> = starting
            .map(|(id, _)| (*id, 0))
            .chain(self.waiting.iter().chain(&self.missed).copied())
            .collect();
        if left == self.saved.0 && self.line == self.saved.1 {
            return;
        }
        match crate::saved_queue::save(path, db, &left, &self.line) {
            Ok(()) => self.saved = (left, self.line.clone()),
            // The tasks run all the same. The next change tries again.
            Err(error) => eprintln!("The queue was not saved: {error:#}"),
        }
    }
}
/// What the page shows about tasks that wait or run now.
#[derive(Default)]
pub struct Now {
    pub waiting: BTreeMap<Id, i64>,
    /// The tasks that wait for the turn of their chain, each with a task of
    /// the chain before it.
    pub behind: BTreeMap<Id, Id>,
    /// The place in line of the chain of each task that runs or waits.
    pub turns: BTreeMap<Id, u32>,
    pub missed: BTreeMap<Id, i64>,
    pub live: BTreeSet<Id>,
    pub runs: BTreeSet<Id>,
    pub problems: BTreeMap<Id, String>,
    pub terminals: BTreeMap<Id, u32>,
    /// What each agent does, by attempt.
    pub doing: BTreeMap<Id, Doing>,
}

/// Runs each task by itself, in a run of one. A chain is only the rule that a
/// task waits for the tasks before it, so work can join, stop and start again
/// while other tasks run.
#[derive(Default)]
pub struct Runner {
    pub(crate) owners: Mutex<BTreeMap<String, u32>>,
    initialized: Mutex<bool>,
    shared: Arc<Shared>,
}
pub(crate) fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
const PREFIX: &str = "stdout contains:";
/// Refuse a task that could never run, before it waits in the queue.
fn validate(task: &canopy_scheduler::Task, joined: bool) -> Result<()> {
    if matches!(task.target, Target::Existing(_)) {
        ensure!(joined, "Its terminal was closed");
        return Ok(());
    }
    if canopy_orchestration::workspace_identity(&task.cwd).is_err() {
        // The form takes a folder that a link goes to, and a run does not.
        ensure!(
            !Path::new(&task.cwd).is_dir(),
            "The folder {} is behind a link. Choose the folder that the link goes to",
            task.cwd
        );
        anyhow::bail!("The folder {} does not exist. Choose another one", task.cwd);
    }
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        let path = Path::new(&task.cwd);
        ensure!(
            matches!(path.canonicalize()?.components().next(),Some(Component::Prefix(p)) if matches!(p.kind(),Prefix::Disk(_)|Prefix::VerbatimDisk(_))),
            "Choose a local drive"
        );
        if task.provider == "codex" {
            return crate::managed::validate(task);
        }
        ensure!(
            !task.instruction.contains(['\r', '\n'])
                && task.instruction.encode_utf16().count() < 8100,
            "A command must be one line"
        );
    }
    #[cfg(target_os = "macos")]
    if task.provider != "shell" {
        ensure!(
            task.target == Target::New && task.checks.is_empty() && task.workspace.is_none(),
            "Save the task again, so it starts a fresh session"
        );
        canopy_orchestration::validate_template(task)?;
        crate::agents::find(&task.provider)?;
        return Ok(());
    }
    ensure!(
        task.provider == "shell",
        "This computer cannot run this agent"
    );
    ensure!(
        task.target == Target::New
            && task.inputs.is_empty()
            && task
                .checks
                .iter()
                .all(|c| c.strip_prefix(PREFIX).is_some_and(|v| !v.is_empty())),
        "Save the task again, so it runs as a plain command"
    );
    Ok(())
}

/// Where a task can start.
#[derive(PartialEq)]
enum Place {
    Folder(PathBuf),
    /// A task that runs uses its folder.
    Taken,
    /// The terminal of a person holds no folder.
    Terminal,
}

/// The pins for a task whose earlier tasks are all done, and where it can start.
/// Nothing for a task that waits for another task or
/// for the person.
fn ready(
    db: &Store,
    key: Key,
    task: &canopy_scheduler::Task,
    work: &Work,
    shared: &Shared,
) -> Result<Option<(Selection, Place)>> {
    let mut selection = Selection::new(vec![key]);
    for source in task.prerequisites() {
        if work.live.contains_key(&source)
            || work.waiting.iter().any(|(id, _)| *id == source)
            || shared.changes(source)
        {
            return Ok(None);
        }
        let latest = db.attempt_ids(source)?.first().copied();
        match latest {
            Some(id) if db.latest_success(source)? == latest && !db.is_stale(id)? => {
                selection.reuse.insert(source, id);
            }
            // Nobody can run a removed task again, so waiting would not end.
            _ => {
                head(db, source).ok().context(
                    "The result of a removed task is out of date. Edit this task and save it.",
                )?;
                return Ok(None);
            }
        }
    }
    if matches!(task.target, Target::Existing(_)) {
        return Ok(Some((selection, Place::Terminal)));
    }
    let folder = canopy_orchestration::workspace_identity(&task.cwd)?;
    // A task that just started has not claimed its folder in the store yet.
    let (path, agent) = (Path::new(&folder), task.provider != "shell");
    if work.live.values().any(|live| {
        let held = |other: &PathBuf| path.starts_with(other) || other.starts_with(path);
        !(agent && live.agent) && live.folder.as_ref().is_some_and(held)
    }) {
        return Ok(Some((selection, Place::Taken)));
    }
    // A task with no result can hold it too, until the person settles that task.
    Ok(db
        .folder_free(&folder, agent)?
        .then_some((selection, Place::Folder(folder.into()))))
}
/// The tasks that could start but for the turn of another chain, each with a
/// task of the chain before theirs. In each project, the chain with the turn
/// keeps it until it cannot go on by itself. Then come the tasks that a person
/// started outside the line. They wait for nobody, but the line waits for them.
/// The first chain in line that can go on is next.
fn behind(db: &Store, work: &Work, shared: &Shared, time: i64) -> BTreeMap<Id, Id> {
    let mut found = BTreeMap::new();
    if work.line.is_empty() {
        return found;
    }
    let keys = db.board().into_iter().flatten();
    let keys: BTreeMap<_, _> = keys.map(|key| (key.task, key)).collect();
    let waiting: BTreeMap<_, _> = work.waiting.iter().copied().collect();
    let lined = |id: &Id| work.line.iter().any(|chain| chain.tasks.contains(id));
    // The work that a person does in a terminal takes no turn.
    let started = work.live.iter().filter(|(_, live)| !live.followed);
    let outside = started.map(|(id, _)| id).chain(waiting.keys());
    let outside: Vec<_> = outside
        .filter(|id| !lined(id))
        .filter_map(|id| {
            Some(Chain {
                project: db.task(*keys.get(id)?).ok()?.project,
                tasks: BTreeSet::from([*id]),
                turn: false,
            })
        })
        .collect();
    let (turn, rest): (Vec<_>, Vec<_>) = work.line.iter().partition(|chain| chain.turn);
    let line = turn.into_iter().chain(&outside).chain(rest);
    let mut ahead: Vec<(&str, i64, Id)> = vec![];
    for chain in line {
        // When this chain goes on by itself, and with which task.
        let mut next = None;
        for &id in &chain.tasks {
            let mut start = 0;
            if let Some(live) = work.live.get(&id) {
                // Only the person starts work in a terminal where none goes on.
                if shared.rests(id, live) {
                    continue;
                }
            } else {
                let (Some(at), Some(&key)) = (waiting.get(&id), keys.get(&id)) else {
                    continue;
                };
                let can = db
                    .task(key)
                    .and_then(|task| ready(db, key, &task, work, shared));
                if !matches!(can, Ok(Some((_, place))) if place != Place::Terminal) {
                    continue;
                }
                start = time.max(*at);
                let before = ahead
                    .iter()
                    .rev()
                    .find(|(project, first, _)| *project == chain.project && *first <= start);
                found.extend(before.map(|(.., other)| (id, *other)));
            }
            next = Some(next.map_or((start, id), |first| (start, id).min(first)));
        }
        ahead.extend(next.map(|(start, id)| (chain.project.as_str(), start, id)));
    }
    found.retain(|id, _| lined(id));
    found
}
/// Put the chains of these tasks in line, in this order, after every chain of
/// the project that runs or waits already. A chain that waits or runs in line
/// keeps its place. With `join`, a chain that was never in line stays out of it.
fn line_up(db: &Store, work: &mut Work, ids: &[u32], join: bool) -> Result<()> {
    let board = db.board_tasks()?;
    let mut chains: Vec<BTreeSet<Id>> = vec![];
    for (key, task) in &board {
        let mut tasks = task.prerequisites();
        tasks.retain(|id| board.iter().any(|(key, _)| key.task == *id));
        tasks.insert(key.task);
        chains.retain(|other| {
            let apart = other.is_disjoint(&tasks);
            if !apart {
                tasks.extend(other);
            }
            apart
        });
        chains.push(tasks);
    }
    let goes = |id: &Id| work.live.contains_key(id) || work.waiting.iter().any(|(w, _)| w == id);
    let ids: Vec<_> = ids.iter().map(|id| Id::from(*id)).collect();
    let mut going = vec![];
    if !join {
        let asked = board.iter().filter(|(key, _)| ids.contains(&key.task));
        let projects: BTreeSet<_> = asked.map(|(_, task)| &task.project).collect();
        let mine = board.iter().filter(|(_, t)| projects.contains(&t.project));
        going.extend(mine.map(|(key, _)| key.task).filter(goes));
        going.sort_by_key(|id| !work.live.contains_key(id));
    }
    let first = going.len();
    let mut front = 0;
    for (n, id) in going.into_iter().chain(ids).enumerate() {
        let Some(found) = chains.iter().position(|tasks| tasks.contains(&id)) else {
            continue; // Another task put its chain in line.
        };
        let tasks = chains.swap_remove(found);
        let place = work.line.iter().position(|chain| {
            !chain.tasks.is_disjoint(&tasks) && (join || chain.tasks.iter().any(goes))
        });
        for chain in &mut work.line {
            chain.tasks.retain(|id| !tasks.contains(id));
        }
        if let Some(place) = place {
            work.line[place].tasks.extend(tasks);
            // One that gets in line now goes after those that are there.
            front = front.max(place + 1);
        } else if !join {
            let chain = Chain {
                project: db.task(head(db, id)?)?.project,
                tasks,
                turn: false,
            };
            if n < first {
                work.line.insert(front, chain);
                front += 1;
            } else {
                work.line.push(chain);
            }
        }
    }
    work.line.retain(|chain| !chain.tasks.is_empty());
    Ok(())
}
/// Take these tasks out of the line, so that they wait for no turn.
fn leave(work: &mut Work, ids: &[u32]) {
    for chain in &mut work.line {
        chain
            .tasks
            .retain(|task| !ids.iter().any(|id| Id::from(*id) == *task));
    }
    work.line.retain(|chain| !chain.tasks.is_empty());
}
/// Put the chains of these tasks in this order, in the places that they have in
/// line. A chain that has started keeps its place.
fn change_turns(work: &mut Work, shared: &Shared, ids: &[u32], time: i64) {
    let works = |id: &Id| {
        work.live
            .get(id)
            .is_some_and(|live| !shared.rests(*id, live))
    };
    let mut line = vec![];
    let (mut places, mut moved) = (vec![], vec![]);
    for (place, chain) in std::mem::take(&mut work.line).into_iter().enumerate() {
        let due = |(id, at): &(Id, i64)| *at <= time && chain.tasks.contains(id);
        let started = chain.tasks.iter().any(works) || (chain.turn && work.waiting.iter().any(due));
        let asked = |id: &u32| chain.tasks.contains(&Id::from(*id));
        match ids.iter().position(asked) {
            Some(order) if !started => {
                places.push(place);
                moved.push((
                    order,
                    Chain {
                        turn: false,
                        ..chain
                    },
                ));
            }
            _ => line.push((place, chain)),
        }
    }
    moved.sort_by_key(|(order, _)| *order);
    line.extend(
        places
            .into_iter()
            .zip(moved.into_iter().map(|(_, chain)| chain)),
    );
    line.sort_by_key(|(place, _)| *place);
    work.line = line.into_iter().map(|(_, chain)| chain).collect();
}
/// Put back what waited in the chains of these tasks when Canopy closed, and
/// starts no sooner than `at`. The person goes on with those chains. The others
/// keep their offer.
fn go_on(db: &Store, work: &mut Work, tasks: &[Id], at: i64) -> Result<()> {
    if work.missed.is_empty() {
        return Ok(());
    }
    let board = db.board_tasks()?;
    let here: BTreeSet<_> = board.iter().map(|(key, _)| key.task).collect();
    let mut chains: BTreeSet<_> = tasks.iter().copied().collect();
    loop {
        let known = chains.len();
        for (key, task) in &board {
            let mut near = task.prerequisites();
            near.retain(|id| here.contains(id));
            near.insert(key.task);
            if !near.is_disjoint(&chains) {
                chains.extend(near);
            }
        }
        if chains.len() == known {
            break;
        }
    }
    let (back, left): (Vec<_>, Vec<_>) = std::mem::take(&mut work.missed)
        .into_iter()
        .partition(|(id, _)| chains.contains(id));
    work.missed = left;
    let back = back.into_iter().map(|(id, own)| (id, own.max(at)));
    work.waiting.extend(back);
    Ok(())
}
fn head(db: &Store, task: Id) -> Result<Key> {
    let board = db.board()?;
    let key = board.into_iter().find(|key| key.task == task);
    key.context("The task is no longer here")
}

fn execute(path: &Path, id: Id, cancel: &AtomicBool, shared: &Shared) -> Result<()> {
    let mut db = Store::open(path)?;
    let run = db.attempt(id)?.run;
    loop {
        if cancel.load(Ordering::Acquire)
            || db.run_state(run)? == canopy_scheduler::RunState::Cancelled
        {
            return Ok(());
        }
        if db.run_state(run)? == canopy_scheduler::RunState::Paused {
            thread::sleep(std::time::Duration::from_millis(75));
            continue;
        }
        let result = execute_once(path, id, cancel, shared);
        if result.is_err() && db.dispatch(id)? == canopy_scheduler::Dispatch::Reserved {
            if db.run_state(run)? == canopy_scheduler::RunState::Paused {
                continue;
            }
            db.withdraw_unsent(id)?;
        }
        return result;
    }
}
fn execute_once(path: &Path, id: Id, cancel: &AtomicBool, _shared: &Shared) -> Result<()> {
    let mut db = Store::open(path)?;
    let task = db.task(db.attempt(id)?.key)?;
    #[cfg(windows)]
    if task.provider == "codex" {
        return crate::managed::execute(&mut db, id, cancel);
    }
    #[cfg(target_os = "macos")]
    if task.provider != "shell" {
        return execute_agent(&mut db, id, cancel, &task, _shared);
    }
    let dispatcher = Dispatcher::with_clock(now);
    #[cfg(target_os = "macos")]
    let dispatcher = dispatcher.with_path(crate::agents::path());
    #[cfg(target_os = "macos")]
    let owner = db.attempt(id)?.key.task;
    #[cfg(target_os = "macos")]
    let terminal = |task: &canopy_scheduler::Task| {
        let terminals = _shared.terminals.get()?;
        terminals.command(owner, id, task, cancel)
    };
    #[cfg(target_os = "macos")]
    let place: Option<canopy_orchestration::Place> = Some(&terminal);
    #[cfg(not(target_os = "macos"))]
    let place = None;
    let report = dispatcher
        .run_shell_in(&mut db, id, now(), cancel, place)?
        .context("Command not issued")?;
    let checks: Vec<_> = task
        .checks
        .into_iter()
        .map(|name| {
            let passed = name.strip_prefix(PREFIX).is_some_and(|needle| {
                std::str::from_utf8(&report.stdout).is_ok_and(|text| text.contains(needle))
            });
            Check {
                attempt: id,
                name,
                passed,
                evidence: format!("stdout comparison passed={passed}"),
            }
        })
        .collect();
    let completion = complete_shell(&mut db, &report, now(), &checks)?;
    #[cfg(target_os = "macos")]
    if completion == Completion::Recorded(canopy_scheduler::Status::Succeeded) {
        if let Some(terminals) = _shared.terminals.get() {
            terminals.finished(owner);
        }
    }
    ensure!(
        matches!(completion, Completion::Recorded(_)),
        "Outcome requires review"
    );
    Ok(())
}
#[cfg(target_os = "macos")]
fn execute_agent(
    db: &mut Store,
    id: Id,
    cancel: &AtomicBool,
    task: &canopy_scheduler::Task,
    shared: &Shared,
) -> Result<()> {
    let terminals = shared.terminals.get().context("No terminals")?;
    let owner = db.attempt(id)?.key.task;
    let bound = terminals.bound().get(&owner).copied();
    let followed = bound.is_some_and(|bound| bound.follow);
    let earlier = db.attempt_ids(owner)?.get(1).copied();
    let session = earlier.map(|id| crate::progress::session(db, id));
    let session = session.transpose()?.flatten().unwrap_or_default().0;
    let report = Dispatcher::with_clock(now)
        .run_agent(db, id, now(), cancel, followed, |prompt| {
            terminals.run(owner, id, task, prompt, session, cancel)
        })?
        .context("Agent not started")?;
    ensure!(
        matches!(
            canopy_orchestration::complete_agent(db, &report, now())?,
            Completion::Recorded(_)
        ),
        "Outcome requires review"
    );
    Ok(())
}
fn drive(
    db: &mut Store,
    path: &Path,
    run: Id,
    followed: bool,
    cancel: &AtomicBool,
    shared: &Shared,
) -> Result<()> {
    thread::scope(|scope| -> Result<()> {
        let (sender, receiver) = std::sync::mpsc::channel();
        let mut running = 0usize;
        let mut rechecked = false;
        let mut paths = std::collections::BTreeMap::new();
        for key in db.selection(run)?.ordered {
            if followed {
                break;
            }
            paths.insert(
                key,
                canopy_orchestration::workspace_identity(&db.task(key)?.cwd)?,
            );
        }
        loop {
            if cancel.load(Ordering::Acquire) {
                // Each worker writes down how its task ended. A run that is
                // cancelled first can refuse that, and the task looks lost.
                for _ in 0..running {
                    let _ = receiver.recv();
                }
                db.cancel(run, now())?;
                return Ok(());
            }
            if db.run_state(run)? == canopy_scheduler::RunState::Paused {
                thread::sleep(std::time::Duration::from_millis(120));
                continue;
            }
            while let Some(id) = if followed {
                db.claim_next(run, now())?.map(|(id, _)| id)
            } else {
                db.claim_workspace(run, now(), &paths)?
            } {
                rechecked = false;
                let done = sender.clone();
                running += 1;
                scope.spawn(move || {
                    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        execute(path, id, cancel, shared)
                    }))
                    .unwrap_or_else(|_| Err(anyhow::anyhow!("Worker failed")));
                    let _ = done.send(result);
                });
            }
            if running == 0 {
                if db.run_state(run)? == canopy_scheduler::RunState::Paused {
                    continue;
                }
                if !db.plan(run, now())?.ready.is_empty() {
                    // Resume can land between the claim and this state read.
                    if !rechecked {
                        rechecked = true;
                        continue;
                    }
                    anyhow::bail!("Workspace requires reconciliation")
                }
                return Ok(());
            }
            match receiver.recv_timeout(std::time::Duration::from_millis(300)) {
                Ok(result) => result?,
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
                Err(_) => anyhow::bail!("Worker disconnected"),
            }
            running -= 1;
        }
    })
}

/// Run one task, then make room for the next.
fn work_on(
    shared: Arc<Shared>,
    path: PathBuf,
    task: Id,
    selection: Selection,
    followed: bool,
    stop: Arc<AtomicBool>,
) {
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Result<()> {
        let mut db = Store::open(&path)?;
        let run = db.start_selected(selection)?;
        shared
            .work
            .lock()
            .unwrap()
            .live
            .get_mut(&task)
            .context("Task not listed")?
            .run = Some(run);
        let outcome = drive(&mut db, &path, run, followed, &stop, &shared);
        if stop.load(Ordering::Acquire) {
            let _ = db.cancel(run, now());
            return Ok(());
        }
        if outcome.is_err() {
            let _ = db.pause(run, now());
        }
        outcome
    }))
    .unwrap_or_else(|_| Err(anyhow::anyhow!("The task stopped without a result")));
    let mut work = shared.work.lock().unwrap();
    work.live.remove(&task);
    if let Err(error) = result {
        work.problems.insert(task, format!("{error:#}"));
        #[cfg(target_os = "macos")]
        if let Some(terminals) = shared.terminals.get().filter(|_| followed) {
            // Its terminal would start this again.
            terminals.bound().remove(&task);
        }
    }
    // Work in a terminal goes on without the thread that starts tasks.
    wake(&shared, &path, &mut work);
    drop(work);
    shared.changed.notify_all();
    #[cfg(target_os = "macos")]
    follow(&shared, &path);
}

/// The next task, with the results that it gets.
struct Start {
    task: Id,
    selection: Selection,
    /// Where no command can start until this ends.
    folder: Option<PathBuf>,
    agent: bool,
    /// The person started this work, so it takes no place in the queue.
    followed: bool,
}

fn begin(shared: &Arc<Shared>, path: &Path, work: &mut Work, start: Start) {
    let stop = Arc::new(AtomicBool::new(false));
    shared.use_results(start.selection.reuse.keys().copied());
    work.live.insert(
        start.task,
        Live {
            run: None,
            stop: stop.clone(),
            folder: start.folder,
            agent: start.agent,
            followed: start.followed,
        },
    );
    let (shared, path) = (shared.clone(), path.to_owned());
    thread::spawn(move || {
        work_on(
            shared,
            path,
            start.task,
            start.selection,
            start.followed,
            stop,
        )
    });
}

/// Looks at the terminals of tasks that ended. When the person goes on there,
/// the task takes the new result. When another task has the first one, the new
/// one waits in the terminal until `renew` asks for it.
#[cfg(target_os = "macos")]
fn follow(shared: &Arc<Shared>, path: &Path) {
    {
        let mut work = shared.work.lock().unwrap();
        if work.following || work.stopped {
            return;
        }
        work.following = true;
    }
    let (shared, path) = (shared.clone(), path.to_owned());
    thread::spawn(move || loop {
        thread::sleep(std::time::Duration::from_millis(500));
        let mut work = shared.work.lock().unwrap();
        let terminals = shared.terminals.get();
        let mut all = terminals.map(|t| t.bound().clone()).unwrap_or_default();
        all.retain(|_, bound| !bound.command());
        if all.is_empty() || work.stopped {
            work.following = false;
            return;
        }
        let terminals = terminals.unwrap();
        for (task, bound) in all {
            if work.live.contains_key(&task) || work.waiting.iter().any(|(id, _)| *id == task) {
                continue;
            }
            if terminals.stays(bound) {
                if bound.since.is_none() && terminals.news(bound) == Some(true) {
                    let seen = Some(std::time::SystemTime::now());
                    let mut all = terminals.bound();
                    all.entry(task).and_modify(|bound| bound.since = seen);
                }
                continue;
            }
            let start = match terminals.news(bound) {
                Some(false) => continue,
                Some(true) if !bound.used => next_result(&path, task).ok(),
                _ => None,
            };
            let mut all = terminals.bound();
            if start.is_some() {
                all.entry(task).and_modify(|bound| bound.follow = true);
            } else {
                all.remove(&task);
            }
            drop(all);
            match start {
                Some(start) => begin(&shared, &path, &mut work, start),
                // A task can wait for the end of this.
                None => wake(&shared, &path, &mut work),
            }
        }
    });
}

/// Lets the tasks that the person runs take the newest reply of the agents
/// before them. A new result makes the other tasks that used the old one out of
/// date, so it has to wait while the queue needs one of those.
#[cfg(target_os = "macos")]
fn renew(db: &Store, work: &Work, shared: &Shared, ids: &[Id]) -> Result<()> {
    let Some(terminals) = shared.terminals.get() else {
        return Ok(());
    };
    let board = db.board_tasks()?;
    let after = |source: Id| {
        let uses = move |(_, task): &&(Key, canopy_scheduler::Task)| {
            task.prerequisites().contains(&source)
        };
        board.iter().filter(uses).map(|(key, _)| key.task)
    };
    let waits = |id: Id| work.waiting.iter().any(|(task, _)| *task == id);
    let needed = |id: Id| {
        let (mut left, mut seen) = (vec![id], BTreeSet::new());
        while let Some(id) = left.pop() {
            if work.live.contains_key(&id) || waits(id) {
                return true;
            }
            if seen.insert(id) {
                left.extend(after(id));
            }
        }
        false
    };
    let sources: BTreeSet<_> = board
        .iter()
        .filter(|(key, _)| ids.contains(&key.task) && waits(key.task))
        .flat_map(|(_, task)| task.prerequisites())
        .collect();
    for source in sources {
        let bound = terminals.bound().get(&source).copied();
        if work.live.contains_key(&source)
            || waits(source)
            || !bound.is_some_and(|bound| terminals.newer(bound))
            || after(source).any(|id| !waits(id) && needed(id))
        {
            continue;
        }
        let last = db.attempt_ids(source)?.first().copied();
        let done = last.is_some() && db.latest_success(source)? == last;
        if done && !db.is_stale(last.unwrap())? {
            let mut all = terminals.bound();
            all.entry(source).and_modify(|bound| bound.used = false);
        }
    }
    Ok(())
}

/// A new result of a task, with the inputs of its last one. An error when
/// what the terminal did is not the task as it is now.
#[cfg(target_os = "macos")]
fn next_result(path: &Path, task: Id) -> Result<Start> {
    let db = Store::open(path)?;
    let key = head(&db, task)?;
    let body = db.task(key)?;
    let last = db.attempt_ids(task)?.first().copied();
    ensure!(!db.is_stale(last.context("No run")?)?, "Out of date");
    let mut selection = Selection::new(vec![key]);
    for source in body.prerequisites() {
        let pin = db.latest_success(source)?;
        selection.reuse.insert(source, pin.context("Out of date")?);
    }
    let folder = match body.target {
        Target::Existing(_) => None,
        _ => Some(canopy_orchestration::workspace_identity(&body.cwd)?.into()),
    };
    Ok(Start {
        task,
        selection,
        folder,
        agent: true,
        followed: true,
    })
}

fn wake(shared: &Arc<Shared>, path: &Path, work: &mut Work) {
    if work.stopped || work.waiting.is_empty() {
        return;
    }
    if !work.driving {
        work.driving = true;
        let (shared, path) = (shared.clone(), path.to_owned());
        work.driver = Some(thread::spawn(move || dispatch(shared, path)));
    }
    shared.changed.notify_all();
}

/// Starts waiting tasks until none can start by itself. A task that waits for
/// one that failed stays in the queue, and the next request looks again.
fn dispatch(shared: Arc<Shared>, path: PathBuf) {
    let mut work = shared.work.lock().unwrap();
    let mut awake = None;
    'pass: loop {
        if work.stopped {
            work.waiting.clear();
            for live in work.live.values() {
                live.stop.store(true, Ordering::Release);
            }
            if work.live.is_empty() {
                break;
            }
            work = shared.changed.wait(work).unwrap();
            continue;
        }
        let busy = shared.busy(&work);
        if busy != awake.is_some() {
            awake = busy.then(|| crate::power::acquire(true));
        }
        // One time for the whole pass, so a task cannot become due unseen.
        let time = now();
        match Store::open(&path) {
            Ok(db) => {
                let behind = behind(&db, &work, &shared, time);
                for (task, at) in work.waiting.clone() {
                    let ends = work.live.contains_key(&task);
                    if at > time || ends || behind.contains_key(&task) {
                        continue;
                    }
                    let running = work.live.values().filter(|live| !live.followed).count();
                    let next = head(&db, task).and_then(|key| {
                        let body = db.task(key)?;
                        validate(&body, shared.joined(task))?;
                        let followed = matches!(body.target, Target::Existing(_));
                        if running >= PLACES && !followed {
                            return Ok(None);
                        }
                        let next = ready(&db, key, &body, &work, &shared)?;
                        let Some((selection, place)) = next else {
                            return Ok(None);
                        };
                        Ok(Some(Start {
                            task,
                            selection,
                            folder: match place {
                                Place::Folder(folder) => Some(folder),
                                Place::Taken => return Ok(None),
                                Place::Terminal => None,
                            },
                            agent: body.provider != "shell",
                            followed,
                        }))
                    });
                    let start = match next {
                        Ok(None) => continue,
                        Ok(Some(next)) => next,
                        Err(error) => {
                            work.waiting.retain(|(id, _)| *id != task);
                            work.problems.insert(task, format!("{error:#}"));
                            // The next chain can have the turn now.
                            continue 'pass;
                        }
                    };
                    work.waiting.retain(|(id, _)| *id != task);
                    let mine = |chain: &&Chain| chain.tasks.contains(&task);
                    let line = work.line.iter().find(mine).filter(|_| !start.followed);
                    if let Some(project) = line.map(|chain| chain.project.clone()) {
                        for chain in work.line.iter_mut().filter(|c| c.project == project) {
                            chain.turn = chain.tasks.contains(&task);
                        }
                    }
                    begin(&shared, &path, &mut work, start);
                }
                work.save(&db, &path);
            }
            Err(error) => {
                for (task, _) in std::mem::take(&mut work.waiting) {
                    work.problems.insert(task, format!("{error:#}"));
                }
            }
        }
        // Finished work and new requests wake this up. Only a start time and
        // a folder that another task holds need a look at the clock.
        if work.live.is_empty() && work.waiting.iter().all(|(_, at)| *at <= time) {
            break;
        }
        work = shared
            .changed
            .wait_timeout(work, std::time::Duration::from_secs(1))
            .unwrap()
            .0;
    }
    work.driving = false;
}

impl Runner {
    pub(crate) fn open(&self, path: &Path) -> Result<Store> {
        let mut init = self.initialized.lock().unwrap();
        let mut db = Store::open(path).context("Cannot open task database")?;
        if !*init {
            db.recover(now())?;
            *init = true;
            let (missed, line) = crate::saved_queue::load(path, &db);
            let mut work = self.shared.work.lock().unwrap();
            work.saved = (missed.clone(), line.clone());
            work.missed = missed;
            work.line = line;
            drop(work);
            // An image that stays by mistake does no harm.
            if let Some(profile) = path.parent() {
                let _ = crate::task_images::sweep(profile, &db);
            }
        }
        Ok(db)
    }
    /// Take a task out of the queue, before it is removed.
    pub(crate) fn idle(&self, task: Id) -> Result<()> {
        let mut work = self.shared.work.lock().unwrap();
        if let Some(live) = work.live.get(&task) {
            ensure!(self.shared.rests(task, live), "Stop the task first");
            live.stop.store(true, Ordering::Release);
            let wait = std::time::Duration::from_secs(5);
            let runs = |work: &mut Work| work.live.contains_key(&task);
            let changed = &self.shared.changed;
            work = changed.wait_timeout_while(work, wait, runs).unwrap().0;
        }
        ensure!(!work.live.contains_key(&task), "Stop the task first");
        work.waiting.retain(|(id, _)| *id != task);
        work.missed.retain(|(id, _)| *id != task);
        work.problems.remove(&task);
        Ok(())
    }
    pub(crate) fn now(&self, db: &Store) -> Now {
        let work = self.shared.work.lock().unwrap();
        let (turn, rest): (Vec<_>, Vec<_>) = work.line.iter().partition(|chain| chain.turn);
        let line = (0..).zip(turn.into_iter().chain(rest));
        let mut turns: BTreeMap<_, _> = line
            .flat_map(|(place, chain)| chain.tasks.iter().map(move |id| (*id, place)))
            .collect();
        turns.retain(|id, _| {
            work.live.contains_key(id) || work.waiting.iter().any(|(task, _)| task == id)
        });
        Now {
            behind: behind(db, &work, &self.shared, now()),
            turns,
            waiting: work.waiting.iter().copied().collect(),
            missed: work.missed.iter().copied().collect(),
            live: work
                .live
                .keys()
                .filter(|id| !work.waiting.iter().any(|(task, _)| task == *id))
                .copied()
                .collect(),
            runs: work.live.values().filter_map(|live| live.run).collect(),
            problems: work.problems.clone(),
            terminals: self.shared.terminals_of_tasks(),
            #[cfg(target_os = "macos")]
            doing: self
                .shared
                .terminals
                .get()
                .map(Terminals::doing)
                .unwrap_or_default(),
            #[cfg(not(target_os = "macos"))]
            doing: BTreeMap::new(),
        }
    }
    pub fn progress(
        &self,
        path: PathBuf,
        action: crate::progress::ProgressActionV1,
    ) -> Result<crate::progress::ProgressV1> {
        let db = self.open(&path)?;
        crate::progress::read(&db, action, || self.now(&db))
    }

    /// True while tasks run or wait for their time. Quit asks then.
    pub fn active(&self) -> bool {
        self.shared.busy(&self.shared.work.lock().unwrap())
    }

    pub fn shutdown(&self) {
        let driver = {
            let mut work = self.shared.work.lock().unwrap();
            work.stopped = true;
            #[cfg(target_os = "macos")]
            if let Some(terminals) = self.shared.terminals.get() {
                // Every terminal ends with Canopy.
                terminals.closing.store(true, Ordering::Release);
            }
            for live in work.live.values() {
                live.stop.store(true, Ordering::Release);
            }
            self.shared.changed.notify_all();
            work.driver.take()
        };
        if let Some(driver) = driver {
            let _ = driver.join();
        }
        // Work that the person started has no driver.
        let mut work = self.shared.work.lock().unwrap();
        while !work.live.is_empty() {
            work = self.shared.changed.wait(work).unwrap();
        }
    }

    /// Look at the queue again, also after a person settled a task.
    pub(crate) fn wake(&self, path: &Path) {
        wake(&self.shared, path, &mut self.shared.work.lock().unwrap());
    }

    /// A saved or removed task can free the tasks that wait for it.
    pub fn board(
        &self,
        path: &Path,
        action: crate::board::BoardActionV1,
    ) -> Result<Vec<crate::board::CardV1>> {
        let mut store = self.open(path)?;
        let removed = match action {
            crate::board::BoardActionV1::Remove { id } => Some(Id::from(id)),
            _ => None,
        };
        if let Some(id) = removed {
            self.idle(id)?;
        }
        let cards = if let crate::board::BoardActionV1::Swap { task, with } = action {
            // No task may start while its place changes.
            let work = self.shared.work.lock().unwrap();
            crate::board::swap(&mut store, task, with, |id| work.live.contains_key(&id))?
        } else {
            crate::board::apply(&mut store, action)?
        };
        #[cfg(target_os = "macos")]
        if let (Some(id), Some(terminals)) = (removed, self.shared.terminals.get()) {
            terminals.forget(id);
        }
        self.wake(path);
        Ok(cards)
    }

    /// Returns the task or the terminal that the action made. A terminal opens
    /// in the window that asks.
    pub fn request(
        &self,
        path: PathBuf,
        _window: u32,
        action: QueueActionV1,
    ) -> Result<Option<u32>> {
        let db = self.open(&path)?;
        match action {
            QueueActionV1::Run { ids, at, turns } => {
                let at = at.map_or(Ok(0), |at| at.parse())?;
                for &id in &ids {
                    let task = db.task(head(&db, id.into())?)?;
                    validate(&task, self.shared.joined(id.into()))
                        .with_context(|| format!("“{}” cannot run", task.title))?;
                }
                let mut work = self.shared.work.lock().unwrap();
                ensure!(!work.stopped, "Canopy is closing");
                for id in ids.iter().map(|id| Id::from(*id)) {
                    // It still holds its folder, so the person decides first.
                    let last = db.attempt_ids(id)?.first().copied();
                    let open = last.map(|id| db.outcome(id)).transpose()?;
                    ensure!(
                        !matches!(open, Some(None)) || work.live.contains_key(&id),
                        "Check how “{}” ended first",
                        db.task(head(&db, id)?)?.title
                    );
                }
                if turns == Some(false) {
                    leave(&mut work, &ids);
                } else {
                    line_up(&db, &mut work, &ids, turns.is_none())?;
                }
                let ids: Vec<_> = ids.into_iter().map(Id::from).collect();
                work.missed.retain(|(task, _)| !ids.contains(task));
                for &id in &ids {
                    // The page shows a result just before its run lets go. A new
                    // run then waits for that, and is not lost.
                    if let Some(live) = work.live.get(&id) {
                        let last = db.attempt_ids(id)?.first().copied();
                        let over = match last {
                            Some(last) => {
                                Some(db.attempt(last)?.run) == live.run
                                    && db.outcome(last)?.is_some()
                            }
                            None => false,
                        };
                        if !over {
                            continue;
                        }
                    }
                    work.problems.remove(&id);
                    match work.waiting.iter_mut().find(|(task, _)| *task == id) {
                        Some(waiting) => waiting.1 = at,
                        None => work.waiting.push((id, at)),
                    }
                }
                go_on(&db, &mut work, &ids, at)?;
                #[cfg(target_os = "macos")]
                renew(&db, &work, &self.shared, &ids)?;
                work.save(&db, &path);
                drop(work);
                self.wake(&path);
            }
            QueueActionV1::Stop { ids } => {
                let mut work = self.shared.work.lock().unwrap();
                for id in ids.into_iter().map(Id::from) {
                    work.waiting.retain(|(task, _)| *task != id);
                    work.missed.retain(|(task, _)| *task != id);
                    if let Some(live) = work.live.get(&id) {
                        live.stop.store(true, Ordering::Release);
                    }
                }
                work.save(&db, &path);
                self.shared.changed.notify_all();
            }
            QueueActionV1::Turns { mut ids, turns } => {
                let mut work = self.shared.work.lock().unwrap();
                ids.retain(|id| work.waiting.iter().any(|(task, _)| *task == Id::from(*id)));
                if turns {
                    line_up(&db, &mut work, &ids, false)?;
                    change_turns(&mut work, &self.shared, &ids, now());
                } else {
                    leave(&mut work, &ids);
                }
                work.save(&db, &path);
                self.shared.changed.notify_all();
            }
            // A task that cannot run any more says so by itself, and does not
            // hold back the others.
            QueueActionV1::PutBack { at } => {
                let at = at.map_or(Ok(0), |at| at.parse())?;
                let mut work = self.shared.work.lock().unwrap();
                ensure!(!work.stopped, "Canopy is closing");
                let missed = std::mem::take(&mut work.missed);
                let missed = missed.into_iter().map(|(id, own)| (id, own.max(at)));
                work.waiting.extend(missed);
                work.save(&db, &path);
                drop(work);
                self.wake(&path);
            }
            #[cfg(target_os = "macos")]
            QueueActionV1::Join {
                terminal,
                title,
                project,
            } => return self.join(db, &path, terminal, title, project).map(Some),
            #[cfg(target_os = "macos")]
            QueueActionV1::Open { id } => {
                return self.reopen(&db, &path, _window, id.into()).map(Some)
            }
            #[cfg(not(target_os = "macos"))]
            _ => anyhow::bail!("Only Canopy on macOS can do this"),
        }
        Ok(None)
    }

    #[cfg(target_os = "macos")]
    pub fn use_terminals(&self, terminals: Terminals) {
        let _ = self.shared.terminals.set(terminals);
    }

    #[cfg(target_os = "macos")]
    fn join(
        &self,
        mut db: Store,
        path: &Path,
        pane: u32,
        title: String,
        project: String,
    ) -> Result<u32> {
        use crate::session::Now as State;
        let terminals = self.shared.terminals.get().context("No terminals")?;
        let closed = "This terminal was closed";
        let now = terminals.registry.work(pane).context(closed)?;
        let (_, cwd) = terminals.registry.screen(pane).context(closed)?;
        let cwd = cwd.context("Canopy does not know the folder of this terminal")?;
        // Held to the end, so nobody finds the task half made.
        let mut work = self.shared.work.lock().unwrap();
        let mut all = terminals.bound();
        // Two tasks after one terminal wait for the same work.
        let known = all.iter().find(|(_, bound)| bound.pane == pane);
        if let Some(task) = known.map(|(task, _)| *task) {
            if head(&db, task).is_ok() {
                return Ok(task.try_into()?);
            }
            // The person removed that task, and kept its terminal.
            all.remove(&task);
        }
        let mut task = canopy_scheduler::Task::new(&title, &title);
        task.project = project;
        task.cwd = cwd.to_string_lossy().into_owned();
        let agent = now
            .agent
            .as_deref()
            .and_then(crate::task_terminal::agent_of);
        task.provider = agent.unwrap_or("terminal").into();
        task.target = Target::Existing(format!("terminal/{}", uuid::Uuid::new_v4()));
        let id = db.create(task)?.task;
        // What an agent there did last is the work of this task. So is a
        // command that ended, while its tab still says so.
        let rests = now.now == State::Rest && now.fresh;
        let bound = crate::task_terminal::Bound {
            pane,
            turns: now.turns - u32::from(rests),
            agent,
            own: false,
            follow: true,
            used: false,
            since: None,
        };
        all.insert(id, bound);
        drop(all);
        work.waiting.push((id, 0));
        drop(work);
        self.wake(path);
        Ok(id.try_into()?)
    }

    #[cfg(target_os = "macos")]
    fn reopen(&self, db: &Store, path: &Path, window: u32, task: Id) -> Result<u32> {
        let terminals = self.shared.terminals.get().context("No terminals")?;
        let last = db.attempt_ids(task)?.first().copied();
        let last = last.context("The task did not run yet")?;
        let (session, provider) = crate::progress::session(db, last)?
            .context("Canopy does not know the session of this task")?;
        let mut body = db.task(head(db, task)?)?;
        body.provider = provider;
        body.cwd = db.task(db.attempt(last)?.key)?.cwd;
        let used = db.latest_success(task)? == Some(last);
        let pane = terminals.reopen(task, &body, window, &session, used)?;
        follow(&self.shared, path);
        Ok(pane)
    }

    /// The person finished the work, or accepts it as it is. The tasks after
    /// this one can start, also those that Canopy closed before.
    pub(crate) fn accept(&self, path: &Path, task: Id) -> Result<()> {
        let mut db = self.open(path)?;
        let mut work = self.shared.work.lock().unwrap();
        ensure!(!work.live.contains_key(&task), "The task still runs");
        let key = head(&db, task)?;
        let body = db.task(key)?;
        let last = db.attempt_ids(task)?.first().copied();
        let last = last.context("The task did not run yet")?;
        let mut outcome = db.outcome(last)?.context("The task has no result yet")?;
        let mut selection = Selection::new(vec![key]);
        for source in body.prerequisites() {
            let pin = db.latest_success(source)?;
            let pin = pin.context("A task before this one is not done")?;
            selection.reuse.insert(source, pin);
        }
        let run = db.start_selected(selection)?;
        let (id, _) = db
            .claim_next(run, now())?
            .context("A task before this one changed")?;
        ensure!(db.begin_send(id, now())?, "The task changed");
        db.acknowledge(id, &format!("accepted/{id}"), now())?;
        outcome.status = canopy_scheduler::Status::Succeeded;
        outcome.finished_ms = now();
        outcome.evidence = vec!["Marked as done by you".into()];
        outcome.checks = body.checks.into_iter().map(|c| (c, true)).collect();
        db.finish(id, outcome)?;
        work.problems.remove(&task);
        go_on(&db, &mut work, &[task], 0)?;
        work.save(&db, path);
        drop(work);
        self.wake(path);
        Ok(())
    }
}

#[test]
fn queue_bindings_match() {
    let source = format!(
        "// Generated from src/queue.rs\nexport {}\n",
        QueueActionV1::decl()
    );
    if std::env::var_os("UPDATE_BINDINGS").is_some() {
        std::fs::write("src/queue-api.ts", &source).unwrap();
    }
    assert_eq!(
        std::fs::read_to_string("src/queue-api.ts")
            .unwrap()
            .replace("\r\n", "\n"),
        source
    );
}

#[cfg(all(test, target_os = "macos"))]
mod terminal_tests;

#[cfg(test)]
fn queue_workspace(name: &str) -> Result<PathBuf> {
    let temp = std::env::temp_dir();
    // macOS temp paths can include the /var symlink. Keep Windows paths non-verbatim
    // so joining ".." in the traversal test preserves that component.
    #[cfg(unix)]
    let temp = temp.canonicalize()?;
    let dir = temp.join(format!("canopy-{name}-{}-{}", std::process::id(), now()));
    std::fs::create_dir(&dir)?;
    Ok(dir)
}

#[test]
fn writers_keep_order_and_quit_retires_unsent_intents() -> Result<()> {
    use canopy_scheduler::{RunState, Task};
    let dir = queue_workspace("writers")?;
    let path = dir.join("tasks.sqlite");
    let mut db = Store::open(&path)?;
    let mut ordered = vec![];
    for command in ["echo first>>trace", "echo second>>trace"] {
        let mut task = Task::new(command, command);
        task.cwd = dir.to_string_lossy().into_owned();
        ordered.push(db.create(task)?);
    }
    let mut selection = Selection::new(ordered);
    selection.concurrency = 2;
    let run = db.start_selected(selection.clone())?;
    drive(
        &mut db,
        &path,
        run,
        false,
        &AtomicBool::new(false),
        &Shared::default(),
    )?;
    assert_eq!(
        std::fs::read_to_string(dir.join("trace"))?
            .lines()
            .collect::<Vec<_>>(),
        ["first", "second"]
    );
    let later = db.start_selected(selection)?;
    let (id, _) = db.claim_next(later, now())?.unwrap();
    drive(
        &mut db,
        &path,
        later,
        false,
        &AtomicBool::new(true),
        &Shared::default(),
    )?;
    assert_eq!(db.run_state(later)?, RunState::Cancelled);
    assert!(db.outcome(id)?.is_some());
    drop(db);
    std::fs::remove_dir_all(dir)?;
    Ok(())
}

#[test]
fn a_command_opens_a_pasted_image_by_its_path() -> Result<()> {
    let dir = queue_workspace("command image")?;
    let path = dir.join("tasks.sqlite");
    let mut db = Store::open(&path)?;
    let image = crate::task_images::save(&dir, include_bytes!("../tests/fixtures/red.png"))?;
    let list = if cfg!(windows) { "dir /b" } else { "ls" };
    let mut task = canopy_scheduler::Task::new("List", &format!("{list} \"{image}\""));
    task.cwd = dir.to_string_lossy().into_owned();
    task.images = vec![canopy_scheduler::Image {
        number: 1,
        path: image.clone(),
    }];
    validate(&task, false)?;
    let key = db.create(task)?;
    let run = db.start_selected(Selection::new(vec![key]))?;
    drive(
        &mut db,
        &path,
        run,
        false,
        &AtomicBool::new(false),
        &Shared::default(),
    )?;
    let outcome = db.outcome(1)?.context("No result")?;
    assert_eq!(outcome.status, canopy_scheduler::Status::Succeeded);
    let name = Path::new(&image).file_name().unwrap().to_str().unwrap();
    assert!(
        format!("{:?}", outcome.outputs).contains(name),
        "{outcome:?}"
    );
    drop(db);
    std::fs::remove_dir_all(dir)?;
    Ok(())
}

#[test]
fn pause_after_claim_retains_single_unsent_attempt() -> Result<()> {
    let dir = queue_workspace("paused")?;
    let path = dir.join("tasks.sqlite");
    let mut store = Store::open(&path)?;
    let mut task = canopy_scheduler::Task::new("Pause", "echo once>>marker");
    task.cwd = dir.to_string_lossy().into_owned();
    let key = store.create(task)?;
    let run = store.start_selected(Selection::new(vec![key]))?;
    let (id, _) = store.claim_next(run, now())?.unwrap();
    store.pause(run, now())?;
    thread::scope(|s| -> Result<()> {
        let worker = s.spawn(|| execute(&path, id, &AtomicBool::new(false), &Shared::default()));
        thread::sleep(std::time::Duration::from_millis(150));
        let waiting = store.dispatch(id)?;
        let no_marker = !dir.join("marker").exists();
        store.resume(run, now())?;
        worker.join().unwrap()?;
        assert_eq!(waiting, canopy_scheduler::Dispatch::Reserved);
        assert!(no_marker);
        Ok(())
    })?;
    assert_eq!(std::fs::read_to_string(dir.join("marker"))?.trim(), "once");
    drop(store);
    std::fs::remove_dir_all(dir)?;
    Ok(())
}

#[cfg(test)]
struct Page {
    dir: PathBuf,
    path: PathBuf,
    runner: Runner,
}
#[cfg(test)]
impl Page {
    fn new(name: &str) -> Result<Self> {
        let dir = queue_workspace(name)?;
        let path = dir.join("tasks.sqlite");
        let runner = Runner::default();
        Ok(Self { dir, path, runner })
    }
    fn add(&self, command: &str, after: &[Id]) -> Result<Id> {
        let mut task = canopy_scheduler::Task::new(command, command);
        task.cwd = self.dir.to_string_lossy().into_owned();
        task.dependencies = after.to_vec();
        Ok(self.runner.open(&self.path)?.create(task)?.task)
    }
    /// Tasks that wait for each other, in a folder of their own, so that only
    /// the turn of their chain can hold them. Each one writes its name down.
    fn chain(&self, folder: &str, commands: &[&str]) -> Result<Vec<Id>> {
        self.chain_of("", folder, commands)
    }
    fn chain_of(&self, project: &str, folder: &str, commands: &[&str]) -> Result<Vec<Id>> {
        let cwd = self.dir.join(folder);
        std::fs::create_dir(&cwd)?;
        let mut ids: Vec<Id> = vec![];
        for command in commands {
            let mut task = canopy_scheduler::Task::new(command, command);
            task.cwd = cwd.to_string_lossy().into_owned();
            task.project = project.into();
            task.dependencies = ids.last().copied().into_iter().collect();
            ids.push(self.runner.open(&self.path)?.create(task)?.task);
        }
        Ok(ids)
    }
    fn trace(&self) -> String {
        let trace = std::fs::read_to_string(self.dir.join("trace")).unwrap_or_default();
        trace.split_whitespace().collect::<Vec<_>>().join(" ")
    }
    /// The tasks that wait for a turn, each with a task of the chain before.
    #[cfg(unix)]
    fn behind(&self) -> Result<BTreeMap<Id, Id>> {
        let list = crate::progress::ProgressActionV1::List;
        let list = serde_json::to_value(self.runner.progress(self.path.clone(), list)?)?;
        let rows = list["activity"].as_array().unwrap().iter();
        Ok(rows
            .filter_map(|row| Some((row["id"].as_i64()?, row["behind"].as_i64()?)))
            .collect())
    }
    #[cfg(unix)]
    fn until(&self, id: Id, status: &str) -> Result<()> {
        for _ in 0..200 {
            if self
                .states()?
                .get(&(id as u64))
                .is_some_and(|s| s == status)
            {
                return Ok(());
            }
            thread::sleep(std::time::Duration::from_millis(50));
        }
        anyhow::bail!("Task {id} is not {status}: {:?}", self.states()?)
    }
    /// What the page does when a person removes or saves a task.
    fn board(&self, action: crate::board::BoardActionV1) -> Result<Vec<crate::board::CardV1>> {
        self.runner.board(&self.path, action)
    }
    fn remove(&self, id: Id) -> Result<()> {
        let id = id as u32;
        // A task shows its result a moment before its run is over.
        for _ in 0..100 {
            if self
                .board(crate::board::BoardActionV1::Remove { id })
                .is_ok()
            {
                return Ok(());
            }
            thread::sleep(std::time::Duration::from_millis(10));
        }
        self.board(crate::board::BoardActionV1::Remove { id })?;
        Ok(())
    }
    /// Canopy ends while the task runs, and starts again.
    #[cfg(unix)]
    fn crash(&mut self, id: Id) -> Result<()> {
        let mut db = self.runner.open(&self.path)?;
        let key = head(&db, id)?;
        let run = db.start_selected(Selection::new(vec![key]))?;
        let folder = canopy_orchestration::workspace_identity(&db.task(key)?.cwd)?;
        let paths = BTreeMap::from([(key, folder)]);
        let attempt = db.claim_workspace(run, now(), &paths)?.context("claim")?;
        db.begin_send(attempt, now())?;
        db.acknowledge(attempt, "shell/1", now())?;
        self.runner = Runner::default();
        Ok(())
    }
    fn run(&self, ids: &[Id], at: Option<i64>) -> Result<()> {
        self.start(ids, at, None)
    }
    fn start(&self, ids: &[Id], at: Option<i64>, turns: Option<bool>) -> Result<()> {
        let ids = ids.iter().map(|id| *id as u32).collect();
        let at = at.map(|at| at.to_string());
        self.runner
            .request(self.path.clone(), 1, QueueActionV1::Run { ids, at, turns })?;
        Ok(())
    }
    #[cfg(unix)]
    fn turns(&self, ids: &[Id], turns: bool) -> Result<()> {
        let ids = ids.iter().map(|id| *id as u32).collect();
        self.runner
            .request(self.path.clone(), 1, QueueActionV1::Turns { ids, turns })?;
        Ok(())
    }
    /// The first tasks of the chains that take turns, in the order of the page.
    #[cfg(unix)]
    fn order(&self) -> Result<Vec<Id>> {
        let list = crate::progress::ProgressActionV1::List;
        let list = serde_json::to_value(self.runner.progress(self.path.clone(), list)?)?;
        let rows = list["activity"].as_array().unwrap().iter();
        let mut turns: Vec<_> = rows
            .filter_map(|row| Some((row["turn"].as_u64()?, row["id"].as_i64()?)))
            .collect();
        turns.sort();
        turns.dedup_by_key(|(turn, _)| *turn);
        Ok(turns.into_iter().map(|(_, id)| id).collect())
    }
    /// The line of a task on the page.
    fn summary(&self, id: Id) -> Result<String> {
        let list = crate::progress::ProgressActionV1::List;
        let list = serde_json::to_value(self.runner.progress(self.path.clone(), list)?)?;
        let rows = list["activity"].as_array().unwrap();
        let row = rows.iter().find(|row| row["id"] == id).context("No row")?;
        Ok(row["summary"].as_str().unwrap().to_owned())
    }
    /// The status of each task, once nothing runs.
    fn settle(&self) -> Result<BTreeMap<u64, String>> {
        for _ in 0..200 {
            if !self.runner.shared.work.lock().unwrap().driving {
                break;
            }
            thread::sleep(std::time::Duration::from_millis(50));
        }
        self.states()
    }
    fn states(&self) -> Result<BTreeMap<u64, String>> {
        let list = crate::progress::ProgressActionV1::List;
        let list = serde_json::to_value(self.runner.progress(self.path.clone(), list)?)?;
        let rows = list["activity"].as_array().unwrap().iter();
        Ok(rows
            .map(|row| {
                (
                    row["id"].as_u64().unwrap(),
                    row["status"].as_str().unwrap().to_owned(),
                )
            })
            .collect())
    }
}
#[cfg(test)]
impl Drop for Page {
    fn drop(&mut self) {
        self.runner.shutdown();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}
#[cfg(test)]
fn states(expected: &[(u64, &str)]) -> BTreeMap<u64, String> {
    expected
        .iter()
        .map(|(id, s)| (*id, s.to_string()))
        .collect()
}

// `cd ready` fails until the folder exists, in sh and in cmd.
#[test]
fn a_chain_waits_for_a_failed_task_and_goes_on_after_a_retry() -> Result<()> {
    let page = Page::new("chain")?;
    let first = page.add("cd ready", &[])?;
    let second = page.add("echo second>>trace", &[first])?;
    let free = page.add("echo free", &[])?;
    page.run(&[second, first, free], None)?;
    assert_eq!(
        page.settle()?,
        states(&[(1, "failed"), (2, "queued"), (3, "done")])
    );
    assert!(!page.dir.join("trace").exists());

    std::fs::create_dir(page.dir.join("ready"))?;
    // A task can join the queue at any time.
    let third = page.add("echo third>>trace", &[second])?;
    page.run(&[third], None)?;
    page.run(&[first], None)?;
    let done = states(&[(1, "done"), (2, "done"), (3, "done"), (4, "done")]);
    assert_eq!(page.settle()?, done);
    let trace = std::fs::read_to_string(page.dir.join("trace"))?;
    assert_eq!(
        trace.lines().map(str::trim).collect::<Vec<_>>(),
        ["second", "third"]
    );
    Ok(())
}

#[test]
fn a_person_can_accept_a_result_and_the_chain_goes_on() -> Result<()> {
    let page = Page::new("accept")?;
    let first = page.add("cd ready", &[])?;
    let second = page.add("echo second", &[first])?;
    assert!(page.runner.accept(&page.path, first).is_err());
    page.run(&[first, second], None)?;
    page.settle()?;
    assert!(page.runner.accept(&page.path, second).is_err());
    page.runner.accept(&page.path, first)?;
    assert_eq!(page.settle()?, states(&[(1, "done"), (2, "done")]));
    Ok(())
}

// The person stops an agent, and finishes its work in a terminal.
#[cfg(unix)]
#[test]
fn a_person_can_accept_a_task_that_they_stopped() -> Result<()> {
    let page = Page::new("stop-accept")?;
    let first = page.add("touch started; sleep 60", &[])?;
    let next = page.add("echo next", &[first])?;
    let last = page.add("echo last", &[next])?;
    page.run(&[first, next, last], None)?;
    for _ in 0..200 {
        if page.dir.join("started").exists() {
            break;
        }
        thread::sleep(std::time::Duration::from_millis(50));
    }
    assert!(page.runner.accept(&page.path, first).is_err());
    let ids = vec![first as u32];
    page.runner
        .request(page.path.clone(), 1, QueueActionV1::Stop { ids })?;
    let left = page.settle()?;
    assert_eq!([&left[&2], &left[&3]], ["queued", "queued"]);
    page.runner.accept(&page.path, first)?;
    assert_eq!(
        page.settle()?,
        states(&[(1, "done"), (2, "done"), (3, "done")])
    );
    Ok(())
}

#[test]
fn a_start_time_holds_a_task_until_it_is_stopped_or_due() -> Result<()> {
    let page = Page::new("later")?;
    let later = page.add("echo later", &[])?;
    let now_task = page.add("echo now", &[])?;
    page.run(&[later], Some(now() + 3_600_000))?;
    page.run(&[now_task], None)?;
    for _ in 0..100 {
        if page.states()?.get(&2).is_some_and(|s| s == "done") {
            break;
        }
        thread::sleep(std::time::Duration::from_millis(50));
    }
    assert_eq!(page.states()?, states(&[(1, "queued"), (2, "done")]));
    let ids = vec![later as u32];
    page.runner
        .request(page.path.clone(), 1, QueueActionV1::Stop { ids })?;
    assert_eq!(page.settle()?, states(&[(2, "done")]));
    // A person can choose another time while it waits.
    page.run(&[later], Some(now() + 3_600_000))?;
    page.run(&[later], Some(now() + 1))?;
    assert_eq!(page.settle()?, states(&[(1, "done"), (2, "done")]));
    Ok(())
}

#[test]
fn tasks_in_the_queue_run_in_their_new_order() -> Result<()> {
    let page = Page::new("swap")?;
    let swap = |one: Id, other: Id| {
        page.board(serde_json::from_value(serde_json::json!({
            "kind": "swap",
            "task": { "id": one, "revision": 1 },
            "with": { "id": other, "revision": 1 },
        }))?)
    };
    let slow = if cfg!(windows) {
        "echo a>>trace & ping -n 4 127.0.0.1 >nul"
    } else {
        "echo a>>trace; sleep 3"
    };
    let a = page.add(slow, &[])?;
    let b = page.add("echo b>>trace", &[a])?;
    let c = page.add("echo c>>trace", &[b])?;
    page.run(&[a, b, c], None)?;
    // The first one is in use from here on, also before its command starts.
    for _ in 0..100 {
        if page
            .runner
            .shared
            .work
            .lock()
            .unwrap()
            .live
            .contains_key(&a)
        {
            break;
        }
        thread::sleep(std::time::Duration::from_millis(5));
    }
    assert!(swap(b, a).unwrap_err().to_string().ends_with("has started"));
    swap(c, b)?;
    let done = states(&[(1, "done"), (2, "done"), (3, "done")]);
    assert_eq!(page.settle()?, done);
    let trace = std::fs::read_to_string(page.dir.join("trace"))?;
    let trace: Vec<_> = trace.lines().map(str::trim).collect();
    assert_eq!(trace, ["a", "c", "b"]);
    Ok(())
}

#[cfg(target_os = "macos")]
#[test]
fn one_task_can_stop_while_another_runs_on() -> Result<()> {
    let page = Page::new("stop")?;
    let slow = page.add("touch started; sleep 60", &[])?;
    page.run(&[slow], None)?;
    for _ in 0..100 {
        if page.dir.join("started").exists() {
            break;
        }
        thread::sleep(std::time::Duration::from_millis(50));
    }
    // It waits for the folder that the first task holds.
    let next = page.add("echo next", &[])?;
    page.run(&[next], None)?;
    assert_eq!(page.states()?, states(&[(1, "running"), (2, "queued")]));
    assert!(page.runner.idle(slow).is_err());
    let ids = vec![slow as u32];
    page.runner
        .request(page.path.clone(), 1, QueueActionV1::Stop { ids })?;
    assert_eq!(page.settle()?, states(&[(1, "cancelled"), (2, "done")]));
    Ok(())
}

#[test]
fn a_task_that_can_never_run_is_refused_by_name() -> Result<()> {
    let page = Page::new("refuse")?;
    let mut db = page.runner.open(&page.path)?;
    let mut task = canopy_scheduler::Task::new("Lost", "echo never");
    let folder = page.dir.join("missing").to_string_lossy().into_owned();
    task.cwd = folder.clone();
    db.create(task)?;
    let error = page.run(&[1], None).unwrap_err();
    assert_eq!(
        format!("{error:#}"),
        format!("“Lost” cannot run: The folder {folder} does not exist. Choose another one")
    );
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&page.dir, &folder)?;
        let error = format!("{:#}", page.run(&[1], None).unwrap_err());
        assert!(error.contains(&format!("The folder {folder} is behind a link.")));
    }
    assert!(page.states()?.is_empty());
    Ok(())
}

#[test]
fn removing_or_editing_what_a_task_waits_for_lets_it_start() -> Result<()> {
    let page = Page::new("free")?;
    let failed = page.add("cd ready", &[])?;
    let next = page.add("echo next", &[failed])?;
    let last = page.add("echo last", &[failed])?;
    page.run(&[failed, next, last], None)?;
    page.settle()?;
    let cards = page.board(crate::board::BoardActionV1::List)?;
    let mut draft = serde_json::to_value(&cards[1])?["draft"].take();
    draft["dependencies"] = serde_json::json!([]);
    page.board(serde_json::from_value(serde_json::json!({
        "kind": "save", "id": next, "revision": 1, "draft": draft
    }))?)?;
    let free = states(&[(1, "failed"), (2, "done"), (3, "queued")]);
    assert_eq!(page.settle()?, free);
    page.remove(failed)?;
    // A removed task is not a reason to look at the page.
    assert_eq!(page.settle()?, states(&[(2, "done"), (3, "done")]));
    Ok(())
}

#[test]
fn a_changed_task_needs_the_person_while_another_one_waits_for_it() -> Result<()> {
    let page = Page::new("changed")?;
    let first = page.add("echo first", &[])?;
    let next = page.add("echo next", &[first])?;
    let save = |revision| -> Result<()> {
        let cards = page.board(crate::board::BoardActionV1::List)?;
        let draft = serde_json::to_value(&cards[0])?["draft"].take();
        page.board(serde_json::from_value(serde_json::json!({
            "kind": "save", "id": first, "revision": revision, "draft": draft
        }))?)?;
        Ok(())
    };
    page.run(&[first], None)?;
    page.settle()?;
    save(1)?;
    assert_eq!(page.settle()?, states(&[(1, "stale")]));
    page.run(&[next], None)?;
    assert_eq!(page.settle()?, states(&[(1, "changed"), (2, "queued")]));
    let done = states(&[(1, "done"), (2, "done")]);
    page.run(&[first], None)?;
    assert_eq!(page.settle()?, done);
    // The person can also keep the result that it has.
    save(2)?;
    // Only the one that changed says so.
    let both = states(&[(1, "stale"), (2, "stale")]);
    assert_eq!(page.settle()?, both);
    assert_eq!(page.summary(first)?, "Changed since it ran");
    assert_eq!(page.summary(next)?, "Out of date");
    page.run(&[next], None)?;
    assert_eq!(page.settle()?, states(&[(1, "changed"), (2, "queued")]));
    page.runner.accept(&page.path, first)?;
    assert_eq!(page.settle()?, done);
    // Another run of the first one makes the result after it old as well.
    page.run(&[first], None)?;
    assert_eq!(page.settle()?, states(&[(1, "done"), (2, "stale")]));
    assert_eq!(page.summary(next)?, "Out of date");
    Ok(())
}

#[test]
fn a_task_that_nobody_runs_needs_the_person_while_another_one_waits_for_it() -> Result<()> {
    let page = Page::new("holds")?;
    let slow = if cfg!(windows) {
        "echo now>started & ping -n 30 127.0.0.1 >NUL"
    } else {
        "touch started; sleep 30"
    };
    let slow = page.add(slow, &[])?;
    let middle = page.add("echo middle", &[slow])?;
    let last = page.add("echo last", &[middle])?;
    page.run(&[slow, middle, last], None)?;
    for _ in 0..200 {
        let runs = page.states()?.get(&1).is_some_and(|s| s == "running");
        if runs && page.dir.join("started").exists() {
            break;
        }
        thread::sleep(std::time::Duration::from_millis(50));
    }
    let stop = |id: Id| {
        let ids = vec![id as u32];
        page.runner
            .request(page.path.clone(), 1, QueueActionV1::Stop { ids })
    };
    // It never ran, and the last one still waits for it.
    stop(middle)?;
    let left = [(1, "running"), (2, "unstarted"), (3, "queued")];
    assert_eq!(page.states()?, states(&left));
    // This one waits in the queue again, so the one before it is the reason.
    page.run(&[middle], None)?;
    stop(slow)?;
    let held = [(1, "stopped"), (2, "queued"), (3, "queued")];
    assert_eq!(page.settle()?, states(&held));
    // With nothing after it in the queue, it is only stopped.
    stop(middle)?;
    stop(last)?;
    assert_eq!(page.settle()?, states(&[(1, "cancelled")]));
    Ok(())
}

#[cfg(unix)]
#[test]
fn a_task_cut_off_by_a_crash_waits_for_the_person_and_can_be_removed() -> Result<()> {
    let mut page = Page::new("cut")?;
    let cut = page.add("echo cut", &[])?;
    let next = page.add("echo next", &[cut])?;
    page.crash(cut)?;
    assert_eq!(page.states()?, states(&[(1, "review")]));
    let error = page.run(&[cut, next], None).unwrap_err();
    assert_eq!(error.to_string(), "Check how “echo cut” ended first");
    page.run(&[next], None)?;
    assert_eq!(page.settle()?, states(&[(1, "review"), (2, "queued")]));
    // Its folder is free again, also for tasks that did not wait for it.
    page.remove(cut)?;
    assert_eq!(page.settle()?, states(&[(2, "done")]));
    Ok(())
}

#[cfg(unix)]
#[test]
fn a_person_can_accept_a_task_cut_off_by_a_crash_after_a_check() -> Result<()> {
    let mut page = Page::new("cut-accept")?;
    let cut = page.add("echo cut", &[])?;
    let next = page.add("echo next", &[cut])?;
    page.crash(cut)?;
    page.run(&[next], None)?;
    assert!(page.runner.accept(&page.path, cut).is_err());
    let attempt = page.runner.open(&page.path)?.attempt_ids(cut)?[0] as u32;
    let checked = crate::run_control::ControlActionV1::Confirm { attempt };
    page.runner.control(page.path.clone(), checked, 1)?;
    page.runner.accept(&page.path, cut)?;
    assert_eq!(page.settle()?, states(&[(1, "done"), (2, "done")]));
    Ok(())
}

#[test]
fn a_task_that_used_a_removed_one_says_when_that_result_is_old() -> Result<()> {
    let page = Page::new("old")?;
    let first = page.add("echo first", &[])?;
    let middle = page.add("echo middle", &[first])?;
    let last = page.add("echo last", &[middle])?;
    page.run(&[first, middle, last], None)?;
    page.settle()?;
    page.remove(middle)?;
    page.run(&[last], None)?;
    assert_eq!(page.settle()?, states(&[(1, "done"), (3, "done")]));
    page.run(&[first], None)?;
    page.settle()?;
    page.run(&[last], None)?;
    assert_eq!(page.settle()?, states(&[(1, "done"), (3, "failed")]));
    Ok(())
}

// Each command writes down that it ran. `cd ..` and `&&` work in sh and in cmd.
#[test]
fn chains_run_one_after_the_other_in_the_order_of_the_request() -> Result<()> {
    let page = Page::new("turns")?;
    let a = page.chain("a", &["cd ..&&echo a1 >>trace", "cd ..&&echo a2 >>trace"])?;
    let b = page.chain("b", &["cd ..&&echo b1 >>trace", "cd ..&&echo b2 >>trace"])?;
    let c = page.chain("c", &["cd ..&&echo c1 >>trace"])?;
    page.start(&[b[0], a[0], c[0], a[1], b[1]], None, Some(true))?;
    page.settle()?;
    assert_eq!(page.trace(), "b1 b2 a1 a2 c1");
    // The next run has its own order.
    page.start(&[a[0], c[0], b[0]], None, Some(true))?;
    page.settle()?;
    assert_eq!(page.trace(), "b1 b2 a1 a2 c1 a1 c1 b1");
    Ok(())
}

#[test]
fn a_chain_that_fails_gives_its_turn_to_the_next_one() -> Result<()> {
    let page = Page::new("give")?;
    let a = page.chain("a", &["cd ready&&echo a1", "cd ..&&echo a2 >>trace"])?;
    let b = page.chain("b", &["cd ..&&echo b1 >>trace", "cd ..&&echo b2 >>trace"])?;
    let c = page.chain("c", &["cd ..&&echo c1 >>trace"])?;
    page.start(&[a, b, c].concat(), None, Some(true))?;
    let left = [(1, "failed"), (2, "queued"), (3, "done"), (4, "done")];
    let left = states(&[&left[..], &[(5, "done")]].concat());
    assert_eq!(page.settle()?, left);
    assert_eq!(page.trace(), "b1 b2 c1");
    Ok(())
}

#[test]
fn chains_take_turns_from_a_start_time_also_after_one_that_cannot_start() -> Result<()> {
    let page = Page::new("evening")?;
    let a = page.chain("a", &["cd ..&&echo a1 >>trace"])?;
    let b = page.chain("b", &["cd ..&&echo b1 >>trace", "cd ..&&echo b2 >>trace"])?;
    let c = page.chain("c", &["cd ..&&echo c1 >>trace"])?;
    let d = page.chain("d", &["cd ..&&echo d1 >>trace"])?;
    let ids = [a[0], b[0], c[0], b[1]];
    page.start(&ids, Some(now() + 2_000), Some(true))?;
    // Saved after the request, so only the start finds that it cannot run.
    let cards = page.board(crate::board::BoardActionV1::List)?;
    let mut draft = serde_json::to_value(&cards[0])?["draft"].take();
    draft["checks"] = serde_json::json!(["unknown"]);
    page.board(serde_json::from_value(serde_json::json!({
        "kind": "save", "id": a[0], "revision": 1, "draft": draft
    }))?)?;
    // A chain that is not due does not hold one that is.
    page.start(&d, None, Some(true))?;
    let ended = page.settle()?;
    assert_eq!(ended[&1], "failed", "{ended:?}");
    assert_eq!(page.trace(), "d1 b1 b2 c1");
    Ok(())
}

#[cfg(all(test, unix))]
const WAIT: &str = "until [ -e ../go ]; do sleep 0.02; done; echo wait >>../trace";

#[cfg(unix)]
#[test]
fn a_chain_that_needed_the_person_gets_the_turn_after_the_one_that_runs() -> Result<()> {
    let page = Page::new("accepted")?;
    let a = page.chain("a", &["cd ready", "echo a2 >>../trace"])?;
    let b = page.chain("b", &["cd ready", "echo b2 >>../trace"])?;
    let c = page.chain("c", &["cd ready && echo c1 >>../../trace"])?;
    let d = page.chain("d", &[WAIT, "echo d2 >>../trace"])?;
    let e = page.chain("e", &["echo e1 >>../trace"])?;
    page.start(&[&a[..], &b, &c, &d, &e].concat(), None, Some(true))?;
    page.until(d[0], "running")?;
    // Only a task that could start says that it waits for a turn.
    assert_eq!(page.behind()?, BTreeMap::from([(e[0], d[0])]));
    page.runner.accept(&page.path, a[0])?;
    assert_eq!(page.behind()?, BTreeMap::from([(a[1], d[0]), (e[0], a[1])]));
    // Another project has its own line, and a task alone is in none.
    let other = page.chain_of("Other", "other", &["echo other"])?;
    page.start(&other, None, Some(true))?;
    page.until(other[0], "done")?;
    let alone = page.chain("alone", &["echo alone"])?;
    page.start(&alone, None, Some(false))?;
    page.until(alone[0], "done")?;
    assert_eq!(page.states()?[&(a[1] as u64)], "queued");
    // To run it again is like to accept it, also when it is the last task.
    std::fs::create_dir(page.dir.join("c/ready"))?;
    page.run(&c, None)?;
    // The task that ran alone counts until the runner has let it go.
    let order = BTreeMap::from([(a[1], d[0]), (c[0], a[1]), (e[0], c[0])]);
    for _ in 0..200 {
        if page.behind()? == order {
            break;
        }
        thread::sleep(std::time::Duration::from_millis(50));
    }
    assert_eq!(page.behind()?, order);
    std::fs::write(page.dir.join("go"), "")?;
    page.settle()?;
    assert_eq!(page.trace(), "wait d2 a2 c1 e1");
    assert_eq!(page.states()?[&(b[1] as u64)], "queued");
    assert_eq!(page.behind()?, BTreeMap::new());
    Ok(())
}

#[cfg(unix)]
#[test]
fn a_chain_that_is_stopped_gives_its_turn_to_the_next_one() -> Result<()> {
    let page = Page::new("stopped")?;
    let a = page.chain("a", &["sleep 60", "echo a2 >>../trace"])?;
    let b = page.chain("b", &["echo b1 >>../trace"])?;
    let c = page.chain("c", &["echo c1 >>../trace"])?;
    page.start(&[&a[..], &b, &c].concat(), None, Some(true))?;
    page.until(a[0], "running")?;
    let stop = |ids: &[Id]| {
        let ids = ids.iter().map(|id| *id as u32).collect();
        let stop = QueueActionV1::Stop { ids };
        page.runner.request(page.path.clone(), 1, stop)
    };
    stop(&b)?;
    assert_eq!(page.behind()?, BTreeMap::from([(c[0], a[0])]));
    stop(&a)?;
    let ended = states(&[(1, "cancelled"), (4, "done")]);
    assert_eq!(page.settle()?, ended);
    assert_eq!(page.trace(), "c1");
    Ok(())
}

#[cfg(unix)]
#[test]
fn a_chain_keeps_its_turn_while_another_task_uses_its_folder() -> Result<()> {
    let page = Page::new("folder")?;
    let a = page.chain("a", &["echo a1 >>../trace"])?;
    let b = page.chain("b", &["echo b1 >>../trace"])?;
    let mut task = canopy_scheduler::Task::new("Other", WAIT);
    task.project = "Other".into();
    task.cwd = page.dir.join("a").to_string_lossy().into_owned();
    let other = page.runner.open(&page.path)?.create(task)?.task;
    page.start(&[other], None, Some(false))?;
    page.until(other, "running")?;
    page.start(&[&a[..], &b].concat(), None, Some(true))?;
    assert_eq!(page.behind()?, BTreeMap::from([(b[0], a[0])]));
    std::fs::write(page.dir.join("go"), "")?;
    page.settle()?;
    assert_eq!(page.trace(), "wait a1 b1");
    Ok(())
}

#[cfg(unix)]
#[test]
fn a_task_can_join_the_chain_that_runs_or_start_by_itself() -> Result<()> {
    let page = Page::new("join")?;
    let a = page.chain("a", &[WAIT])?;
    let b = page.chain("b", &["echo b1 >>../trace"])?;
    let alone = page.chain("alone", &["echo alone >>../trace"])?;
    page.start(&[&a[..], &b].concat(), None, Some(true))?;
    page.until(a[0], "running")?;
    // The page asks for this when a person runs one task from its panel.
    page.start(&alone, None, Some(false))?;
    page.until(alone[0], "done")?;
    // A new task after one that runs, and one after a task that waits.
    let next = page.add("echo next >>trace", &a)?;
    let last = page.add("echo last >>trace", &b)?;
    page.run(&[next], None)?;
    page.run(&[last], None)?;
    assert_eq!(page.behind()?, BTreeMap::from([(b[0], a[0])]));
    std::fs::write(page.dir.join("go"), "")?;
    page.settle()?;
    assert_eq!(page.trace(), "alone wait next b1 last");
    Ok(())
}

#[cfg(unix)]
#[test]
fn chains_that_take_turns_wait_for_the_ones_that_already_run_or_wait() -> Result<()> {
    let page = Page::new("already")?;
    let a = page.chain("a", &[WAIT, "echo a2 >>../trace"])?;
    let b = page.chain("b", &["echo b1 >>../trace"])?;
    let c = page.chain("c", &["echo c1 >>../trace"])?;
    let d = page.chain("d", &["echo d1 >>../trace"])?;
    let other = page.chain_of("Other", "other", &[WAIT])?;
    // These start without turns: one from a run of all, one for later.
    page.start(&[&a[..], &other].concat(), None, Some(false))?;
    page.start(&d, Some(now() + 3_000), Some(false))?;
    page.until(a[0], "running")?;
    page.until(other[0], "running")?;
    page.start(&[&b[..], &c].concat(), None, Some(true))?;
    // The one for later holds nobody before its time, and then has its turn.
    let behind = [(b[0], a[0]), (c[0], b[0]), (d[0], a[0])];
    assert_eq!(page.behind()?, BTreeMap::from(behind));
    thread::sleep(std::time::Duration::from_millis(3_100));
    assert_eq!(page.states()?[&(d[0] as u64)], "queued");
    std::fs::write(page.dir.join("go"), "")?;
    page.settle()?;
    let trace = page.trace().replacen("wait ", "", 1);
    assert_eq!(trace, "wait a2 d1 b1 c1");
    Ok(())
}

#[cfg(unix)]
#[test]
fn a_chain_that_failed_or_was_stopped_or_cut_off_holds_nobody() -> Result<()> {
    let mut page = Page::new("holds")?;
    let cut = page.chain("cut", &["echo cut"])?;
    page.crash(cut[0])?;
    let a = page.chain("a", &["exit 1", "echo a2 >>../trace"])?;
    let b = page.chain("b", &["sleep 60", "echo b2 >>../trace"])?;
    let c = page.chain("c", &["echo c1 >>../trace"])?;
    let d = page.chain("d", &["echo d1 >>../trace"])?;
    page.start(&[&a[..], &b].concat(), None, Some(false))?;
    page.until(a[0], "failed")?;
    page.until(b[0], "running")?;
    page.start(&[&c[..], &d].concat(), None, Some(true))?;
    assert_eq!(page.behind()?, BTreeMap::from([(c[0], b[0]), (d[0], c[0])]));
    let ids = b.iter().map(|id| *id as u32).collect();
    let stop = QueueActionV1::Stop { ids };
    page.runner.request(page.path.clone(), 1, stop)?;
    page.settle()?;
    assert_eq!(page.trace(), "c1 d1");
    // The one that failed has its turn when it can go on.
    page.runner.accept(&page.path, a[0])?;
    page.settle()?;
    assert_eq!(page.trace(), "c1 d1 a2");
    Ok(())
}

#[cfg(unix)]
#[test]
fn the_next_chain_waits_for_a_task_that_started_by_itself() -> Result<()> {
    let page = Page::new("itself")?;
    let a = page.chain("a", &["until [ -e ../first ]; do sleep 0.02; done"])?;
    let b = page.chain("b", &["echo b1 >>../trace"])?;
    let alone = page.chain("alone", &[WAIT])?;
    page.start(&[&a[..], &b].concat(), None, Some(true))?;
    page.until(a[0], "running")?;
    page.start(&alone, None, Some(false))?;
    page.until(alone[0], "running")?;
    std::fs::write(page.dir.join("first"), "")?;
    page.until(a[0], "done")?;
    assert_eq!(page.behind()?, BTreeMap::from([(b[0], alone[0])]));
    std::fs::write(page.dir.join("go"), "")?;
    page.settle()?;
    assert_eq!(page.trace(), "wait b1");
    Ok(())
}

#[cfg(unix)]
#[test]
fn chains_that_wait_for_a_time_can_change_their_turns_until_it_comes() -> Result<()> {
    let page = Page::new("before")?;
    let a = page.chain("a", &["echo a1 >>../trace", "echo a2 >>../trace"])?;
    let b = page.chain("b", &["echo b1 >>../trace"])?;
    let c = page.chain("c", &["echo c1 >>../trace"])?;
    let all = [&a[..], &b, &c].concat();
    page.start(&all, Some(now() + 3_600_000), Some(false))?;
    assert!(page.order()?.is_empty());
    assert_eq!(page.behind()?, BTreeMap::new());
    page.turns(&all, true)?;
    assert_eq!(page.order()?, [a[0], b[0], c[0]]);
    assert_eq!(page.behind()?, BTreeMap::from([(b[0], a[0]), (c[0], b[0])]));
    page.turns(&[c[0], a[0], a[1], b[0]], true)?;
    assert_eq!(page.order()?, [c[0], a[0], b[0]]);
    assert_eq!(page.behind()?, BTreeMap::from([(a[0], c[0]), (b[0], a[0])]));
    page.turns(&all, false)?;
    assert!(page.order()?.is_empty());
    page.turns(&[b[0], c[0], a[0], a[1]], true)?;
    // Another time keeps the turns, and only the time starts the tasks.
    page.run(&all, Some(now() + 7_200_000))?;
    assert_eq!(page.order()?, [b[0], c[0], a[0]]);
    assert!(page.states()?.values().all(|state| state == "queued"));
    assert_eq!(page.trace(), "");
    page.run(&all, None)?;
    page.settle()?;
    assert_eq!(page.trace(), "b1 c1 a1 a2");
    Ok(())
}

#[test]
fn a_new_run_that_comes_as_the_last_one_ends_is_not_lost() -> Result<()> {
    let page = Page::new("rerun")?;
    let id = page.add("echo ready", &[])?;
    page.run(&[id], None)?;
    page.settle()?;
    let runs = || -> Result<usize> { Ok(page.runner.open(&page.path)?.attempt_ids(id)?.len()) };
    assert_eq!(runs()?, 1);
    // The page shows the result a moment before its run lets go.
    let db = page.runner.open(&page.path)?;
    let run = db.attempt(db.attempt_ids(id)?[0])?.run;
    let ending = Live {
        run: Some(run),
        stop: Arc::new(AtomicBool::new(false)),
        folder: None,
        agent: false,
        followed: false,
    };
    let shared = &page.runner.shared;
    shared.work.lock().unwrap().live.insert(id, ending);
    page.run(&[id], None)?;
    let (waits, before) = (page.states()?, runs()?);
    shared.work.lock().unwrap().live.remove(&id);
    shared.changed.notify_all();
    assert_eq!(waits, states(&[(1, "queued")]));
    assert_eq!(before, 1);
    assert_eq!(page.settle()?, states(&[(1, "done")]));
    assert_eq!(runs()?, 2);
    Ok(())
}

#[test]
fn a_chain_keeps_its_turn_from_the_moment_of_its_time() {
    let order = |time| {
        let chain = |id: u32, turn| Chain {
            project: String::new(),
            tasks: [id.into()].into(),
            turn,
        };
        let mut work = Work {
            line: vec![chain(1, true), chain(2, false), chain(3, false)],
            waiting: [1, 2, 3].map(|id: u32| (id.into(), 1000)).into(),
            ..Default::default()
        };
        change_turns(&mut work, &Shared::default(), &[3, 2, 1], time);
        let first = |chain: &Chain| *chain.tasks.iter().next().unwrap();
        work.line.iter().map(first).collect::<Vec<Id>>()
    };
    assert_eq!(order(999), [3, 2, 1]);
    assert_eq!(order(1000), [1, 3, 2]);
}

#[cfg(unix)]
#[test]
fn a_change_of_turns_after_the_time_moves_only_what_still_waits() -> Result<()> {
    let page = Page::new("after")?;
    let a = page.chain("a", &["echo a1 >>../trace", WAIT, "echo a3 >>../trace"])?;
    let b = page.chain("b", &["echo b1 >>../trace"])?;
    let c = page.chain("c", &["echo c1 >>../trace"])?;
    let d = page.chain("d", &["echo d1 >>../trace"])?;
    let all = [&a[..], &b, &c, &d].concat();
    page.start(&all, Some(now() + 200), Some(true))?;
    page.until(a[1], "running")?;
    // The page can still show all of them as they were before the time.
    page.turns(&[&d[..], &c, &a, &b].concat(), true)?;
    assert_eq!(page.order()?, [a[1], d[0], c[0], b[0]]);
    let behind = [(d[0], a[1]), (c[0], d[0]), (b[0], c[0])];
    assert_eq!(page.behind()?, BTreeMap::from(behind));
    // Without turns, one that waits only for its turn starts at once.
    page.turns(&d, false)?;
    page.until(d[0], "done")?;
    std::fs::write(page.dir.join("go"), "")?;
    page.settle()?;
    assert_eq!(page.trace(), "a1 d1 wait a3 c1 b1");
    // All of them are done, so nothing runs again.
    page.turns(&all, true)?;
    page.settle()?;
    assert_eq!(page.trace(), "a1 d1 wait a3 c1 b1");
    Ok(())
}

#[cfg(unix)]
#[test]
fn chains_that_run_together_can_take_turns_without_a_stop_or_a_second_start() -> Result<()> {
    let page = Page::new("midway")?;
    let step = |name: &str| {
        format!("echo {name} >>../trace; until [ -e ../go-{name} ]; do sleep 0.02; done")
    };
    let mut chains = vec![];
    for name in ["a", "b", "c", "d", "e"] {
        let steps = [step(&format!("{name}1")), step(&format!("{name}2"))];
        chains.push(page.chain(name, &[&steps[0], &steps[1]])?);
    }
    let go = |name: &str| std::fs::write(page.dir.join(format!("go-{name}")), "");
    let all = chains.concat();
    page.start(&all, None, Some(false))?;
    for chain in &chains[..4] {
        page.until(chain[0], "running")?;
    }
    let db = page.runner.open(&page.path)?;
    let runs = || -> Result<Vec<usize>> {
        let count = |id: &Id| Ok(db.attempt_ids(*id)?.len());
        all.iter().map(count).collect()
    };
    let mut starts = [1, 0, 1, 0, 1, 0, 1, 0, 0, 0];
    // Each request comes while four tasks run. None of them ends or starts.
    let backwards: Vec<_> = chains.iter().rev().flatten().copied().collect();
    for (ids, on) in [
        (&all, true),
        (&backwards, true),
        (&all, false),
        (&all, true),
    ] {
        page.turns(ids, on)?;
        assert_eq!(runs()?, starts);
        for chain in &chains[..4] {
            assert_eq!(page.states()?[&(chain[0] as u64)], "running");
        }
    }
    // The one that never started goes last, and then before the rest of b.
    assert_eq!(page.behind()?, BTreeMap::from([(all[8], all[6])]));
    go("b1")?;
    page.until(all[2], "done")?;
    let behind = [(all[3], all[0]), (all[8], all[6])];
    assert_eq!(page.behind()?, BTreeMap::from(behind));
    page.turns(&[&chains[4][..], &chains[1]].concat(), true)?;
    let behind = [(all[8], all[0]), (all[3], all[6])];
    assert_eq!(page.behind()?, BTreeMap::from(behind));
    assert_eq!(runs()?, starts);
    // From here on, one chain goes to its end before the next one goes on.
    for name in ["c1", "d1", "a1"] {
        go(name)?;
    }
    for (at, name) in [
        (1, "a2"),
        (8, "e1"),
        (9, "e2"),
        (5, "c2"),
        (7, "d2"),
        (3, "b2"),
    ] {
        page.until(all[at], "running")?;
        starts[at] = 1;
        page.turns(&all[2..], true)?;
        page.turns(
            &[&chains[4][..], &chains[2], &chains[3], &chains[1]].concat(),
            true,
        )?;
        assert_eq!(runs()?, starts);
        go(name)?;
    }
    let ended = page.settle()?;
    assert!(ended.values().all(|state| state == "done"), "{ended:?}");
    assert_eq!(runs()?, [1; 10]);
    let trace = page.trace();
    assert!(trace.ends_with("a2 e1 e2 c2 d2 b2"), "{trace}");
    Ok(())
}

#[cfg(unix)]
#[test]
fn the_rest_of_a_chain_can_go_after_another_one_at_a_later_time() -> Result<()> {
    let page = Page::new("rest")?;
    let a = page.chain("a", &[WAIT, "echo a2 >>../trace"])?;
    let b = page.chain("b", &["echo b1 >>../trace"])?;
    page.start(&a[..1], None, Some(true))?;
    page.until(a[0], "running")?;
    page.start(&[a[1], b[0]], Some(now() + 3_600_000), Some(true))?;
    std::fs::write(page.dir.join("go"), "")?;
    page.until(a[0], "done")?;
    assert_eq!(page.order()?, [a[1], b[0]]);
    page.turns(&[b[0], a[1]], true)?;
    assert_eq!(page.order()?, [b[0], a[1]]);
    page.run(&[a[1], b[0]], None)?;
    page.settle()?;
    assert_eq!(page.trace(), "wait b1 a2");
    Ok(())
}

#[cfg(unix)]
#[test]
fn after_a_restart_the_tasks_are_there_and_none_waits_for_the_time() -> Result<()> {
    let mut page = Page::new("again")?;
    let a = page.chain("a", &["echo a1 >>../trace"])?;
    let b = page.chain("b", &["echo b1 >>../trace"])?;
    let all = [&a[..], &b].concat();
    page.start(&all, Some(now() + 3_600_000), Some(true))?;
    // The page moves a chain in the list too.
    let ids = vec![b[0] as u32, a[0] as u32];
    page.board(crate::board::BoardActionV1::Order { ids })?;
    page.turns(&[b[0], a[0]], true)?;
    page.runner.shutdown();
    page.restart();
    assert_eq!(page.states()?, states(&[(1, "missed"), (2, "missed")]));
    let cards = page.board(crate::board::BoardActionV1::List)?;
    let ids: Vec<_> = cards.iter().map(|card| Id::from(card.id)).collect();
    assert_eq!(ids, [b[0], a[0]]);
    // A page from before the restart starts nothing by itself.
    page.turns(&all, true)?;
    assert_eq!(page.settle()?, states(&[(1, "missed"), (2, "missed")]));
    page.start(&ids, None, Some(true))?;
    page.settle()?;
    assert_eq!(page.trace(), "b1 a1");
    Ok(())
}

#[cfg(test)]
impl Page {
    /// Another start of Canopy, on the same profile.
    fn restart(&mut self) {
        self.runner = Runner::default();
    }
    /// When a task of the page may start.
    fn starts(&self, id: Id) -> Result<String> {
        let list = crate::progress::ProgressActionV1::List;
        let list = serde_json::to_value(self.runner.progress(self.path.clone(), list)?)?;
        let rows = list["activity"].as_array().unwrap();
        let row = rows.iter().find(|row| row["id"] == id).context("No row")?;
        Ok(row["started"].as_str().unwrap().to_owned())
    }
    fn put_back(&self, at: Option<i64>) -> Result<()> {
        let at = at.map(|at| at.to_string());
        self.runner
            .request(self.path.clone(), 1, QueueActionV1::PutBack { at })?;
        Ok(())
    }
}

#[cfg(test)]
const KILLED: &str = "QUEUE_TEST_FOLDER";
/// The process that the next test kills. It does nothing by itself.
#[test]
fn a_process_with_a_queue_that_is_killed() -> Result<()> {
    let Some(dir) = std::env::var_os(KILLED).map(PathBuf::from) else {
        return Ok(());
    };
    let page = Page {
        path: dir.join("tasks.sqlite"),
        runner: Runner::default(),
        dir,
    };
    let failed = page.add("cd ready", &[])?;
    let next = page.add("echo next>>trace", &[failed])?;
    let last = page.add("echo last>>trace", &[next])?;
    let later = page.add("echo later", &[])?;
    page.run(&[later], Some(4_000_000_000_000))?;
    page.run(&[failed, next, last], None)?;
    while page.states()?.get(&1).is_none_or(|s| s != "failed") {
        thread::sleep(std::time::Duration::from_millis(50));
    }
    std::fs::write(page.dir.join("queued"), "")?;
    loop {
        thread::sleep(std::time::Duration::from_secs(1));
    }
}
#[test]
fn tasks_that_waited_when_canopy_was_killed_wait_for_the_person() -> Result<()> {
    let mut page = Page::new("killed")?;
    let mut canopy = std::process::Command::new(std::env::current_exe()?)
        .args(["--exact", "queue::a_process_with_a_queue_that_is_killed"])
        .env(KILLED, &page.dir)
        .spawn()?;
    for _ in 0..600 {
        if page.dir.join("queued").exists() {
            break;
        }
        thread::sleep(std::time::Duration::from_millis(50));
    }
    canopy.kill()?;
    canopy.wait()?;
    assert!(page.dir.join("queued").exists());

    // Nothing starts by itself. A chain goes on when the person runs the task
    // that it stopped at, and the others still wait for the person.
    let missed = ["missed"; 3];
    let all =
        |first, rest: [&str; 3]| states(&[(1, first), (2, rest[0]), (3, rest[1]), (4, rest[2])]);
    assert_eq!(page.settle()?, all("failed", missed));
    assert!(!page.dir.join("trace").exists());
    std::fs::create_dir(page.dir.join("ready"))?;
    page.run(&[1], None)?;
    assert_eq!(page.settle()?, all("done", ["done", "done", "missed"]));

    page.put_back(None)?;
    for _ in 0..200 {
        if page.states()?[&3] == "done" {
            break;
        }
        thread::sleep(std::time::Duration::from_millis(50));
    }
    let left = states(&[(1, "done"), (2, "done"), (3, "done"), (4, "queued")]);
    assert_eq!(page.states()?, left);
    assert_eq!(page.starts(4)?, "4000000000000");
    let trace = std::fs::read_to_string(page.dir.join("trace"))?;
    let trace: Vec<_> = trace.lines().map(str::trim).collect();
    assert_eq!(trace, ["next", "last"]);

    // Quit keeps the plan as well. The person can say no, for good.
    page.runner.shutdown();
    page.restart();
    assert_eq!(page.states()?[&4], "missed");
    page.put_back(Some(4_000_000_000_001))?;
    assert_eq!(page.starts(4)?, "4000000000001");
    page.runner.shutdown();
    page.restart();
    assert_eq!(page.states()?[&4], "missed");
    page.runner
        .request(page.path.clone(), 1, QueueActionV1::Stop { ids: vec![4] })?;
    page.restart();
    assert!(!page.states()?.contains_key(&4));
    Ok(())
}

// One chain has two starts, and another has a start time of its own.
#[cfg(unix)]
#[test]
fn a_task_that_was_cut_off_takes_its_chain_along() -> Result<()> {
    let mut page = Page::new("along")?;
    let cut = page.add("echo cut", &[])?;
    let beside = page.add("echo beside", &[])?;
    let next = page.add("echo next", &[cut, beside])?;
    let other = page.add("echo other", &[])?;
    let after = page.add("echo after", &[other])?;
    let waited: Vec<_> = [beside, next, other, after]
        .into_iter()
        .map(|id| (id, 1))
        .collect();
    page.crash(cut)?;
    let mut db = page.runner.open(&page.path)?;
    crate::saved_queue::save(&page.path, &db, &waited, &[])?;
    page.restart();
    assert_eq!(page.settle()?[&1], "review");
    let last = db.attempt_ids(cut)?[0];
    db.confirm_interrupted(last, now())?;

    page.runner.accept(&page.path, cut)?;
    let ended = states(&[
        (1, "done"),
        (2, "done"),
        (3, "done"),
        (4, "missed"),
        (5, "missed"),
    ]);
    assert_eq!(page.settle()?, ended);
    // The file does not offer them again.
    page.runner.shutdown();
    page.restart();
    assert_eq!(page.settle()?, ended);
    Ok(())
}

#[test]
fn a_saved_queue_offers_only_what_never_ran() -> Result<()> {
    let mut page = Page::new("offer")?;
    let ids: Vec<_> = ["ran", "claimed", "removed", "waited"]
        .into_iter()
        .map(|name| page.add(&format!("echo {name}"), &[]))
        .collect::<Result<_>>()?;
    let mut db = page.runner.open(&page.path)?;
    let waited: Vec<_> = ids.iter().map(|id| (*id, 1)).collect();
    crate::saved_queue::save(&page.path, &db, &waited, &[])?;
    let file = page.dir.join("queue.json");
    let saved = std::fs::read(&file)?;
    // An older Canopy, which leaves the file as it is, runs one and removes
    // one. The computer stops before another one gets its command.
    page.run(&ids[..1], None)?;
    page.settle()?;
    let run = db.start_selected(Selection::new(vec![head(&db, ids[1])?]))?;
    db.claim_next(run, now())?.context("Not claimed")?;
    db.remove(ids[2])?;
    std::fs::write(&file, saved)?;
    page.restart();
    let offer = states(&[(1, "done"), (2, "missed"), (4, "missed")]);
    assert_eq!(page.states()?, offer);

    // The tasks are in the database, so a damaged file takes none of them.
    for damage in ["", "{", "[]", r#"{"tasks":[{"task":"x"}]}"#] {
        std::fs::write(&file, damage)?;
        page.restart();
        assert_eq!(page.states()?, states(&[(1, "done"), (2, "cancelled")]));
        assert_eq!(page.board(crate::board::BoardActionV1::List)?.len(), 3);
    }
    Ok(())
}

// The end of a run and the stop of it meet at the database, which something
// else holds for a moment.
#[cfg(unix)]
#[test]
fn a_task_that_is_stopped_does_not_look_lost() -> Result<()> {
    let mut page = Page::new("stopped")?;
    let mut ids = vec![];
    for name in ["a", "b", "c", "d"] {
        let cwd = page.dir.join(name);
        std::fs::create_dir(&cwd)?;
        let mut task = canopy_scheduler::Task::new(name, "touch started; sleep 60");
        task.cwd = cwd.to_string_lossy().into_owned();
        ids.push(page.runner.open(&page.path)?.create(task)?.task);
    }
    for _ in 0..3 {
        page.run(&ids, None)?;
        for name in ["a", "b", "c", "d"] {
            let started = page.dir.join(name).join("started");
            for _ in 0..200 {
                if started.exists() {
                    break;
                }
                thread::sleep(std::time::Duration::from_millis(50));
            }
            std::fs::remove_file(started)?;
        }
        let mut db = Store::open(&page.path)?;
        let (held, holds) = std::sync::mpsc::channel();
        thread::scope(|scope| -> Result<()> {
            // The clock of a send is read while the database is held.
            let hold = scope.spawn(move || {
                db.begin_send_at(0, || {
                    let _ = held.send(());
                    thread::sleep(std::time::Duration::from_millis(600));
                    now()
                })
            });
            holds.recv()?;
            page.runner.shutdown();
            hold.join().unwrap()?;
            Ok(())
        })?;
        page.restart();
        let stopped = states(&[1, 2, 3, 4].map(|id| (id, "cancelled")));
        assert_eq!(page.states()?, stopped);
    }
    Ok(())
}

#[test]
fn chains_keep_their_turns_when_canopy_starts_again() -> Result<()> {
    let mut page = Page::new("turns-again")?;
    let a = page.chain("a", &["cd ..&&echo a1 >>trace", "cd ..&&echo a2 >>trace"])?;
    let b = page.chain("b", &["cd ..&&echo b1 >>trace", "cd ..&&echo b2 >>trace"])?;
    let c = page.chain("c", &["cd ..&&echo c1 >>trace"])?;
    let later = now() + 3_600_000;
    page.start(&[&b[..], &a, &c].concat(), Some(later), Some(true))?;
    page.runner.shutdown();
    // The time is over when the person comes back.
    let file = page.dir.join("queue.json");
    let saved = std::fs::read_to_string(&file)?;
    std::fs::write(&file, saved.replace(&later.to_string(), "1"))?;
    page.restart();
    let missed = states(&[1, 2, 3, 4, 5].map(|id| (id, "missed")));
    assert_eq!(page.states()?, missed);
    page.put_back(None)?;
    page.settle()?;
    assert_eq!(page.trace(), "b1 b2 a1 a2 c1");
    Ok(())
}
