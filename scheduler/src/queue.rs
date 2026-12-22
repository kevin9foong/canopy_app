use crate::{store, Id, Key, Selection, Store};
use anyhow::{ensure, Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::BTreeSet;

impl Store {
    pub fn queue(&self) -> Result<(i64, Vec<Key>)> {
        read_queue(&self.db)
    }

    /// Retain stale entries for review, but only add current task revisions.
    pub fn replace_queue(&mut self, version: i64, ordered: Vec<Key>) -> Result<()> {
        self.write(|db| {
            let saved: BTreeSet<_> = checked_queue(db, version)?.into_iter().collect();
            let mut seen = BTreeSet::new();
            let mut head = db.prepare("SELECT 1 FROM tasks WHERE id=? AND revision=?")?;
            for key in &ordered {
                ensure!(seen.insert(key.task), "Duplicate task in queue");
                ensure!(
                    saved.contains(key) || head.exists([key.task, key.revision])?,
                    "Missing task or stale revision"
                );
            }
            save_queue(db, version, &ordered)
        })
    }

    pub fn start_queue(&mut self, version: i64, selection: Selection) -> Result<Id> {
        self.start_with(version, selection, None)
    }
    pub fn start_limited(
        &mut self,
        version: i64,
        selection: Selection,
        limits: crate::Limits,
        now: i64,
    ) -> Result<Id> {
        self.start_with(version, selection, Some((limits, now)))
    }
    fn start_with(
        &mut self,
        version: i64,
        selection: Selection,
        policy: Option<(crate::Limits, i64)>,
    ) -> Result<Id> {
        self.write(|db| {
            let saved = checked_queue(db, version)?;
            ensure!(
                !saved.is_empty() && saved == selection.ordered,
                "Selection must match the saved queue"
            );
            let run = store::start_selected(db, selection)?;
            if let Some((limits, now)) = policy {
                crate::limits::insert(db, run, limits, now)?;
            }
            save_queue(db, version, &[])?;
            Ok(run)
        })
    }
}

fn read_queue(db: &Connection) -> Result<(i64, Vec<Key>)> {
    let row: Option<(i64, String)> = db
        .query_row("SELECT version, body FROM queue WHERE id=1", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .optional()?;
    match row {
        Some((version, body)) => Ok((version, serde_json::from_str(&body)?)),
        None => Ok((0, vec![])),
    }
}

// Store::write holds an immediate transaction from this comparison through save_queue.
fn checked_queue(db: &Connection, expected: i64) -> Result<Vec<Key>> {
    let (version, saved) = read_queue(db)?;
    ensure!(version == expected, "Queue changed. Refresh the preview.");
    Ok(saved)
}

fn save_queue(db: &Connection, version: i64, ordered: &[Key]) -> Result<()> {
    let next = version.checked_add(1).context("Queue version overflow")?;
    let changed = db.execute(
        "INSERT INTO queue(id, version, body) VALUES(1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET version=excluded.version, body=excluded.body",
        params![next, serde_json::to_string(ordered)?],
    )?;
    ensure!(changed == 1, "Queue was not saved");
    Ok(())
}
