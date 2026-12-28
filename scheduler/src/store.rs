use crate::*;
use anyhow::{ensure, Context, Result};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{from_str, to_string};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

pub struct Store {
    pub(crate) db: Connection,
}

impl Store {
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        let mut db = Connection::open(path)?;
        schema::migrate(&mut db)?;
        Ok(Self { db })
    }

    pub(crate) fn write<T>(&mut self, action: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let value = action(&tx)?;
        tx.commit()?;
        Ok(value)
    }

    pub fn create(&mut self, task: Task) -> Result<Key> {
        task.validate()?;
        self.write(|db| {
            let last: Option<i64> =
                db.query_row("SELECT MAX(position) FROM tasks", [], |r| r.get(0))?;
            let position = last.unwrap_or(-1).saturating_add(1);
            db.execute(
                "INSERT INTO tasks(revision, position) VALUES (1, ?)",
                [position],
            )?;
            let key = Key {
                task: db.last_insert_rowid(),
                revision: 1,
            };
            insert_revision(db, key, &task)
        })
    }

    pub fn edit(&mut self, expected: Key, task: Task) -> Result<Key> {
        task.validate()?;
        self.write(|db| edit(db, expected, &task))
    }

    /// Let two tasks change places. Every task then waits for what the task
    /// that had its place waited for, so the shape of the chain stays and no
    /// task comes to wait for itself. A second swap takes the first one back.
    /// All of it is saved, or nothing. None of the tasks may be `started`.
    pub fn swap(&mut self, one: Key, other: Key, started: impl Fn(Id) -> bool) -> Result<()> {
        self.write(|db| {
            let tasks = board_tasks(db)?;
            for key in [one, other] {
                ensure!(
                    tasks.iter().any(|(now, _)| *now == key),
                    "These tasks changed in another window. Look at them and try again"
                );
            }
            let swapped = |id: Id| match id {
                id if id == one.task => other.task,
                id if id == other.task => one.task,
                id => id,
            };
            let before: BTreeMap<_, _> = tasks
                .iter()
                .map(|(key, task)| (key.task, &task.dependencies))
                .collect();
            for (key, task) in &tasks {
                let place = before[&swapped(key.task)];
                let dependencies: Vec<_> = place.iter().map(|id| swapped(*id)).collect();
                let set = |ids: &[Id]| ids.iter().copied().collect::<BTreeSet<_>>();
                if set(&dependencies) == set(&task.dependencies) {
                    continue;
                }
                ensure!(!started(key.task), "“{}” has started", task.title);
                ensure!(
                    task.prerequisites() == set(&task.dependencies) && task.inputs.is_empty(),
                    "“{}” uses the result of a task before it",
                    task.title
                );
                // The choice about a result stays with the place in the chain. A
                // task that uses none goes on so. The old IDs stay for the
                // swap that takes this one back.
                let none = task.dependencies.iter().all(|id| task.ignores.contains(id));
                let mut ignores = set(&task.ignores);
                ignores.extend(task.ignores.iter().map(|id| swapped(*id)));
                if none {
                    ignores.extend(&dependencies);
                }
                let task = Task {
                    dependencies,
                    ignores: ignores.into_iter().collect(),
                    ..task.clone()
                };
                edit(db, *key, &task)?;
            }
            Ok(())
        })
    }

    /// Take a task off the board. Its history stays, so a task that already
    /// used its result keeps it. A task that still waits for it waits for the
    /// tasks before it instead.
    pub fn remove(&mut self, task: Id) -> Result<()> {
        let done = match self.latest_success(task)? {
            Some(attempt) => !self.is_stale(attempt)?,
            None => false,
        };
        let tasks = self.board_tasks()?;
        let (_, gone) = tasks
            .iter()
            .find(|(key, _)| key.task == task)
            .context("The task is no longer here")?;
        let mut edits = vec![];
        for (key, next) in &tasks {
            if done || !next.prerequisites().contains(&task) {
                continue;
            }
            let mut next = next.clone();
            next.dependencies.retain(|id| *id != task);
            ensure!(
                !next.prerequisites().contains(&task),
                "“{}” uses the result of this task",
                next.title
            );
            // What one of the others waits for already needs no line of its own.
            let ahead = &next.prerequisites() | &gone.prerequisites();
            for id in gone.prerequisites() {
                if !next.prerequisites().contains(&id) && !comes_before(id, &ahead, &tasks) {
                    next.dependencies.push(id);
                    // It takes the place of the removed one.
                    if next.ignores.contains(&task) {
                        next.ignores.push(id);
                    }
                }
            }
            edits.push((*key, next));
        }
        for (key, next) in edits {
            self.edit(key, next)?;
        }
        self.write(|db| {
            db.execute("INSERT INTO removed(task) VALUES (?)", [task])?;
            Ok(())
        })
    }

    /// Put a task in the place of a removed one. The history of that one stays
    /// as it is, so a task that comes back is a new one.
    pub fn take_place(&mut self, task: Id, removed: Id) -> Result<()> {
        self.write(|db| {
            let changed = db.execute(
                "UPDATE tasks SET position = (SELECT position FROM tasks WHERE id = ?)
                 WHERE id = ?",
                [removed, task],
            )?;
            ensure!(changed == 1, "missing task");
            Ok(())
        })
    }

    pub fn move_card(&mut self, task: Id, position: i64) -> Result<()> {
        self.write(|db| {
            let changed = db.execute(
                "UPDATE tasks SET position = ? WHERE id = ?",
                [position, task],
            )?;
            ensure!(changed == 1, "missing task");
            Ok(())
        })
    }

    /// Put these tasks in this order, in the places that they have now.
    pub fn reorder(&mut self, tasks: &[Id]) -> Result<()> {
        let mut order: Vec<_> = self.board()?.into_iter().map(|key| key.task).collect();
        let places = order.iter_mut().filter(|id| tasks.contains(id));
        let places: Vec<_> = places.collect();
        ensure!(
            places.len() == tasks.len(),
            "One of these tasks is no longer here"
        );
        for (place, task) in places.into_iter().zip(tasks) {
            *place = *task;
        }
        self.write(|db| {
            for (position, task) in (0i64..).zip(order) {
                db.execute(
                    "UPDATE tasks SET position = ? WHERE id = ?",
                    [position, task],
                )?;
            }
            Ok(())
        })
    }

    pub fn board(&self) -> Result<Vec<Key>> {
        let mut stmt = self.db.prepare(
            "SELECT id, revision FROM tasks WHERE id NOT IN removed ORDER BY position, id",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(Key {
                task: r.get(0)?,
                revision: r.get(1)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn board_tasks(&self) -> Result<Vec<(Key, Task)>> {
        board_tasks(&self.db)
    }

    pub fn task(&self, key: Key) -> Result<Task> {
        let body: String = self.db.query_row(
            "SELECT body FROM revisions WHERE task = ? AND revision = ?",
            [key.task, key.revision],
            |r| r.get(0),
        )?;
        Ok(from_str(&body)?)
    }

    pub fn start_selected(&mut self, selection: Selection) -> Result<Id> {
        self.write(|db| start_selected(db, selection))
    }

    pub fn selection(&self, run: Id) -> Result<Selection> {
        let body: String = self
            .db
            .query_row("SELECT body FROM runs WHERE id = ?", [run], |r| r.get(0))?;
        Ok(from_str(&body)?)
    }

    /// Selection permission only. Eligibility and retry policy are separate checks.
    pub fn authorized(&self, run: Id, key: Key) -> Result<bool> {
        authorized(&self.db, run, key)
    }

    pub fn record_attempt(&mut self, attempt: Attempt) -> Result<Id> {
        attempt.validate()?;
        self.write(|db| {
            if crate::limits::reached(db, attempt.run, attempt.started_ms)?.is_some() {
                return Ok(None);
            }
            let state = schedule::snapshot(db, attempt.run, attempt.started_ms)?;
            let mut next = graph::plan(&state, attempt.started_ms)?
                .ready
                .into_iter()
                .next()
                .context("No eligible task")?;
            // Legacy storage callers may leave a fresh, isolated session implicit.
            if attempt.session.is_none()
                && state
                    .tasks
                    .get(&next.key.task)
                    .is_some_and(|t| t.target == Target::New)
            {
                next.session = None;
            }
            ensure!(
                next == attempt,
                "Attempt differs from next authorized dispatch"
            );
            insert_attempt(db, &attempt).map(Some)
        })?
        .context("Run limit reached")
    }

    pub fn attempt(&self, id: Id) -> Result<Attempt> {
        let body: String =
            self.db
                .query_row("SELECT body FROM attempts WHERE id = ?", [id], |r| r.get(0))?;
        Ok(from_str(&body)?)
    }

    /// Resolve the immutable predecessor used when this intent was claimed.
    pub fn predecessor(&self, id: Id, source: Id) -> Result<Id> {
        let attempt = self.attempt(id)?;
        ensure!(
            self.task(attempt.key)?.prerequisites().contains(&source),
            "Unrelated predecessor"
        );
        let selection = self.selection(attempt.run)?;
        let parent = match selection.reuse.get(&source) {
            Some(&pin) => pin,
            None => self.db.query_row(
                "SELECT id FROM attempts WHERE run=? AND task=? AND id<? ORDER BY id DESC LIMIT 1",
                [attempt.run, source, id],
                |r| r.get(0),
            )?,
        };
        ensure!(parent < id, "Invalid predecessor order");
        successful(&self.db, source, parent)?;
        Ok(parent)
    }

    pub fn finish(&mut self, id: Id, outcome: Outcome) -> Result<()> {
        outcome.validate()?;
        self.write(|db| {
            ensure!(db.prepare("SELECT 1 FROM dispatch WHERE attempt=? AND state='acknowledged' AND changed_ms<=?")?.exists([id,outcome.finished_ms])?,"Result requires prior acknowledgment");
            let (body,revision):(String,String)=db.query_row(
                "SELECT a.body,r.body FROM attempts a JOIN revisions r ON r.task=a.task AND r.revision=a.revision WHERE a.id=?",
                [id], |row| Ok((row.get(0)?,row.get(1)?)))?;
            let attempt:Attempt=from_str(&body)?;
            let task:Task=from_str(&revision)?;
            ensure!(outcome.finished_ms>=attempt.started_ms,"Completion before start");
            if outcome.status==Status::Succeeded {
                ensure!(task.checks.iter().all(|check|outcome.checks.get(check)==Some(&true)),"Missing success check");
            }
            db.execute(
                "INSERT INTO results(attempt, body) VALUES (?, ?)",
                params![id, to_string(&outcome)?],
            )?;
            Ok(())
        })
    }

    pub fn outcome(&self, id: Id) -> Result<Option<Outcome>> {
        let body: Option<String> = self
            .db
            .query_row("SELECT body FROM results WHERE attempt = ?", [id], |r| {
                r.get(0)
            })
            .optional()?;
        Ok(body.as_deref().map(from_str).transpose()?)
    }
}

fn successful(db: &Connection, source: Id, id: Id) -> Result<(Id, Outcome)> {
    let (run, body): (Id, String) = db
        .query_row(
            "SELECT a.run,r.body FROM attempts a JOIN results r ON r.attempt=a.id
         WHERE a.id=? AND a.task=?",
            [id, source],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .context("Missing prerequisite")?;
    let result: Outcome = from_str(&body)?;
    result.validate()?;
    ensure!(
        result.status == Status::Succeeded,
        "Unsuccessful prerequisite"
    );
    Ok((run, result))
}

pub(crate) fn verify_inputs(db: &Connection, attempt: &Attempt) -> Result<()> {
    let (selection,task):(String,String)=db.query_row(
        "SELECT runs.body,r.body FROM runs JOIN revisions r ON r.task=? AND r.revision=? WHERE runs.id=?",
        [attempt.key.task,attempt.key.revision,attempt.run],|row|Ok((row.get(0)?,row.get(1)?)))?;
    let selection: Selection = from_str(&selection)?;
    let task: Task = from_str(&task)?;
    ensure!(
        task.inputs.len() == attempt.resolved_inputs.len(),
        "Mismatched input count"
    );
    for source in task.prerequisites() {
        let id = match selection.reuse.get(&source) {
            Some(&id) => id,
            None => db
                .query_row(
                    "SELECT id FROM attempts WHERE run=? AND task=? ORDER BY id DESC LIMIT 1",
                    [attempt.run, source],
                    |row| row.get(0),
                )
                .context("Unmet prerequisite")?,
        };
        let (_, outcome) = successful(db, source, id)?;
        ensure!(
            outcome.finished_ms <= attempt.started_ms,
            "Input not yet available"
        );
        for (name, input) in task
            .inputs
            .iter()
            .filter(|(_, input)| input.source == source)
        {
            ensure!(
                attempt.resolved_inputs.get(name) == Some(&id)
                    && outcome.outputs.contains_key(&input.output),
                "Missing or unpinned input"
            );
        }
    }
    Ok(())
}

fn board_tasks(db: &Connection) -> Result<Vec<(Key, Task)>> {
    // Keep missing revisions visible so a broken board fails as a whole.
    let mut stmt = db.prepare(
        "SELECT t.id, t.revision, r.body FROM tasks t
         LEFT JOIN revisions r ON r.task = t.id AND r.revision = t.revision
         WHERE t.id NOT IN removed ORDER BY t.position, t.id",
    )?;
    let mut rows = stmt.query([])?;
    let mut tasks = Vec::new();
    while let Some(row) = rows.next()? {
        let key = Key {
            task: row.get(0)?,
            revision: row.get(1)?,
        };
        let body: String = row.get(2).context("Missing or invalid current revision")?;
        let task: Task = from_str(&body)?;
        task.validate()?;
        tasks.push((key, task));
    }
    Ok(tasks)
}

fn edit(db: &Connection, expected: Key, task: &Task) -> Result<Key> {
    let revision = expected
        .revision
        .checked_add(1)
        .context("revision overflow")?;
    let changed = db.execute(
        "UPDATE tasks SET revision = ? WHERE id = ? AND revision = ?",
        [revision, expected.task, expected.revision],
    )?;
    ensure!(changed == 1, "missing task or stale revision");
    control::invalidate_reservations(db)?;
    insert_revision(
        db,
        Key {
            revision,
            ..expected
        },
        task,
    )
}

fn insert_revision(db: &Connection, key: Key, task: &Task) -> Result<Key> {
    db.execute(
        "INSERT INTO revisions(task, revision, body) VALUES (?, ?, ?)",
        params![key.task, key.revision, to_string(task)?],
    )?;
    Ok(key)
}

pub(crate) fn authorized(db: &Connection, run: Id, key: Key) -> Result<bool> {
    let body: Option<String> = db
        .query_row(
            "SELECT runs.body FROM runs JOIN tasks ON tasks.id = ? AND tasks.revision = ?
         JOIN run_controls c ON c.run=runs.id AND c.state='active' WHERE runs.id = ?",
            [key.task, key.revision, run],
            |r| r.get(0),
        )
        .optional()?;
    let Some(body) = body else { return Ok(false) };
    let selection: Selection = from_str(&body)?;
    selection.validate()?;
    Ok(selection.ordered.contains(&key))
}

pub(crate) fn insert_attempt(db: &Connection, attempt: &Attempt) -> Result<Id> {
    attempt.validate()?;
    let Attempt { run, key, .. } = &attempt;
    ensure!(authorized(db, *run, *key)?, "unauthorized task revision");
    verify_inputs(db, attempt)?;
    // plan() already checked capacity and bounded retry inside this write.
    db.execute(
        "INSERT INTO attempts(run,task,revision,body) VALUES(?,?,?,?)",
        params![run, key.task, key.revision, to_string(attempt)?],
    )?;
    let id = db.last_insert_rowid();
    db.execute(
        "INSERT INTO dispatch(attempt,state,changed_ms) VALUES(?,'reserved',?)",
        [id, attempt.started_ms],
    )?;
    Ok(id)
}

impl Store {
    /// Keep a writer reservation until a terminal result is committed, even
    /// through a restart or ambiguous transport failure.
    pub fn reserve_workspace(&mut self, id: Id, resource: &str) -> Result<bool> {
        ensure!(!resource.is_empty(), "Empty workspace identity");
        self.write(|db|{
            let active=db.prepare("SELECT 1 FROM dispatch WHERE attempt=? AND state='reserved'")?.exists([id])?;
            if !active { return Ok(false); }
            if let Some(held)=db.query_row("SELECT resource FROM writers WHERE attempt=?",[id],|r|r.get::<_,String>(0)).optional()? {
                return Ok(resource==held);
            }
            let agent=db.query_row("SELECT json_extract(v.body,'$.provider')!='shell' FROM attempts a JOIN revisions v ON v.task=a.task AND v.revision=a.revision WHERE a.id=?",[id],|r|r.get(0))?;
            if occupied(db,resource,agent)? {return Ok(false);}
            db.execute("INSERT INTO writers VALUES(?,?)",params![id,resource])?;
            Ok(true)
        })
    }
    /// Whether a task could take this folder now.
    pub fn folder_free(&self, resource: &str, agent: bool) -> Result<bool> {
        Ok(!occupied(&self.db, resource, agent)?)
    }
    /// Return the most recent successful attempt, even if later attempts failed.
    /// Callers must still check lineage before offering or accepting reuse.
    pub fn latest_success(&self, task: Id) -> Result<Option<Id>> {
        Ok(self.db.query_row(
            "SELECT max(a.id) FROM attempts a JOIN results r ON r.attempt=a.id
             WHERE a.task=? AND json_extract(r.body,'$.status')='Succeeded'",
            [task],
            |row| row.get(0),
        )?)
    }

    pub fn is_stale(&self, id: Id) -> Result<bool> {
        let tx = self.db.unchecked_transaction()?;
        stale(&tx, id)
    }
}

/// A shell command has its folder to itself, so a test never runs on half an
/// edit. Agents that the person put side by side share one, as they do in two
/// terminals.
pub(crate) fn occupied(db: &Connection, resource: &str, agent: bool) -> Result<bool> {
    let mut query = db.prepare_cached(
        "SELECT w.resource,json_extract(v.body,'$.provider')!='shell' FROM writers w
         JOIN attempts a ON a.id=w.attempt JOIN revisions v ON v.task=a.task AND v.revision=a.revision
         LEFT JOIN results r ON r.attempt=w.attempt
         WHERE r.attempt IS NULL AND a.task NOT IN removed",
    )?;
    let path = Path::new(resource);
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        let other: String = row.get(0)?;
        let other = Path::new(&other);
        if !(agent && row.get(1)?) && (path.starts_with(other) || other.starts_with(path)) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// The task changed after this attempt. What the tasks before it did since does
/// not matter: a new result can be of use to one task and not to another.
pub(crate) fn stale(db: &Connection, id: Id) -> Result<bool> {
    Ok(db.query_row(
        "SELECT a.revision<>t.revision FROM attempts a JOIN tasks t ON t.id=a.task WHERE a.id=?",
        [id],
        |r| r.get(0),
    )?)
}

pub(crate) fn start_selected(db: &Connection, selection: Selection) -> Result<Id> {
    selection.validate()?;

    let mut head = db.prepare(
        "SELECT r.body FROM tasks t JOIN revisions r
                 ON t.id = r.task AND t.revision = r.revision
                 WHERE t.id = ? AND t.revision = ?",
    )?;
    graph::acyclic(&schedule::tasks_for(db, &selection)?)?;
    let mut prerequisites = BTreeSet::new();
    for key in &selection.ordered {
        let body: String = head
            .query_row([key.task, key.revision], |r| r.get(0))
            .context("missing task or stale selection")?;
        let task = from_str::<Task>(&body)?;
        task.validate()?;
        prerequisites.extend(task.prerequisites());
    }
    for (&source, &id) in &selection.reuse {
        ensure!(prerequisites.contains(&source), "Unrelated reuse pin");
        successful(db, source, id)?;
    }
    db.execute(
        "INSERT INTO runs(body) VALUES (?)",
        [to_string(&selection)?],
    )?;
    let run = db.last_insert_rowid();
    db.execute("INSERT INTO run_controls VALUES(?,'active',0)", [run])?;
    Ok(run)
}

/// Whether one of these waits for the task, directly or through others.
fn comes_before(task: Id, these: &BTreeSet<Id>, tasks: &[(Key, Task)]) -> bool {
    let mut left: Vec<Id> = these.iter().copied().collect();
    let mut seen = BTreeSet::new();
    while let Some(id) = left.pop() {
        if !seen.insert(id) {
            continue;
        }
        let Some((_, found)) = tasks.iter().find(|(key, _)| key.task == id) else {
            continue;
        };
        if found.prerequisites().contains(&task) {
            return true;
        }
        left.extend(found.prerequisites());
    }
    false
}

#[cfg(test)]
mod board_tests {
    use super::*;

    #[test]
    fn a_removed_task_leaves_its_chain_joined() -> Result<()> {
        let mut store = Store::open(":memory:")?;
        let first = store.create(Task::new("First", "a"))?;
        let mut task = Task::new("Middle", "b");
        task.dependencies = vec![first.task];
        let middle = store.create(task.clone())?;
        task.dependencies = vec![middle.task];
        let last = store.create(task)?;
        store.remove(middle.task)?;
        let board = store.board_tasks()?;
        assert_eq!(board.len(), 2);
        assert_eq!(board[1].1.dependencies, [first.task]);
        assert!(store.remove(middle.task).is_err());

        // A result that the next task can use keeps the next task as it is.
        let run = store.start_selected(Selection::new(vec![first]))?;
        let (id, _) = store.claim_next(run, 1)?.unwrap();
        store.begin_send(id, 2)?;
        store.acknowledge(id, "x", 3)?;
        store.finish(id, Outcome::success(4, "ok"))?;
        store.remove(first.task)?;
        let board = store.board_tasks()?;
        assert_eq!(
            board[0].0,
            Key {
                task: last.task,
                revision: 2
            }
        );
        let mut selection = Selection::new(vec![board[0].0]);
        selection.reuse.insert(first.task, id);
        store.start_selected(selection)?;
        Ok(())
    }

    #[test]
    fn a_removed_branch_leaves_no_second_way_to_the_same_task() -> Result<()> {
        let mut store = Store::open(":memory:")?;
        let after = |title: &str, ids: &[Id]| {
            let mut task = Task::new(title, "work");
            task.dependencies = ids.to_vec();
            task
        };
        let first = store.create(Task::new("First", "work"))?;
        let left = store.create(after("Left", &[first.task]))?;
        let right = store.create(after("Right", &[first.task]))?;
        let last = store.create(after("Last", &[left.task, right.task]))?;
        store.remove(left.task)?;
        let waits = |store: &Store| -> Result<Vec<Id>> {
            let tasks = store.board_tasks()?;
            let (_, task) = tasks.iter().find(|(key, _)| key.task == last.task).unwrap();
            Ok(task.dependencies.clone())
        };
        assert_eq!(waits(&store)?, [right.task]);
        store.remove(right.task)?;
        assert_eq!(waits(&store)?, [first.task]);
        Ok(())
    }

    #[test]
    fn a_task_that_uses_no_result_goes_on_so_in_another_place() -> Result<()> {
        let mut store = Store::open(":memory:")?;
        let after = |title: &str, id: Id, ignores: &[Id]| {
            let mut task = Task::new(title, "work");
            task.provider = "claude".into();
            task.dependencies = vec![id];
            task.ignores = ignores.to_vec();
            task
        };
        let first = store.create(Task::new("First", "work"))?.task;
        let middle = store.create(after("Middle", first, &[first]))?.task;
        let last = store.create(after("Last", middle, &[]))?.task;
        let uses = |store: &Store, id: Id, source: Id| -> Result<bool> {
            let tasks = store.board_tasks()?;
            let (_, task) = tasks.iter().find(|(key, _)| key.task == id).unwrap();
            assert_eq!(task.dependencies, [source]);
            Ok(task.takes_result_of(source))
        };
        let keys = |store: &Store| store.board().map(|keys| (keys[1], keys[2]));
        let (one, other) = keys(&store)?;
        store.swap(one, other, |_| false)?;
        assert!(uses(&store, last, first)? && !uses(&store, middle, last)?);
        let (one, other) = keys(&store)?;
        store.swap(one, other, |_| false)?;
        assert!(!uses(&store, middle, first)? && uses(&store, last, middle)?);
        // The last task used the removed one, so it uses the one before that.
        store.remove(middle)?;
        assert!(uses(&store, last, first)?);
        let end = store.create(after("End", last, &[last]))?.task;
        store.remove(last)?;
        assert!(!uses(&store, end, first)?);
        Ok(())
    }

    #[test]
    fn a_finished_chain_can_be_removed_one_task_at_a_time() -> Result<()> {
        let mut store = Store::open(":memory:")?;
        let first = store.create(Task::new("First", "a"))?;
        let mut task = Task::new("Last", "b");
        task.dependencies = vec![first.task];
        let last = store.create(task)?;
        let run = store.start_selected(Selection::new(vec![first, last]))?;
        for now in [1, 5] {
            let (id, _) = store.claim_next(run, now)?.unwrap();
            store.begin_send(id, now + 1)?;
            store.acknowledge(id, &id.to_string(), now + 2)?;
            store.finish(id, Outcome::success(now + 3, "ok"))?;
        }
        for key in store.board()? {
            store.remove(key.task)?;
        }
        assert!(store.board()?.is_empty());
        Ok(())
    }

    #[test]
    fn board_tasks_returns_current_revisions_in_position_then_id_order() -> Result<()> {
        let mut store = Store::open(":memory:")?;
        assert!(store.board_tasks()?.is_empty());

        let original = Task::new("Draft", "Write");
        let review = Task::new("Review", "Check");
        let setup = Task::new("Setup", "Prepare");
        let old = store.create(original.clone())?;
        let second = store.create(review.clone())?;
        let third = store.create(setup.clone())?;
        store.move_card(third.task, -1)?;
        store.move_card(old.task, 1)?;
        let revised = Task::new("Final", "Publish");
        let current = store.edit(old, revised.clone())?;

        assert_eq!(
            store.board_tasks()?,
            vec![(third, setup), (current, revised), (second, review)]
        );
        assert_eq!(store.task(old)?, original);
        Ok(())
    }

    #[test]
    fn board_tasks_rejects_corrupt_or_missing_current_revision() -> Result<()> {
        let mut store = Store::open(":memory:")?;
        store.create(Task::new("Healthy", "Check"))?;
        let original = Task::new("Draft", "Write");
        let old = store.create(original.clone())?;
        let current = store.edit(old, Task::new("Final", "Publish"))?;
        let mut invalid = original.clone();
        invalid.timeout_ms = 0;
        // Point the test task at incomplete imports. Never mutate immutable history.
        for (revision, body) in [
            (3, Some(to_string(&invalid)?)),
            (4, Some("{".into())),
            (5, None),
        ] {
            if let Some(json) = body {
                store.db.execute(
                    "INSERT INTO revisions VALUES (?,?,?)",
                    params![current.task, revision, json],
                )?;
            }
            assert_eq!(
                store.db.execute(
                    "UPDATE tasks SET revision = ? WHERE id = ?",
                    [revision, current.task]
                )?,
                1
            );
            if revision == 3 {
                assert_eq!(
                    store.task(Key {
                        revision,
                        ..current
                    })?,
                    invalid
                );
            }
            assert!(store.board_tasks().is_err());
        }
        assert_eq!(store.task(old)?, original);
        Ok(())
    }
}
