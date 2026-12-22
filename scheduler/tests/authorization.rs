use anyhow::Result;
use canopy_scheduler::{Attempt, Id, Input, Key, Outcome, Selection, Store, Target, Task};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::{env, fs, path::PathBuf, process, time::SystemTime};

struct Database(PathBuf);

impl Database {
    fn new() -> Result<Self> {
        let nanos = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)?
            .as_nanos();
        static SERIAL: AtomicUsize = AtomicUsize::new(0);
        let serial = SERIAL.fetch_add(1, Ordering::Relaxed);
        let dir = env::temp_dir().join(format!("canopy-auth-{}-{nanos}-{serial}", process::id()));
        fs::create_dir(&dir)?;
        Ok(Self(dir))
    }

    fn open(&self) -> Result<Store> {
        Store::open(self.0.join("tasks.sqlite"))
    }
}

impl Drop for Database {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn denied(store: &mut Store, run: Id, key: Key) -> Result<()> {
    assert!(!store.authorized(run, key)?);
    assert!(store.record_attempt(Attempt::new(run, key, 10)).is_err());
    Ok(())
}

#[test]
fn board_changes_never_expand_or_reorder_a_run() -> Result<()> {
    let db = Database::new()?;
    let mut store = db.open()?;
    let prerequisite = store.create(Task::new("Draft", "Prepare input"))?;
    let mut task = Task::new("Review", "Read input");
    task.dependencies.push(prerequisite.task);
    let review = store.create(task)?;
    let other = store.create(Task::new("Other", "Check build"))?;
    let preview = Selection::new(vec![other, review]);
    assert!(store.selection(1).is_err());
    denied(&mut store, 1, review)?;
    let run = store.start_selected(preview.clone())?;
    assert_eq!(run, 1);
    denied(&mut store, run, prerequisite)?;
    let late = store.create(Task::new("Late", "Unselected"))?;
    denied(&mut store, run, late)?;
    let edited = store.edit(late, Task::new("Late", "Changed"))?;
    denied(&mut store, run, edited)?;
    store.move_card(edited.task, 500)?;
    store.move_card(other.task, 600)?;
    let board = store.board()?;
    assert_eq!(board.last(), Some(&other));
    drop(store);

    let mut store = db.open()?;
    assert_eq!(store.board()?, board);
    assert_eq!(store.selection(run)?, preview);
    assert!(store.authorized(run, review)?);
    assert!(store.authorized(run, other)?);
    denied(&mut store, run, edited)?;
    denied(&mut store, run, prerequisite)?;
    Ok(())
}

#[test]
fn second_writer_invalidates_old_selection_and_stale_edits() -> Result<()> {
    let db = Database::new()?;
    let mut first = db.open()?;
    let original = Task::new("Read", "  /review\r\n$skill 雪\n");
    let old = first.create(original.clone())?;
    let preview = Selection::new(vec![old]);
    let run = first.start_selected(preview.clone())?;
    assert!(first.authorized(run, old)?);

    let mut second = db.open()?;
    let mut changed = original.clone();
    changed.instruction.push_str("more");
    let new = second.edit(old, changed.clone())?;
    assert_eq!(old.task, new.task);
    assert!(new.revision > old.revision);
    assert!(first.edit(old, original.clone()).is_err());
    assert!(first.start_selected(preview.clone()).is_err());
    denied(&mut first, run, old)?;
    denied(&mut first, run, new)?;
    assert_eq!(first.selection(run)?, preview);
    assert_eq!(first.task(old)?, original);
    assert_eq!(first.task(new)?, changed);
    let fresh = first.start_selected(Selection::new(vec![new]))?;
    assert!(second.authorized(fresh, new)?);
    denied(&mut second, run, new)?;
    denied(&mut second, fresh, old)?;
    Ok(())
}

#[test]
fn changing_target_dependencies_or_inputs_requires_reselection() -> Result<()> {
    let db = Database::new()?;
    let mut store = db.open()?;
    let input = store.create(Task::new("Input", "Write report"))?;
    let mut task = Task::new("Check", "Review");
    let mut key = store.create(task.clone())?;
    task.target = Target::Existing("session-b".into());
    let retargeted = task.clone();
    task.dependencies.push(input.task);
    let dependent = task.clone();
    task.inputs.insert(
        "report".into(),
        Input {
            source: input.task,
            output: "summary".into(),
        },
    );
    for change in [retargeted, dependent, task] {
        let run = store.start_selected(Selection::new(vec![key]))?;
        assert!(store.authorized(run, key)?);
        let updated = store.edit(key, change)?;
        denied(&mut store, run, key)?;
        denied(&mut store, run, updated)?;
        key = updated;
    }
    Ok(())
}

#[test]
fn invalid_selections_leave_no_partially_authorized_run() -> Result<()> {
    let db = Database::new()?;
    let mut store = db.open()?;
    let a = store.create(Task::new("A", "One"))?;
    let b = store.create(Task::new("B", "Two"))?;
    let old = store.start_selected(Selection::new(vec![b]))?;
    let current = store.edit(b, Task::new("B", "Updated"))?;
    let missing = Key {
        task: Id::MAX,
        revision: 1,
    };
    for keys in [vec![], vec![a, a], vec![a, b], vec![a, missing]] {
        assert!(store.start_selected(Selection::new(keys)).is_err());
        assert!(store.selection(old + 1).is_err());
    }
    drop(store);
    let mut store = db.open()?;
    assert_eq!(store.selection(old)?.ordered, vec![b]);
    denied(&mut store, old, a)?;
    let next = store.start_selected(Selection::new(vec![current]))?;
    assert_eq!(next, old + 1);
    denied(&mut store, next, a)?;
    Ok(())
}

#[test]
fn attempts_and_completed_results_survive_edits_and_restart() -> Result<()> {
    let db = Database::new()?;
    let mut store = db.open()?;
    let original = Task::new("Inspect", "/check\n  $input\n");
    let key = store.create(original.clone())?;
    let run = store.start_selected(Selection::new(vec![key]))?;
    let attempt = Attempt::new(run, key, 10);
    let id = store.record_attempt(attempt.clone())?;
    assert!(store.record_attempt(Attempt::new(run, key, 11)).is_err());
    drop(store);

    let mut store = db.open()?;
    assert_eq!(store.attempt(id)?, attempt);
    assert_eq!(store.outcome(id)?, None);
    assert!(store.record_attempt(Attempt::new(run, key, 12)).is_err());
    let result = Outcome::success(20, "first result\n");
    assert!(store.finish(id, result.clone()).is_err());
    assert!(store.begin_send(id, 13)?);
    store.acknowledge(id, "test-1", 14)?;
    store.finish(id, result.clone())?;
    assert!(store.record_attempt(Attempt::new(run, key, 21)).is_err());
    let updated = store.edit(key, Task::new("Inspect", "Check again"))?;
    let next = store.start_selected(Selection::new(vec![updated]))?;
    let second = store.record_attempt(Attempt::new(next, updated, 30))?;
    drop(store);

    let mut store = db.open()?;
    assert!(store
        .finish(id, Outcome::success(40, "replacement"))
        .is_err());
    assert_eq!(store.selection(run)?.ordered, vec![key]);
    assert_eq!(store.task(key)?, original);
    assert_eq!(store.attempt(id)?, attempt);
    assert_eq!(store.outcome(id)?, Some(result));
    assert_eq!(store.outcome(second)?, None);
    denied(&mut store, run, key)?;
    denied(&mut store, run, updated)?;
    Ok(())
}

#[test]
fn pin_provenance_and_completion_are_checked_before_commit() -> Result<()> {
    let mut db = Store::open(":memory:")?;
    let mut source = Task::new("Draft", "Draft");
    source.checks.push("lint".into());
    let a = db.create(source)?;
    let mut target = Task::new("Review", "Review {{draft}}");
    target.inputs.insert(
        "draft".into(),
        Input {
            source: a.task,
            output: "output".into(),
        },
    );
    let b = db.create(target)?;
    let run = db.start_selected(Selection::new(vec![a, b]))?;
    let id = db.record_attempt(Attempt::new(run, a, 10))?;
    let mut selection = Selection::new(vec![b]);
    selection.reuse.insert(a.task, id);
    assert!(db.start_selected(selection.clone()).is_err());
    assert!(db.begin_send(id, 10)?);
    db.acknowledge(id, "test-2", 10)?;
    assert!(db.finish(id, Outcome::success(11, "draft")).is_err());
    let mut result = Outcome::success(9, "draft");
    result.checks.insert("lint".into(), true);
    assert!(db.finish(id, result.clone()).is_err());
    assert_eq!(db.outcome(id)?, None);
    result.finished_ms = 11;
    db.finish(id, result)?;
    let other = db.start_selected(Selection::new(vec![b]))?;
    let mut request = Attempt::new(other, b, 12);
    request.resolved_inputs.insert("draft".into(), id);
    assert!(db.record_attempt(request.clone()).is_err());
    let reused = db.start_selected(selection)?;
    request.run = reused;
    request.resolved_inputs.clear();
    assert!(db.record_attempt(request.clone()).is_err());
    request.resolved_inputs.insert("draft".into(), id + 1);
    assert!(db.record_attempt(request.clone()).is_err());
    request.resolved_inputs.insert("draft".into(), id);
    db.record_attempt(request.clone())?;
    request.run = run;
    db.record_attempt(request)?;
    Ok(())
}
