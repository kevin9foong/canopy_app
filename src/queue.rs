use crate::board::{card, CardV1};
use anyhow::{ensure, Context, Result};
use canopy_orchestration::{complete_shell, Check, Completion, Dispatcher};
use canopy_scheduler::{Id, Key, Selection, Store, Target};
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread::{self, JoinHandle},
    time::{SystemTime, UNIX_EPOCH},
};
use ts_rs::TS;

mod reuse;

#[derive(Deserialize, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ReuseV1 {
    source: u32,
    revision: u32,
    attempt: u32,
}

#[derive(Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct PickV1 {
    id: u32,
    revision: u32,
}
#[derive(Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[serde(deny_unknown_fields)]
pub enum QueueActionV1 {
    List,
    Replace {
        version: u32,
        ordered: Vec<PickV1>,
    },
    Start {
        version: u32,
        ordered: Vec<PickV1>,
        concurrency: u16,
        #[ts(optional)]
        reuse: Option<Vec<ReuseV1>>,
    },
}
#[derive(Serialize, TS)]
pub struct QueueV1 {
    version: u32,
    ordered: Vec<CardV1>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    reusable: Option<Vec<ReuseV1>>,
    run: Option<u32>,
    notice: String,
}
#[derive(Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[serde(deny_unknown_fields)]
pub struct LimitsV1 {
    pub deadline: Option<String>,
    pub max_attempts: u32,
    pub awake: bool,
}
fn keys(picks: Vec<PickV1>) -> Vec<Key> {
    picks
        .into_iter()
        .map(|p| Key {
            task: p.id.into(),
            revision: p.revision.into(),
        })
        .collect()
}
#[derive(Default)]
pub struct Runner {
    pub(crate) owners: Mutex<std::collections::BTreeMap<String, u32>>,
    pub(crate) interrupt: Arc<AtomicBool>,
    initialized: Mutex<bool>,
    pub(crate) worker: Mutex<Option<(Id, JoinHandle<()>)>>,
    stopped: Arc<AtomicBool>,
    notice: Arc<Mutex<String>>,
}
pub(crate) fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
const PREFIX: &str = "stdout contains:";
fn validate(store: &Store, s: &Selection) -> Result<()> {
    ensure!(
        (1..=4).contains(&s.concurrency),
        "Choose 1–4 concurrent tasks"
    );
    #[cfg(windows)]
    let mut managed = 0;
    for &key in &s.ordered {
        let task = store.task(key)?;
        #[cfg(debug_assertions)]
        if crate::fixture::enabled() && task.provider != "shell" {
            crate::fixture::validate(&task)?;
            continue;
        }

        canopy_orchestration::workspace_identity(&task.cwd)
            .with_context(|| format!("Task #{} has an unusable working directory", key.task))?;
        #[cfg(windows)]
        {
            use std::path::{Component, Prefix};
            let path = Path::new(&task.cwd);
            ensure!(
                matches!(path.canonicalize()?.components().next(),Some(Component::Prefix(p)) if matches!(p.kind(),Prefix::Disk(_)|Prefix::VerbatimDisk(_))),
                "Choose a local drive"
            );
            if task.provider == "codex" {
                // Parked requests retain processes even after releasing a slot.
                managed += 1;
                ensure!(managed <= 8, "Select at most eight managed Codex tasks");
                crate::managed::validate(&task)?;
                continue;
            }
            ensure!(
                !task.instruction.contains(['\r', '\n'])
                    && task.instruction.encode_utf16().count() < 8100,
                "Expected one cmd command line"
            );
        }
        #[cfg(target_os = "macos")]
        if task.provider != "shell" {
            ensure!(
                task.target == Target::New && task.checks.is_empty() && task.workspace.is_none(),
                "An agent task starts a fresh session, without checks or a workspace source"
            );
            canopy_orchestration::validate_template(&task)?;
            crate::agents::find(&task.provider)?;
            continue;
        }
        ensure!(
            task.provider == "shell" && task.target == Target::New && task.inputs.is_empty(),
            "Only isolated new shell commands without named inputs are available"
        );
        ensure!(
            task.checks
                .iter()
                .all(|c| c.strip_prefix(PREFIX).is_some_and(|v| !v.is_empty())),
            "Unsupported success check"
        );
    }
    Ok(())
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
    #[cfg(debug_assertions)]
    if crate::fixture::enabled() && task.provider != "shell" {
        return crate::fixture::execute(&mut db, id, cancel);
    }
    #[cfg(windows)]
    if task.provider == "codex" {
        return crate::managed::execute(&mut db, id, cancel);
    }
    #[cfg(target_os = "macos")]
    if task.provider != "shell" {
        return execute_agent(&mut db, id, cancel, &task.provider);
    }
    let report = Dispatcher::with_clock(now)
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
    let agent = crate::agents::find(provider)?;
    let report = Dispatcher::with_clock(now).run_agent(db, id, now(), cancel, &agent, |step| {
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
    let _awake = crate::power::acquire(db.limits(run)?.is_some_and(|p| p.awake))?;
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
impl Runner {
    pub(crate) fn open(&self, path: &Path) -> Result<Store> {
        let mut init = self.initialized.lock().unwrap();
        let mut db = Store::open(path).context("Cannot open task database")?;
        if !*init {
            db.recover(now())?;
            *init = true;
        }
        Ok(db)
    }
    pub fn progress(
        &self,
        path: PathBuf,
        action: crate::progress::ProgressActionV1,
    ) -> Result<crate::progress::ProgressV1> {
        let db = self.open(&path)?;
        let active = self
            .worker
            .lock()
            .unwrap()
            .as_ref()
            .and_then(|(id, w)| (!w.is_finished()).then_some(*id));
        let notice = self.notice.lock().unwrap().clone();
        crate::progress::read(&db, action, active, notice)
    }

    /// True while the queue runs tasks. Only Quit on macOS asks.
    #[cfg(target_os = "macos")]
    pub fn active(&self) -> bool {
        self.worker
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|(_, worker)| !worker.is_finished())
    }

    pub fn shutdown(&self) {
        self.stopped.store(true, Ordering::Release);
        if let Some((_, handle)) = self.worker.lock().unwrap().take() {
            self.interrupt.store(true, Ordering::Release);
            let _ = handle.join();
        }
    }
    pub fn request(
        &self,
        path: PathBuf,
        action: QueueActionV1,
        limits: Option<LimitsV1>,
    ) -> Result<QueueV1> {
        let mut db = self.open(&path)?;
        let mut run = None;
        let mut expected = None;
        match action {
            QueueActionV1::List => {}
            QueueActionV1::Replace { version, ordered } => {
                expected = Some(version.checked_add(1).context("Queue version exhausted")?);
                db.replace_queue(version.into(), keys(ordered))?;
            }
            QueueActionV1::Start {
                version,
                ordered,
                concurrency,
                reuse,
            } => {
                let mut worker = self.worker.lock().unwrap();
                ensure!(
                    !self.stopped.load(Ordering::Acquire),
                    "Application is closing"
                );
                ensure!(
                    worker.as_ref().is_none_or(|(_, w)| w.is_finished()),
                    "A run is still active"
                );
                let mut selection = Selection::new(keys(ordered));
                selection.concurrency = concurrency;
                validate(&db, &selection)?;
                if let Some(pins) = reuse {
                    reuse::apply(&db, &mut selection, pins)?;
                }
                let next_version = version.checked_add(1).context("Queue version exhausted")?;
                let config = limits.unwrap_or(LimitsV1 {
                    deadline: None,
                    max_attempts: 10000,
                    awake: false,
                });
                let policy = canopy_scheduler::Limits {
                    deadline: config.deadline.map(|d| d.parse::<i64>()).transpose()?,
                    max_attempts: config.max_attempts,
                    awake: config.awake,
                };
                let id = db.start_limited(version.into(), selection, policy, now())?;
                run = Some(id.try_into()?);
                self.interrupt.store(false, Ordering::Release);
                let stop = self.interrupt.clone();
                let notice = self.notice.clone();
                *notice.lock().unwrap() = format!("Run #{id} started");
                let mut connection = db;
                *worker = Some((
                    id,
                    thread::spawn(move || {
                        let outcome = drive(&mut connection, &path, id, &stop);
                        let result = if stop.load(Ordering::Acquire) {
                            let _ = connection.cancel(id, now());
                            "stopped"
                        } else if outcome.is_err() {
                            let _ = connection.pause(id, now());
                            "requires review"
                        } else {
                            "has no more ready tasks"
                        };
                        *notice.lock().unwrap() = format!("Run #{id} {result}");
                    }),
                ));
                return Ok(QueueV1 {
                    version: next_version,
                    ordered: vec![],
                    reusable: None,
                    run,
                    notice: format!("Run #{id} started"),
                });
            }
        }
        let (version, ordered) = db.queue()?;
        ensure!(
            expected.is_none_or(|v| i64::from(v) == version),
            "Queue changed in another window. Reopen the preview."
        );
        Ok(QueueV1 {
            version: version.try_into()?,
            reusable: Some(reuse::candidates(&db, &ordered)?),
            ordered: ordered
                .into_iter()
                .map(|k| card(&db, k))
                .collect::<Result<_>>()?,
            run,
            notice: self.notice.lock().unwrap().clone(),
        })
    }
}

#[test]
fn queue_bindings_match() {
    let mut source =
        "// Generated from src/queue.rs\nimport type { CardV1 } from './board-api';\n".to_string();
    for decl in [
        PickV1::decl(),
        ReuseV1::decl(),
        QueueActionV1::decl(),
        QueueV1::decl(),
        LimitsV1::decl(),
    ] {
        source.push_str(&format!("export {decl}\n"));
    }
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
            .run_agent(&mut db, id, now(), &never, &agent, |_| {})?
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
    for provider in ["claude", "codex"] {
        let mut task = canopy_scheduler::Task::new(
            provider,
            &format!("Create {provider}.txt with the word hi. Then reply with only DONE."),
        );
        task.provider = provider.into();
        task.cwd = dir.to_string_lossy().into_owned();
        keys.push(db.create(task)?);
    }
    let mut selection = Selection::new(keys);
    selection.concurrency = 2;
    validate(&db, &selection)?;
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
    assert!(dir.join("claude.txt").exists() && dir.join("codex.txt").exists());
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

#[test]
fn rejected_workspace_preserves_reviewed_queue() -> Result<()> {
    let dir = queue_workspace("review")?;
    let path = dir.join("tasks.sqlite");
    let mut db = Store::open(&path)?;
    let mut task = canopy_scheduler::Task::new("Bad path", "echo never");
    let child = dir.join("child");
    std::fs::create_dir(&child)?;
    task.cwd = child.join("..").to_string_lossy().into_owned();
    let key = db.create(task)?;
    db.replace_queue(0, vec![key])?;
    let runner = Runner::default();
    let response = runner.request(
        path,
        QueueActionV1::Start {
            version: 1,
            ordered: vec![PickV1 {
                id: key.task.try_into()?,
                revision: key.revision.try_into()?,
            }],
            concurrency: 1,
            reuse: None,
        },
        None,
    );
    let worker_created = runner.worker.lock().unwrap().is_some();
    runner.shutdown();
    let queue = db.queue()?;
    let attempts = db.attempt_ids(key.task)?;
    drop(db);
    std::fs::remove_dir_all(dir)?;
    assert!(
        response.is_err(),
        "unusable workspace consumed queue {queue:?}"
    );
    assert_eq!(
        response.err().unwrap().to_string(),
        format!("Task #{} has an unusable working directory", key.task)
    );
    assert!(!worker_created);
    assert_eq!(queue, (1, vec![key]));
    assert!(attempts.is_empty());
    Ok(())
}
