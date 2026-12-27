use crate::*;
use anyhow::{ensure, Context, Result};
use rusqlite::Connection;
use serde_json::from_str;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Block {
    Paused,
    Cancelled,
    Stale,
    Missing(Id),
    Waiting(Id),
    Failed(Id),
    MissingOutput(Id),
    Busy(String),
    Capacity,
    MissingSession(Id),
    Clock(Id),
}
#[derive(Default, Clone, Debug, PartialEq, Eq)]
pub struct Plan {
    pub ready: Vec<Attempt>,
    pub blocked: BTreeMap<Id, Block>,
}
pub(crate) struct History {
    pub id: Id,
    pub attempt: Attempt,
    pub outcome: Option<Outcome>,
}
pub(crate) struct Snapshot {
    pub run: Id,
    pub selection: Selection,
    pub tasks: BTreeMap<Id, Task>,
    pub current: BTreeSet<Key>,
    pub latest: BTreeMap<Id, History>,
    pub leased: BTreeSet<String>,
    pub running: usize,
    pub counts: BTreeMap<Id, usize>,
    pub held: Option<Block>,
}

pub(crate) fn tasks_for(db: &Connection, selection: &Selection) -> Result<BTreeMap<Id, Task>> {
    let mut query = db.prepare_cached("SELECT body FROM revisions WHERE task=? AND revision=?")?;
    selection
        .ordered
        .iter()
        .map(|key| {
            let raw: String = query.query_row([key.task, key.revision], |r| r.get(0))?;
            let task: Task = from_str(&raw)?;
            task.validate()?;
            if let Target::Existing(s) | Target::Resume(s) = &task.target {
                ensure!(!s.starts_with("new/"), "Reserved session identifier");
            }
            Ok((key.task, task))
        })
        .collect()
}

fn legacy_session(db: &Connection, attempt: &Attempt, revision: &str) -> Result<String> {
    let mut task: Task = from_str(revision)?;
    let mut run = attempt.run;
    let mut key = attempt.key;
    let mut seen = BTreeSet::new();
    loop {
        ensure!(seen.insert((run, key)), "Cyclic historical continuation");
        match task.target {
            Target::New => return Ok(format!("new/{}/{}", run, key.task)),
            Target::Existing(s) | Target::Resume(s) => return Ok(s),
            Target::Continue(source) => {
                let raw: String =
                    db.query_row("SELECT body FROM runs WHERE id=?", [run], |row| row.get(0))?;
                let selection: Selection = from_str(&raw)?;
                let pin = selection.reuse.get(&source);
                let (body,rev):(String,String)=db.query_row(
                    "SELECT a.body,v.body FROM attempts a JOIN revisions v ON v.task=a.task AND v.revision=a.revision
                     JOIN results r ON r.attempt=a.id WHERE a.task=?1 AND ((?2 IS NULL AND a.run=?3) OR a.id=?2)
                     ORDER BY a.id DESC LIMIT 1",
                     rusqlite::params![source,pin,run],|r|Ok((r.get(0)?,r.get(1)?)))?;
                let parent: Attempt = from_str(&body)?;
                if let Some(s) = parent.session {
                    return Ok(s);
                }
                run = parent.run;
                key = parent.key;
                task = from_str(&rev)?;
            }
        }
    }
}

fn history(
    db: &Connection,
    id: Id,
    body: String,
    result: Option<String>,
    revision: String,
) -> Result<History> {
    let mut attempt: Attempt = from_str(&body)?;
    attempt.validate()?;
    if attempt.session.is_none() {
        attempt.session = Some(legacy_session(db, &attempt, &revision)?);
    }
    let outcome: Option<Outcome> = result.as_deref().map(from_str).transpose()?;
    if let Some(o) = &outcome {
        o.validate()?;
    }
    Ok(History {
        id,
        attempt,
        outcome,
    })
}

pub(crate) fn snapshot(db: &Connection, run: Id, now: i64) -> Result<Snapshot> {
    let raw: String = db.query_row("SELECT body FROM runs WHERE id=?", [run], |r| r.get(0))?;
    let selection: Selection = from_str(&raw)?;
    selection.validate()?;
    let tasks = tasks_for(db, &selection)?;
    let mut heads = db.prepare_cached("SELECT id,revision FROM tasks")?;
    let current = heads
        .query_map([], |r| {
            Ok(Key {
                task: r.get(0)?,
                revision: r.get(1)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    let (mode, since): (String, i64) = db.query_row(
        "SELECT state,changed_ms FROM run_controls WHERE run=?",
        [run],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    let held = match mode.as_str() {
        "active" if since <= now => None,
        "cancelled" => Some(Block::Cancelled),
        _ => Some(Block::Paused),
    };
    let mut state = Snapshot {
        held,
        counts: BTreeMap::new(),
        run,
        selection,
        tasks,
        current,
        latest: BTreeMap::new(),
        leased: BTreeSet::new(),
        running: 0,
    };
    let mut query = db.prepare_cached(
        "SELECT a.id,a.body,r.body,v.body,a.run,a.task,a.revision FROM attempts a
 JOIN revisions v ON v.task=a.task AND v.revision=a.revision LEFT JOIN results r ON r.attempt=a.id
 WHERE a.run=?1 OR r.attempt IS NULL OR json_extract(r.body,'$.finished_ms')>?2 OR a.id IN
 (SELECT value FROM json_each((SELECT body FROM runs WHERE id=?1),'$.reuse')) ORDER BY a.id",
    )?;
    let mut rows = query.query([run, now])?;
    while let Some(r) = rows.next()? {
        let h = history(db, r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)?;
        let a = &h.attempt;
        ensure!(
            a.run == r.get::<_, Id>(4)?
                && a.key.task == r.get::<_, Id>(5)?
                && a.key.revision == r.get::<_, Id>(6)?,
            "Attempt identity mismatch"
        );
        if h.outcome.as_ref().is_none_or(|o| o.finished_ms > now) {
            state
                .leased
                .insert(a.session.clone().context("Unresolved prior session")?);
            if a.run == run
                && !db
                    .prepare_cached("SELECT 1 FROM parked WHERE attempt=?")?
                    .exists([h.id])?
            {
                state.running += 1;
            }
        }
        if a.run == run {
            *state.counts.entry(a.key.task).or_default() += 1;
        }
        if a.run == run || state.selection.reuse.get(&a.key.task) == Some(&h.id) {
            if h.outcome
                .as_ref()
                .is_some_and(|o| o.status == Status::Succeeded)
                && store::stale(db, h.id)?
            {
                state.current.remove(&a.key);
            }
            state.latest.insert(a.key.task, h);
        }
    }
    Ok(state)
}

impl Store {
    pub fn plan(&self, run: Id, now: i64) -> Result<Plan> {
        let transaction = self.db.unchecked_transaction()?;
        let mut snap = snapshot(&transaction, run, now)?;
        if crate::limits::reached(&transaction, run, now)?.is_some() {
            snap.held = Some(Block::Paused);
        }
        let plan = graph::plan(&snap, now)?;
        transaction.commit()?;
        Ok(plan)
    }
    /// Acquire both resources atomically. A busy worktree does not consume
    /// capacity and never delays an unrelated ready task.
    pub fn claim_workspace(
        &mut self,
        run: Id,
        now: i64,
        paths: &BTreeMap<Key, String>,
    ) -> Result<Option<Id>> {
        self.write(|db| {
            if crate::limits::reached(db, run, now)?.is_some() {
                return Ok(None);
            }
            let state = snapshot(db, run, now)?;
            ensure!(
                state
                    .selection
                    .ordered
                    .iter()
                    .all(|k| paths.get(k).is_some_and(|p| !p.is_empty())),
                "Missing workspace identity"
            );
            let mut busy = BTreeSet::new();
            for key in &state.selection.ordered {
                if store::occupied(db, &paths[key], state.tasks[&key.task].provider != "shell")? {
                    busy.insert(*key);
                }
            }
            let plan = graph::plan_available(&state, now, |key| !busy.contains(&key))?;
            let Some(attempt) = plan.ready.first() else {
                return Ok(None);
            };
            let id = store::insert_attempt(db, attempt)?;
            db.execute(
                "INSERT INTO writers VALUES(?,?)",
                rusqlite::params![id, &paths[&attempt.key]],
            )?;
            Ok(Some(id))
        })
    }
    /// Select and persist one intent under the same write transaction. No I/O to providers.
    pub fn claim_next(&mut self, run: Id, now: i64) -> Result<Option<(Id, Attempt)>> {
        self.write(|db| {
            if crate::limits::reached(db, run, now)?.is_some() {
                return Ok(None);
            }
            let Some(attempt) = graph::plan(&snapshot(db, run, now)?, now)?
                .ready
                .into_iter()
                .next()
            else {
                return Ok(None);
            };
            let id = store::insert_attempt(db, &attempt)?;
            Ok(Some((id, attempt)))
        })
    }
}

#[test]
fn recover_legacy_continuation_without_losing_independent_work() -> Result<()> {
    let mut db = Store::open(":memory:")?;
    let mut task = Task::new("Source", "work");
    task.target = Target::Existing("shared".into());
    let source = db.create(task.clone())?;
    let alias = db.create(task.clone())?;
    task.target = Target::Continue(source.task);
    let follow = db.create(task)?;
    let free = db.create(Task::new("Independent", "work"))?;
    let run = db.start_selected(Selection::new(vec![source, follow]))?;
    let raw = serde_json::to_string(&Attempt::new(run, source, 1))?;
    db.db.execute(
        "INSERT INTO attempts(run,task,revision,body) VALUES(?,?,?,?)",
        rusqlite::params![run, source.task, source.revision, raw],
    )?;
    let id = db.db.last_insert_rowid();
    db.db.execute(
        "INSERT INTO results VALUES(?,?)",
        rusqlite::params![id, serde_json::to_string(&Outcome::success(2, "ok"))?],
    )?;
    let body = serde_json::to_string(&Attempt::new(run, follow, 3))?;
    db.db.execute(
        "INSERT INTO attempts(run,task,revision,body) VALUES(?,?,?,?)",
        rusqlite::params![run, follow.task, follow.revision, body],
    )?;
    let other = db.start_selected(Selection::new(vec![alias, free]))?;
    let plan = db.plan(other, 4)?;
    assert_eq!(plan.blocked[&alias.task], Block::Busy("shared".into()));
    assert_eq!(plan.ready[0].key, free);
    Ok(())
}
