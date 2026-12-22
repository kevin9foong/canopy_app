use anyhow::Result;
use canopy_scheduler::{Input, Selection, Store, Task};
use rusqlite::Connection;
use std::{env, fs, process, time::SystemTime};

#[test]
fn windows_cannot_overwrite_or_start_an_outdated_preview() -> Result<()> {
    let nanos = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)?
        .as_nanos();
    let dir = env::temp_dir().join(format!("canopy-queue-{}-{nanos}", process::id()));
    fs::create_dir(&dir)?;
    let path = dir.join("tasks.sqlite");
    let mut first = Store::open(&path)?;
    let mut second = Store::open(&path)?;
    assert_eq!(second.queue()?, (0, vec![]));
    assert!(second.start_queue(0, Selection::new(vec![])).is_err());
    let a = first.create(Task::new("A", "One"))?;
    let b = first.create(Task::new("B", "Two"))?;
    let mut dependent = Task::new("C", "Three");
    dependent.dependencies.push(a.task);
    let c = first.create(dependent)?;
    first.replace_queue(0, vec![a, b])?;
    assert!(second.replace_queue(0, vec![c]).is_err());
    assert_eq!(second.queue()?, (1, vec![a, b]));
    second.replace_queue(1, vec![b, a])?;
    first.move_card(a.task, -1)?;
    assert_eq!(first.queue()?, (2, vec![b, a]));
    let preview = Selection::new(vec![b, a]);
    assert!(first.start_queue(1, preview.clone()).is_err());
    for keys in [vec![a, b], vec![b], vec![b, a, c]] {
        assert!(first.start_queue(2, Selection::new(keys)).is_err());
    }
    assert!(first.selection(1).is_err());

    // Abort the clear after run insertion to verify the whole write rolls back.
    let fault = Connection::open(&path)?;
    fault.execute_batch(
        "CREATE TRIGGER fail_clear BEFORE UPDATE ON queue
         BEGIN SELECT RAISE(ABORT, 'queue write failed'); END;",
    )?;
    assert!(second.start_queue(2, preview.clone()).is_err());
    assert!(first.selection(1).is_err());
    assert_eq!(first.queue()?, (2, preview.ordered.clone()));
    fault.execute_batch("DROP TRIGGER fail_clear")?;
    drop((fault, first, second));

    let mut reopened = Store::open(&path)?;
    let run = reopened.start_queue(2, preview.clone())?;
    assert_eq!(reopened.queue()?, (3, vec![]));
    assert_eq!(reopened.selection(run)?, preview);
    assert!(!reopened.authorized(run, c)?);
    assert!(reopened.attempt(1).is_err());
    reopened.replace_queue(3, vec![b, a])?;
    assert!(reopened.start_queue(2, preview).is_err());
    assert!(reopened.selection(run + 1).is_err());
    drop(reopened);
    fs::remove_dir_all(dir)?;
    Ok(())
}

#[test]
fn changed_inputs_require_explicit_reselection() -> Result<()> {
    let mut db = Store::open(":memory:")?;
    let source = db.create(Task::new("Draft", "Prepare"))?;
    let mut task = Task::new("Review", "Read");
    let old = db.create(task.clone())?;
    db.replace_queue(0, vec![old])?;
    task.inputs.insert(
        "draft".into(),
        Input {
            source: source.task,
            output: "output".into(),
        },
    );
    let current = db.edit(old, task)?;
    db.replace_queue(1, vec![source, old])?;
    assert!(db.replace_queue(2, vec![old, old]).is_err());
    assert!(db.replace_queue(2, vec![old, current]).is_err());
    for key in [old, current] {
        assert!(db
            .start_queue(2, Selection::new(vec![source, key]))
            .is_err());
    }
    assert_eq!(db.queue()?, (2, vec![source, old]));
    assert!(db.selection(1).is_err());
    db.replace_queue(2, vec![source])?;
    assert!(db.replace_queue(3, vec![source, old]).is_err());
    db.replace_queue(3, vec![source, current])?;
    let selected = Selection::new(vec![source, current]);
    let mut invalid = selected.clone();
    invalid.concurrency = 0;
    assert!(db.start_queue(4, invalid).is_err());
    let run = db.start_queue(4, selected)?;
    assert!(db.authorized(run, current)?);
    assert!(!db.authorized(run, old)?);
    Ok(())
}

#[test]
fn parked_writer_leaves_capacity_for_independent_work() -> Result<()> {
    let mut db = Store::open(":memory:")?;
    let a = db.create(Task::new("A", "one"))?;
    let b = db.create(Task::new("B", "two"))?;
    let c = db.create(Task::new("C", "three"))?;
    let mut s = Selection::new(vec![a, b, c]);
    s.concurrency = 2;
    let run = db.start_selected(s)?;
    let paths = [
        (a, "repo".into()),
        (b, "repo/sub".into()),
        (c, "other".into()),
    ]
    .into_iter()
    .collect();
    let first = db.claim_workspace(run, 1, &paths)?.unwrap();
    assert_eq!(db.attempt(first)?.key, a);
    let second = db.claim_workspace(run, 2, &paths)?.unwrap();
    assert_eq!(db.attempt(second)?.key, c);
    assert!(db.claim_workspace(run, 3, &paths)?.is_none());
    Ok(())
}
