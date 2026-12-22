use anyhow::Result;
use canopy_scheduler::{
    Attempt, Dispatch, Id, Key, Limits, Outcome, Selection, Status, Store, Task,
};
use std::collections::BTreeMap;

// Synthetic scheduler milliseconds. These tests do not measure elapsed uptime.
const START: i64 = 1_800_000_000_000;
const CUTOFF: i64 = START + 12 * 60 * 60 * 1000;
const WAKE: i64 = CUTOFF + 90_000;

fn start(store: &mut Store, selected: Vec<Key>) -> Result<Id> {
    store.replace_queue(0, selected.clone())?;
    store.start_limited(
        1,
        Selection::new(selected),
        Limits {
            deadline: Some(CUTOFF),
            max_attempts: 10,
            awake: true,
        },
        START,
    )
}

#[test]
fn delayed_send_retires_reservation_and_prevents_backdated_followup() -> Result<()> {
    let mut store = Store::open(":memory:")?;
    let reserved = store.create(Task::new("Reserved", "inspect"))?;
    let next = store.create(Task::new("Next", "review"))?;
    let run = start(&mut store, vec![reserved, next])?;
    let (id, attempt) = store.claim_next(run, CUTOFF - 2)?.unwrap();
    assert_eq!(attempt.key, reserved);

    // The first clock sample after sleep happens inside the send transaction.
    assert!(!store.begin_send_at(id, || WAKE)?);
    assert_eq!(store.dispatch(id)?, Dispatch::NotSent);
    assert_eq!(store.outcome(id)?.unwrap().status, Status::Cancelled);
    assert!(store.pending()?.is_empty());
    assert!(store.acknowledge(id, "spurious", WAKE).is_err());

    // Roll back to after the original reservation, with capacity and budget left.
    let rollback = CUTOFF - 1;
    assert!(store.claim_next(run, rollback)?.is_none());
    assert!(store
        .record_attempt(Attempt::new(run, next, rollback))
        .is_err());
    assert!(store.attempt_ids(next.task)?.is_empty());
    assert_eq!(store.attempt_ids(reserved.task)?, vec![id]);
    Ok(())
}

#[test]
fn parked_writer_survives_cutoff_and_recovery_without_replay() -> Result<()> {
    let mut store = Store::open(":memory:")?;
    let mut task = Task::new("Await approval", "inspect");
    task.provider = "codex".into();
    let held = store.create(task)?;
    let sibling = store.create(Task::new("Same workspace", "review"))?;
    let free = store.create(Task::new("Independent", "check"))?;
    let excluded = store.create(Task::new("Unselected", "skip"))?;
    let paths = BTreeMap::from([
        (held, "repo".into()),
        (sibling, "repo/subdir".into()),
        (free, "other".into()),
        (excluded, "excluded".into()),
    ]);
    let run = start(&mut store, vec![held, sibling, free])?;
    assert!(store
        .record_attempt(Attempt::new(run, excluded, START))
        .is_err());
    let id = store.claim_workspace(run, START, &paths)?.unwrap();
    let attempt = store.attempt(id)?;
    assert_eq!(attempt.key, held);
    assert!(store.begin_send(id, START)?);
    assert!(store.park(id, "approval").is_err());
    store.acknowledge(id, "receipt", START + 1)?;
    store.park(id, "approval")?;

    // With a single slot, parking frees capacity but retains the writer lease.
    let independent = store.claim_workspace(run, CUTOFF - 3, &paths)?.unwrap();
    assert_eq!(store.attempt(independent)?.key, free);
    assert!(store.begin_send(independent, CUTOFF - 3)?);
    store.acknowledge(independent, "other", CUTOFF - 2)?;
    store.finish(independent, Outcome::success(CUTOFF - 1, "done"))?;
    assert!(store.claim_workspace(run, CUTOFF - 1, &paths)?.is_none());
    assert!(store.claim_workspace(run, CUTOFF, &paths)?.is_none());
    store.recover(WAKE)?;
    assert!(store.resume(run, CUTOFF - 1).is_err());
    store.resume(run, WAKE + 1)?;
    assert!(!store.begin_send(id, WAKE + 2)?);
    assert!(store.reconcile_not_sent(id, WAKE + 2).is_err());
    assert_eq!(
        store.pending()?,
        vec![(id, attempt, Dispatch::Acknowledged("receipt".into()))]
    );

    // An independent run has no cutoff. Only the unresolved writer can block it.
    let other = store.start_selected(Selection::new(vec![sibling]))?;
    assert!(store.claim_workspace(other, WAKE + 3, &paths)?.is_none());
    assert!(store.unpark(id, WAKE + 4)?);
    store.finish(id, Outcome::success(WAKE + 5, "approved"))?;
    assert!(store.claim_workspace(run, WAKE + 6, &paths)?.is_none());
    let released = store.claim_workspace(other, WAKE + 6, &paths)?.unwrap();
    assert_eq!(store.attempt(released)?.key, sibling);
    assert_eq!(store.attempt_ids(held.task)?, vec![id]);
    assert_eq!(store.attempt_ids(free.task)?, vec![independent]);
    assert!(store.attempt_ids(excluded.task)?.is_empty());
    Ok(())
}
