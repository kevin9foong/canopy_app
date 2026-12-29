//! Workspace versions that reject unknown fields can still read the layout.
//! Only pane and task IDs live here. The task database owns session receipts.
use crate::{
    launch::Launch,
    queue::Runner,
    registry::Registry,
    session::Session,
    storage::{self, Saved},
    task_terminal::{Bound, Terminals},
};
use canopy_scheduler::{Id, Status, Store, Task};
use std::{collections::BTreeMap, path::Path};

const FILE: &str = "task-terminals.json";
pub type Links = BTreeMap<u32, Id>;

pub fn links(terminals: &Terminals) -> Links {
    terminals
        .bound()
        .iter()
        .filter_map(|(&id, b)| {
            if !b.own || b.follow || b.agent.is_none() {
                return None;
            }
            // An agent that exited left a regular shell behind.
            let code = terminals.registry.of_task(b.pane, Session::code)?;
            code.is_none().then_some((b.pane, id))
        })
        .collect()
}

pub fn save(profile: &Path, links: &Links) -> std::io::Result<()> {
    storage::replace(profile, FILE, |file| {
        Ok(serde_json::to_writer(file, links)?)
    })
}

pub fn restore(
    profile: &Path,
    saved: &Saved,
    launch: Launch,
    runner: &Runner,
) -> (Registry, BTreeMap<Id, Bound>) {
    let links: Links = std::fs::read(profile.join(FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    let path = profile.join("tasks.sqlite");
    let db = (!links.is_empty() && path.is_file())
        .then(|| runner.open(&path).ok())
        .flatten();
    let mut bound = BTreeMap::new();
    let registry = Registry::restore(saved, launch, |pane, launch, home, folder| {
        let task = *links.get(&pane)?;
        if bound.contains_key(&task) {
            return None;
        }
        let db = db.as_ref()?;
        let (body, session) = conversation(db, task)?;
        let cwd = Path::new(&body.cwd).canonicalize().ok()?;
        if folder?.canonicalize().ok()? != cwd || home.is_some_and(|root| !cwd.starts_with(root)) {
            return None;
        }
        let program = Terminals::resume(&body, &session).ok()?;
        let started = Session::start_program(
            &Launch {
                shell: launch.shell.clone(),
                cwd,
            },
            &program,
        )
        .ok()?;
        bound.insert(task, Bound::resumed(pane, &body.provider));
        Some(started)
    });
    (registry, bound)
}

// Never replay an instruction, restart interrupted work or revive a removed task.
fn conversation(db: &Store, task: Id) -> Option<(Task, String)> {
    let key = db.board().ok()?.into_iter().find(|key| key.task == task)?;
    let last = *db.attempt_ids(task).ok()?.first()?;
    if db.outcome(last).ok()??.status != Status::Succeeded || db.attempt(last).ok()?.key != key {
        return None;
    }
    let (session, provider) = crate::progress::session(db, last).ok()??;
    uuid::Uuid::parse_str(&session).ok()?;
    let body = db.task(key).ok()?;
    (body.provider == provider).then_some((body, session))
}
