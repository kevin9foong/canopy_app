//! The tasks that have not run yet, in a file of the profile. The queue is in
//! memory, so without this a crash or a restart of the computer would drop it
//! without a word.
//!
//! It is not in tasks.sqlite or workspace.json: an older Canopy refuses both
//! when they have a part that it does not know. It does not look at this file.
use crate::queue::Chain;
use anyhow::Result;
use canopy_scheduler::{Dispatch, Id, Store};
use serde::{Deserialize, Serialize};
use std::{fs, io, path::Path};

const FILE: &str = "queue.json";

/// The tasks with their start times, and the chains that take turns.
type Queue = (Vec<(Id, i64)>, Vec<Chain>);
#[derive(Serialize, Deserialize)]
struct Saved {
    tasks: Vec<Waiting>,
    /// The chains that take turns, in order.
    #[serde(default)]
    line: Vec<Chain>,
}
#[derive(Serialize, Deserialize)]
struct Waiting {
    task: Id,
    /// When it may start, in milliseconds since 1970.
    at: i64,
    /// Its latest run at the time of the save. A later one means that it ran.
    last: Option<Id>,
}

/// The file is beside the database of the tasks, which is at `path`.
pub fn save(path: &Path, db: &Store, tasks: &[(Id, i64)], line: &[Chain]) -> Result<()> {
    let tasks = tasks.iter().map(|&(task, at)| {
        let last = db.attempt_ids(task)?.first().copied();
        Ok(Waiting { task, at, last })
    });
    let saved = Saved {
        tasks: tasks.collect::<Result<_>>()?,
        line: line.to_vec(),
    };
    let profile = path.parent().unwrap_or(path);
    crate::storage::replace(profile, FILE, |file| {
        Ok(serde_json::to_writer(file, &saved)?)
    })?;
    Ok(())
}

/// The tasks that still wait. The tasks themselves are in the database, so a
/// file that cannot be read stops nothing.
pub fn load(path: &Path, db: &Store) -> Queue {
    read(path, db).unwrap_or_else(|error| {
        eprintln!("The queue was not read: {error:#}");
        Default::default()
    })
}
fn read(path: &Path, db: &Store) -> Result<Queue> {
    let bytes = match fs::read(path.with_file_name(FILE)) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Default::default()),
        other => other?,
    };
    let saved: Saved = serde_json::from_slice(&bytes)?;
    let board = db.board()?;
    let mut left = vec![];
    for Waiting { task, at, last } in saved.tasks {
        if board.iter().any(|key| key.task == task) && !ran(db, task, last)? {
            left.push((task, at));
        }
    }
    let line = if left.is_empty() { vec![] } else { saved.line };
    Ok((left, line))
}
/// Also true for a run of an older Canopy, which leaves the file as it is.
fn ran(db: &Store, task: Id, last: Option<Id>) -> Result<bool> {
    for id in db.attempt_ids(task)? {
        if Some(id) > last && db.dispatch(id)? != Dispatch::NotSent {
            return Ok(true);
        }
    }
    Ok(false)
}
