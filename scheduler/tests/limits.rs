use anyhow::Result;
use canopy_scheduler::*;
use std::collections::BTreeMap;

const LIMITS: Limits = Limits {
    deadline: Some(100),
    max_attempts: 2,
    awake: true,
};

#[test]
fn invalid_limits_leave_the_reviewed_queue_intact() -> Result<()> {
    let mut store = Store::open(":memory:")?;
    let key = store.create(Task::new("A", "work"))?;
    store.replace_queue(0, vec![key])?;
    for (deadline, max_attempts) in [(Some(9), 1), (Some(10), 1), (None, 0), (None, 10001)] {
        let limits = Limits {
            deadline,
            max_attempts,
            awake: false,
        };
        assert!(store
            .start_limited(1, Selection::new(vec![key]), limits, 10)
            .is_err());
        assert_eq!(store.queue()?, (1, vec![key]));
    }
    let limits = Limits {
        deadline: None,
        max_attempts: 10_000,
        awake: false,
    };
    let run = store.start_limited(1, Selection::new(vec![key]), limits, 10)?;
    assert_eq!(store.limits(run)?, Some(limits));
    assert!(store.claim_next(run, 9)?.is_none());
    assert!(store.claim_next(run, 10)?.is_some());
    Ok(())
}

#[test]
fn retries_spend_the_same_budget_as_other_tasks() -> Result<()> {
    let mut store = Store::open(":memory:")?;
    let mut task = Task::new("A", "work");
    task.retries = 2;
    let a = store.create(task)?;
    let b = store.create(Task::new("B", "work"))?;
    let paths = BTreeMap::from([(a, "a".into()), (b, "b".into())]);
    store.replace_queue(0, vec![a, b])?;
    let run = store.start_limited(1, Selection::new(vec![a, b]), LIMITS, 10)?;
    for now in [10, 20] {
        let (id, attempt) = store.claim_next(run, now)?.unwrap();
        assert_eq!(attempt.key, a);
        assert!(store.begin_send(id, now)?);
        store.reconcile_not_sent(id, now + 1)?;
    }
    assert!(store.claim_next(run, 30)?.is_none());
    assert!(store.claim_workspace(run, 30, &paths)?.is_none());
    assert!(store.record_attempt(Attempt::new(run, a, 30)).is_err());
    let other = store.start_selected(Selection::new(vec![b]))?;
    assert_eq!(store.limits(other)?, None);
    assert!(store.claim_workspace(other, 200, &paths)?.is_some());
    Ok(())
}

#[test]
fn expiry_survives_reopen_and_clock_rollback_while_active_work_finishes() -> Result<()> {
    let path = std::env::temp_dir().join(format!(
        "canopy-limits-{}-{}.sqlite",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_nanos()
    ));
    let mut store = Store::open(&path)?;
    let a = store.create(Task::new("A", "work"))?;
    let b = store.create(Task::new("B", "work"))?;
    let paths = BTreeMap::from([(a, "a".into()), (b, "b".into())]);
    store.replace_queue(0, vec![a, b])?;
    let mut selection = Selection::new(vec![a, b]);
    selection.concurrency = 2;
    let run = store.start_limited(1, selection, LIMITS, 10)?;
    let id = store.claim_workspace(run, 80, &paths)?.unwrap();
    assert!(store.begin_send(id, 80)?);
    store.acknowledge(id, "accepted", 90)?;
    assert!(store.claim_next(run, 85)?.is_none());
    assert!(store.claim_workspace(run, 100, &paths)?.is_none());
    drop(store);
    let mut store = Store::open(&path)?;
    assert_eq!(store.limits(run)?, Some(LIMITS));
    assert!(store.claim_next(run, 99)?.is_none());
    store.finish(id, Outcome::success(110, "done"))?;
    assert_eq!(store.outcome(id)?.unwrap().status, Status::Succeeded);
    assert!(store.claim_next(run, 111)?.is_none());
    drop(store);
    std::fs::remove_file(path)?;
    Ok(())
}

#[test]
fn a_reservation_cannot_be_sent_at_the_deadline() -> Result<()> {
    let mut store = Store::open(":memory:")?;
    let key = store.create(Task::new("A", "work"))?;
    store.replace_queue(0, vec![key])?;
    let run = store.start_limited(1, Selection::new(vec![key]), LIMITS, 10)?;
    let (id, _) = store.claim_next(run, 99)?.unwrap();
    assert!(!store.begin_send(id, 100)?);
    assert!(!store.begin_send(id, 99)?);
    Ok(())
}

#[test]
fn expiry_survives_legacy_attempt_error() -> Result<()> {
    let mut store = Store::open(":memory:")?;
    let a = store.create(Task::new("A", "work"))?;
    store.replace_queue(0, vec![a])?;
    let run = store.start_limited(1, Selection::new(vec![a]), LIMITS, 10)?;
    assert!(store.record_attempt(Attempt::new(run, a, 100)).is_err());
    assert!(store.plan(run, 99)?.ready.is_empty());
    assert!(store.claim_next(run, 99)?.is_none());
    Ok(())
}
