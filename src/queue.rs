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

/// How many tasks run at the same time.
const PLACES: usize = 4;

#[derive(Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum QueueActionV1 {
    /// Each task starts when the tasks before it are done, and not before
    /// `at`, in milliseconds since 1970.
    Run { ids: Vec<u32>, at: Option<String> },
    /// Take tasks out of the queue and stop the ones that run.
    Stop { ids: Vec<u32> },
    /// Put the tasks that never ran because Canopy closed back in the queue, in
    /// their old order. Each keeps its start time, and none starts before `at`.
    PutBack { at: Option<String> },
}

struct Live {
    run: Option<Id>,
    stop: Arc<AtomicBool>,
    folder: PathBuf,
    agent: bool,
}
#[derive(Default)]
struct Work {
    waiting: Vec<(Id, i64)>,
    live: BTreeMap<Id, Live>,
    /// The tasks that waited when Canopy closed, in order, each with its start
    /// time. The person says whether they still run.
    missed: Vec<(Id, i64)>,
    /// What the file of the queue has now.
    saved: Vec<(Id, i64)>,
    /// Why a task could not start, until it is asked to run again.
    problems: BTreeMap<Id, String>,
    driver: Option<JoinHandle<()>>,
    driving: bool,
    stopped: bool,
}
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
        if left == self.saved {
            return;
        }
        match crate::saved_queue::save(path, db, &left) {
            Ok(()) => self.saved = left,
            // The tasks run all the same. The next change tries again.
            Err(error) => eprintln!("The queue was not saved: {error:#}"),
        }
    }
}
/// What the page shows about tasks that wait or run now.
#[derive(Default)]
pub struct Now {
    pub waiting: BTreeMap<Id, i64>,
    pub missed: BTreeMap<Id, i64>,
    pub live: BTreeSet<Id>,
    pub runs: BTreeSet<Id>,
    pub problems: BTreeMap<Id, String>,
}

/// Runs each task by itself, in a run of one. A chain is only the rule that a
/// task waits for the tasks before it, so work can join, stop and start again
/// while other tasks run.
#[derive(Default)]
pub struct Runner {
    pub(crate) owners: Mutex<BTreeMap<String, u32>>,
    initialized: Mutex<bool>,
    work: Arc<(Mutex<Work>, Condvar)>,
}
pub(crate) fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
const PREFIX: &str = "stdout contains:";
/// Refuse a task that could never run, before it waits in the queue.
fn validate(task: &canopy_scheduler::Task) -> Result<()> {
    canopy_orchestration::workspace_identity(&task.cwd)
        .context("Choose a folder that exists, by its full path")?;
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

/// The pins for a task whose earlier tasks are all done and whose folder is
/// free. Nothing yet for a task that has to wait.
fn ready(
    db: &Store,
    key: Key,
    task: &canopy_scheduler::Task,
    work: &Work,
) -> Result<Option<(Selection, PathBuf)>> {
    let mut selection = Selection::new(vec![key]);
    for source in task.prerequisites() {
        if work.live.contains_key(&source) || work.waiting.iter().any(|(id, _)| *id == source) {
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
    let folder = canopy_orchestration::workspace_identity(&task.cwd)?;
    // A task that just started has not claimed its folder in the store yet.
    let (path, agent) = (Path::new(&folder), task.provider != "shell");
    if work.live.values().any(|live| {
        !(agent && live.agent) && (path.starts_with(&live.folder) || live.folder.starts_with(path))
    }) {
        return Ok(None);
    }
    Ok(db
        .folder_free(&folder, agent)?
        .then_some((selection, folder.into())))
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

fn execute(path: &Path, id: Id, cancel: &AtomicBool) -> Result<()> {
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
        let result = execute_once(path, id, cancel);
        if result.is_err() && db.dispatch(id)? == canopy_scheduler::Dispatch::Reserved {
            if db.run_state(run)? == canopy_scheduler::RunState::Paused {
                continue;
            }
            db.withdraw_unsent(id)?;
        }
        return result;
    }
}
fn execute_once(path: &Path, id: Id, cancel: &AtomicBool) -> Result<()> {
    let mut db = Store::open(path)?;
    let task = db.task(db.attempt(id)?.key)?;
    #[cfg(windows)]
    if task.provider == "codex" {
        return crate::managed::execute(&mut db, id, cancel);
    }
    #[cfg(target_os = "macos")]
    if task.provider != "shell" {
        return execute_agent(&mut db, id, cancel, &task.provider);
    }
    let dispatcher = Dispatcher::with_clock(now);
    #[cfg(target_os = "macos")]
    let dispatcher = dispatcher.with_path(crate::agents::path());
    let report = dispatcher
        .run_shell(&mut db, id, now(), cancel)?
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
    ensure!(
        matches!(
            complete_shell(&mut db, &report, now(), &checks)?,
            Completion::Recorded(_)
        ),
        "Outcome requires review"
    );
    Ok(())
}
#[cfg(target_os = "macos")]
fn execute_agent(db: &mut Store, id: Id, cancel: &AtomicBool, provider: &str) -> Result<()> {
    let agent = crate::agents::find(provider);
    let report = Dispatcher::with_clock(now).run_agent(db, id, now(), cancel, agent, |step| {
        crate::agents::set_doing(id, Some(step))
    });
    crate::agents::set_doing(id, None);
    let report = report?.context("Agent not started")?;
    ensure!(
        matches!(
            canopy_orchestration::complete_agent(db, &report, now())?,
            Completion::Recorded(_)
        ),
        "Outcome requires review"
    );
    Ok(())
}
fn drive(db: &mut Store, path: &Path, run: Id, cancel: &AtomicBool) -> Result<()> {
    thread::scope(|scope| -> Result<()> {
        let (sender, receiver) = std::sync::mpsc::channel();
        let mut running = 0usize;
        let mut rechecked = false;
        let mut paths = std::collections::BTreeMap::new();
        for key in db.selection(run)?.ordered {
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
            while let Some(id) = db.claim_workspace(run, now(), &paths)? {
                rechecked = false;
                let done = sender.clone();
                running += 1;
                scope.spawn(move || {
                    let result = std::panic::catch_unwind(|| execute(path, id, cancel))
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
type Shared = Arc<(Mutex<Work>, Condvar)>;

/// Run one task, then make room for the next.
fn work_on(shared: Shared, path: PathBuf, task: Id, selection: Selection, stop: Arc<AtomicBool>) {
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Result<()> {
        let mut db = Store::open(&path)?;
        let run = db.start_selected(selection)?;
        shared
            .0
            .lock()
            .unwrap()
            .live
            .get_mut(&task)
            .context("Task not listed")?
            .run = Some(run);
        let outcome = drive(&mut db, &path, run, &stop);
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
    let mut work = shared.0.lock().unwrap();
    work.live.remove(&task);
    if let Err(error) = result {
        work.problems.insert(task, format!("{error:#}"));
    }
    shared.1.notify_all();
}

/// Starts waiting tasks until none can start by itself. A task that waits for
/// one that failed stays in the queue, and the next request looks again.
fn dispatch(shared: Shared, path: PathBuf) {
    let mut work = shared.0.lock().unwrap();
    // The computer stays awake while tasks run or wait for their time.
    let _awake = crate::power::acquire(true);
    loop {
        if work.stopped {
            work.waiting.clear();
            for live in work.live.values() {
                live.stop.store(true, Ordering::Release);
            }
            if work.live.is_empty() {
                break;
            }
            work = shared.1.wait(work).unwrap();
            continue;
        }
        // One time for the whole pass, so a task cannot become due unseen.
        let time = now();
        match Store::open(&path) {
            Ok(db) => {
                for (task, at) in work.waiting.clone() {
                    if work.live.len() >= PLACES {
                        break;
                    }
                    if at > time {
                        continue;
                    }
                    let next = head(&db, task).and_then(|key| {
                        let body = db.task(key)?;
                        validate(&body)?;
                        let next = ready(&db, key, &body, &work)?;
                        Ok(next.map(|(selection, folder)| (selection, folder, body.provider)))
                    });
                    let (selection, folder, provider) = match next {
                        Ok(None) => continue,
                        Ok(Some(next)) => next,
                        Err(error) => {
                            work.waiting.retain(|(id, _)| *id != task);
                            work.problems.insert(task, format!("{error:#}"));
                            continue;
                        }
                    };
                    work.waiting.retain(|(id, _)| *id != task);
                    let stop = Arc::new(AtomicBool::new(false));
                    work.live.insert(
                        task,
                        Live {
                            run: None,
                            stop: stop.clone(),
                            folder,
                            agent: provider != "shell",
                        },
                    );
                    let (shared, path) = (shared.clone(), path.clone());
                    thread::spawn(move || work_on(shared, path, task, selection, stop));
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
            .1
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
            let missed = crate::saved_queue::load(path, &db);
            let mut work = self.work.0.lock().unwrap();
            work.saved = missed.clone();
            work.missed = missed;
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
        let mut work = self.work.0.lock().unwrap();
        ensure!(!work.live.contains_key(&task), "Stop the task first");
        work.waiting.retain(|(id, _)| *id != task);
        work.missed.retain(|(id, _)| *id != task);
        work.problems.remove(&task);
        Ok(())
    }
    pub(crate) fn now(&self) -> Now {
        let work = self.work.0.lock().unwrap();
        Now {
            waiting: work.waiting.iter().copied().collect(),
            missed: work.missed.iter().copied().collect(),
            live: work.live.keys().copied().collect(),
            runs: work.live.values().filter_map(|live| live.run).collect(),
            problems: work.problems.clone(),
        }
    }
    pub fn progress(
        &self,
        path: PathBuf,
        action: crate::progress::ProgressActionV1,
    ) -> Result<crate::progress::ProgressV1> {
        let db = self.open(&path)?;
        crate::progress::read(&db, action, || self.now())
    }

    /// True while tasks run or wait for their time. Only Quit on macOS asks.
    #[cfg(target_os = "macos")]
    pub fn active(&self) -> bool {
        self.work.0.lock().unwrap().driving
    }

    pub fn shutdown(&self) {
        let driver = {
            let mut work = self.work.0.lock().unwrap();
            work.stopped = true;
            self.work.1.notify_all();
            work.driver.take()
        };
        if let Some(driver) = driver {
            let _ = driver.join();
        }
    }

    /// Look at the queue again, also after a person settled a task.
    pub(crate) fn wake(&self, path: &Path) {
        let mut work = self.work.0.lock().unwrap();
        if work.stopped || work.waiting.is_empty() {
            return;
        }
        if !work.driving {
            work.driving = true;
            let (shared, path) = (self.work.clone(), path.to_owned());
            work.driver = Some(thread::spawn(move || dispatch(shared, path)));
        }
        self.work.1.notify_all();
    }

    /// A saved or removed task can free the tasks that wait for it.
    pub fn board(
        &self,
        path: &Path,
        action: crate::board::BoardActionV1,
    ) -> Result<Vec<crate::board::CardV1>> {
        let mut store = self.open(path)?;
        if let crate::board::BoardActionV1::Remove { id } = action {
            self.idle(id.into())?;
        }
        let cards = crate::board::apply(&mut store, action)?;
        self.wake(path);
        Ok(cards)
    }

    pub fn request(&self, path: PathBuf, action: QueueActionV1) -> Result<()> {
        let db = self.open(&path)?;
        match action {
            QueueActionV1::Run { ids, at } => {
                let at = at.map_or(Ok(0), |at| at.parse())?;
                for &id in &ids {
                    let task = db.task(head(&db, id.into())?)?;
                    validate(&task).with_context(|| format!("“{}” cannot run", task.title))?;
                }
                let mut work = self.work.0.lock().unwrap();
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
                let ids: Vec<_> = ids.into_iter().map(Id::from).collect();
                work.missed.retain(|(task, _)| !ids.contains(task));
                for &id in &ids {
                    if work.live.contains_key(&id) {
                        continue;
                    }
                    work.problems.remove(&id);
                    match work.waiting.iter_mut().find(|(task, _)| *task == id) {
                        Some(waiting) => waiting.1 = at,
                        None => work.waiting.push((id, at)),
                    }
                }
                go_on(&db, &mut work, &ids, at)?;
                work.save(&db, &path);
                drop(work);
                self.wake(&path);
            }
            QueueActionV1::Stop { ids } => {
                let mut work = self.work.0.lock().unwrap();
                for id in ids.into_iter().map(Id::from) {
                    work.waiting.retain(|(task, _)| *task != id);
                    work.missed.retain(|(task, _)| *task != id);
                    if let Some(live) = work.live.get(&id) {
                        live.stop.store(true, Ordering::Release);
                    }
                }
                work.save(&db, &path);
                self.work.1.notify_all();
            }
            // A task that cannot run any more says so by itself, and does not
            // hold back the others.
            QueueActionV1::PutBack { at } => {
                let at = at.map_or(Ok(0), |at| at.parse())?;
                let mut work = self.work.0.lock().unwrap();
                ensure!(!work.stopped, "Canopy is closing");
                let missed = std::mem::take(&mut work.missed);
                let missed = missed.into_iter().map(|(id, own)| (id, own.max(at)));
                work.waiting.extend(missed);
                work.save(&db, &path);
                drop(work);
                self.wake(&path);
            }
        }
        Ok(())
    }

    /// The person finished the work, or accepts it as it is. The tasks after
    /// this one can start, also those that Canopy closed before.
    pub(crate) fn accept(&self, path: &Path, task: Id) -> Result<()> {
        let mut db = self.open(path)?;
        let mut work = self.work.0.lock().unwrap();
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
    drive(&mut db, &path, run, &AtomicBool::new(false))?;
    assert_eq!(
        std::fs::read_to_string(dir.join("trace"))?
            .lines()
            .collect::<Vec<_>>(),
        ["first", "second"]
    );
    let later = db.start_selected(selection)?;
    let (id, _) = db.claim_next(later, now())?.unwrap();
    drive(&mut db, &path, later, &AtomicBool::new(true))?;
    assert_eq!(db.run_state(later)?, RunState::Cancelled);
    assert!(db.outcome(id)?.is_some());
    drop(db);
    std::fs::remove_dir_all(dir)?;
    Ok(())
}

// Two agents wait for each other's file, so they pass only side by side. The
// shell command after them has the folder to itself and gets both files.
#[cfg(target_os = "macos")]
#[test]
fn agents_share_a_folder_and_pass_their_answers_on() -> Result<()> {
    use canopy_scheduler::{Input, Task};
    use std::os::unix::fs::PermissionsExt;
    let dir = queue_workspace("agents")?;
    let path = dir.join("tasks.sqlite");
    let bin = dir.join("bin");
    std::fs::create_dir(&bin)?;
    let exe = bin.join("codex");
    std::fs::write(
        &exe,
        r#"#!/bin/sh
prompt=$(cat)
case $prompt in
one|two)
  touch "$prompt"; n=0
  until [ -e one ] && [ -e two ]; do n=$((n+1)); [ $n -gt 200 ] && exit 9; sleep 0.05; done
  answer="$prompt ready";;
*'"01":"one ready"'*) answer="got it";;
*) answer="$prompt"; exit 8;;
esac
printf '{"type":"thread.started","thread_id":"t-%s"}\n' "$$"
printf '{"type":"item.completed","item":{"type":"agent_message","text":"%s"}}\n' "$answer"
"#,
    )?;
    std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755))?;
    let agent = canopy_orchestration::Agent {
        exe,
        path: "/usr/bin:/bin".into(),
    };
    let mut db = Store::open(&path)?;
    let mut add = |provider: &str, prompt: &str, after: &[Id], input: bool| -> Result<Key> {
        let mut task = Task::new(prompt, prompt);
        task.provider = provider.into();
        task.cwd = dir.to_string_lossy().into_owned();
        task.dependencies = after.to_vec();
        if input {
            let output = "output".into();
            task.inputs.insert(
                "01".into(),
                Input {
                    source: after[0],
                    output,
                },
            );
        }
        db.create(task)
    };
    let one = add("codex", "one", &[], false)?;
    let two = add("codex", "two", &[], false)?;
    let check = add("shell", "ls one two", &[one.task, two.task], false)?;
    let last = add("codex", "Review {{01}}", &[one.task, check.task], true)?;
    let mut selection = Selection::new(vec![one, two, check, last]);
    selection.concurrency = 4;
    let run = db.start_selected(selection)?;
    let paths = [one, two, check, last]
        .into_iter()
        .map(|key| {
            Ok((
                key,
                canopy_orchestration::workspace_identity(&db.task(key)?.cwd)?,
            ))
        })
        .collect::<Result<_>>()?;
    let never = AtomicBool::new(false);
    let finish = |id: Id| -> Result<()> {
        let mut db = Store::open(&path)?;
        let dispatcher = Dispatcher::with_clock(now);
        let report = dispatcher
            .run_agent(&mut db, id, now(), &never, Ok(agent.clone()), |_| {})?
            .context("Not started")?;
        canopy_orchestration::complete_agent(&mut db, &report, now())?;
        Ok(())
    };
    let first = db.claim_workspace(run, now(), &paths)?.context("one")?;
    let second = db.claim_workspace(run, now(), &paths)?.context("two")?;
    thread::scope(|s| -> Result<()> {
        let other = s.spawn(|| finish(second));
        finish(first)?;
        other.join().unwrap()
    })?;
    let shell = db.claim_workspace(run, now(), &paths)?.context("check")?;
    assert!(db.claim_workspace(run, now(), &paths)?.is_none());
    execute(&path, shell, &never)?;
    let review = db.claim_workspace(run, now(), &paths)?.context("review")?;
    finish(review)?;
    let answer = db.outcome(review)?.context("No result")?;
    drop(db);
    std::fs::remove_dir_all(dir)?;
    assert_eq!(answer.outputs["output"], "got it", "{answer:?}");
    Ok(())
}

// Uses the accounts of the person who runs it, so it is not part of the suite:
// cargo test installed_agents -- --ignored
#[cfg(target_os = "macos")]
#[test]
#[ignore]
fn installed_agents_edit_their_folder_and_answer() -> Result<()> {
    let dir = queue_workspace("installed")?;
    let path = dir.join("tasks.sqlite");
    let mut db = Store::open(&path)?;
    let mut keys = vec![];
    // As after the person removed the first image.
    let red = include_bytes!("../tests/fixtures/red.png").as_slice();
    let blue = include_bytes!("../tests/fixtures/blue.png").as_slice();
    let mut images = vec![];
    for (number, bytes) in [(2, red), (3, blue)] {
        let path = crate::task_images::save(&dir, bytes)?;
        images.push(canopy_scheduler::Image { number, path });
    }
    for provider in ["claude", "codex"] {
        let mut task = canopy_scheduler::Task::new(
            provider,
            &format!(
                "Create {provider}.txt with two lowercase English words and one space: the \
                 colour of [Image #3], then the colour of [Image #2]. Then reply with only DONE."
            ),
        );
        task.images = images.clone();
        task.provider = provider.into();
        task.cwd = dir.to_string_lossy().into_owned();
        keys.push(db.create(task)?);
    }
    let mut selection = Selection::new(keys);
    selection.concurrency = 2;
    for key in &selection.ordered {
        validate(&db.task(*key)?)?;
    }
    let run = db.start_selected(selection)?;
    drive(&mut db, &path, run, &AtomicBool::new(false))?;
    for id in [1, 2] {
        let outcome = db.outcome(id)?.context("No result")?;
        assert_eq!(
            outcome.status,
            canopy_scheduler::Status::Succeeded,
            "{outcome:?}"
        );
        assert_eq!(outcome.outputs["output"].trim(), "DONE");
    }
    for file in ["claude.txt", "codex.txt"] {
        assert_eq!(std::fs::read_to_string(dir.join(file))?.trim(), "blue red");
    }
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
    validate(&task)?;
    let key = db.create(task)?;
    let run = db.start_selected(Selection::new(vec![key]))?;
    drive(&mut db, &path, run, &AtomicBool::new(false))?;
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
        let worker = s.spawn(|| execute(&path, id, &AtomicBool::new(false)));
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
    /// What the page does when a person removes or saves a task.
    fn board(&self, action: crate::board::BoardActionV1) -> Result<Vec<crate::board::CardV1>> {
        self.runner.board(&self.path, action)
    }
    fn remove(&self, id: Id) -> Result<()> {
        let id = id as u32;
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
        let ids = ids.iter().map(|id| *id as u32).collect();
        let at = at.map(|at| at.to_string());
        self.runner
            .request(self.path.clone(), QueueActionV1::Run { ids, at })
    }
    /// The status of each task, once nothing runs.
    fn settle(&self) -> Result<BTreeMap<u64, String>> {
        for _ in 0..200 {
            if !self.runner.work.0.lock().unwrap().driving {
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
        .request(page.path.clone(), QueueActionV1::Stop { ids })?;
    assert_eq!(page.settle()?, states(&[(2, "done")]));
    page.run(&[later], Some(now() + 1))?;
    assert_eq!(page.settle()?, states(&[(1, "done"), (2, "done")]));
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
        .request(page.path.clone(), QueueActionV1::Stop { ids })?;
    assert_eq!(page.settle()?, states(&[(1, "cancelled"), (2, "done")]));
    Ok(())
}

#[test]
fn a_task_that_can_never_run_is_refused_by_name() -> Result<()> {
    let page = Page::new("refuse")?;
    let mut db = page.runner.open(&page.path)?;
    let mut task = canopy_scheduler::Task::new("Lost", "echo never");
    task.cwd = page.dir.join("missing").to_string_lossy().into_owned();
    db.create(task)?;
    let error = page.run(&[1], None).unwrap_err();
    assert_eq!(
        format!("{error:#}").split(": ").take(2).collect::<Vec<_>>(),
        [
            "“Lost” cannot run",
            "Choose a folder that exists, by its full path"
        ]
    );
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
            .request(self.path.clone(), QueueActionV1::PutBack { at })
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
        .request(page.path.clone(), QueueActionV1::Stop { ids: vec![4] })?;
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
    crate::saved_queue::save(&page.path, &db, &waited)?;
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
    crate::saved_queue::save(&page.path, &db, &waited)?;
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
