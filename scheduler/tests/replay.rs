use canopy_scheduler::*;
use std::{collections::BTreeSet, env, fs, path::PathBuf, process};

struct Database(PathBuf);

impl Database {
    fn new(name: &str) -> Self {
        let path = env::temp_dir().join(format!("canopy-replay-{}-{name}", process::id()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn open(&self) -> Store {
        Store::open(self.0.join("scheduler.sqlite")).unwrap()
    }
}

impl Drop for Database {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

fn selected(db: &mut Store, retries: u8) -> (Id, Key) {
    let mut task = Task::new("selected", "run");
    task.retries = retries;
    let key = db.create(task).unwrap();
    let run = db.start_selected(Selection::new(vec![key])).unwrap();
    db.create(Task::new("outside snapshot", "never send"))
        .unwrap();
    (run, key)
}

fn idle(db: &mut Store, run: Id, now: i64) {
    assert!(db.plan(run, now).unwrap().ready.is_empty());
    assert!(db.claim_next(run, now).unwrap().is_none());
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Crash {
    Reserved,
    BeforeIo,
    LostAck,
    AckPersisted,
}

#[test]
fn replay_dispatch_boundaries() {
    use Crash::*;
    let mut sent = BTreeSet::new();
    let mut duplicates = 0;
    let mut unauthorized = 0;
    let file = Database::new("boundaries");
    for crash in [Reserved, BeforeIo, LostAck, AckPersisted] {
        for restarts in 1..=3 {
            let mut db = file.open();
            let (run, key) = selected(&mut db, 1);
            let (id, _) = db.claim_next(run, 1).unwrap().unwrap();
            let token = format!("receipt-{id}");
            let mut send = |db: &Store| {
                let attempt = db.attempt(id).unwrap();
                if (attempt.run, attempt.key) != (run, key) {
                    unauthorized += 1;
                }
                if !sent.insert(id) {
                    duplicates += 1;
                }
            };
            assert_eq!(db.dispatch(id).unwrap(), Dispatch::Reserved);
            if crash != Reserved {
                assert!(db.begin_send(id, 2).unwrap());
                if crash != BeforeIo {
                    send(&db);
                }
                if crash == AckPersisted {
                    db.acknowledge(id, &token, 3).unwrap();
                }
            }
            drop(db);
            for replay in 0..restarts {
                let mut db = file.open();
                let now = 10 + replay;
                idle(&mut db, run, now);
                if crash == Reserved && replay == 0 {
                    assert_eq!(db.dispatch(id).unwrap(), Dispatch::Reserved);
                }
                let permit = db.begin_send(id, now).unwrap();
                if permit {
                    send(&db);
                }
                assert_eq!(permit, crash == Reserved && replay == 0);
                if crash == AckPersisted {
                    assert_eq!(
                        db.dispatch(id).unwrap(),
                        Dispatch::Acknowledged(token.clone())
                    );
                } else {
                    assert_eq!(db.dispatch(id).unwrap(), Dispatch::Unknown);
                    assert!(db.finish(id, Outcome::success(now, "premature")).is_err());
                    assert!(db.outcome(id).unwrap().is_none());
                }
            }
            let mut db = file.open();
            if crash == BeforeIo {
                assert!(!sent.contains(&id));
                db.reconcile_not_sent(id, 20).unwrap();
                drop(db);
                db = file.open();
                assert_eq!(db.dispatch(id).unwrap(), Dispatch::NotSent);
                assert_eq!(db.outcome(id).unwrap().unwrap().status, Status::Failed);
                assert!(db.acknowledge(id, &token, 21).is_err());
                let (retry, attempt) = db.claim_next(run, 22).unwrap().unwrap();
                assert_ne!(retry, id);
                assert_eq!(attempt.key, key);
                assert!(db.begin_send(retry, 23).unwrap());
                db.reconcile_not_sent(retry, 24).unwrap();
            } else {
                assert!(sent.contains(&id));
                db.acknowledge(id, &token, 20).unwrap();
                db.acknowledge(id, &token, 21).unwrap();
                assert!(db.acknowledge(id, "conflict", 22).is_err());
                assert!(db.reconcile_not_sent(id, 23).is_err());
                assert_eq!(db.dispatch(id).unwrap(), Dispatch::Acknowledged(token));
                db.finish(id, Outcome::success(24, "done")).unwrap();
            }
            drop(db);
            let mut db = file.open();
            assert!(!db.begin_send(id, 25).unwrap());
            idle(&mut db, run, 25);
        }
    }
    assert_eq!((sent.len(), duplicates, unauthorized), (9, 0, 0));
}

#[test]
fn only_failure_can_consume_retry_budget() {
    let file = Database::new("retry");
    for retries in 0..=3 {
        for status in [
            Status::Failed,
            Status::Cancelled,
            Status::Interrupted,
            Status::Succeeded,
        ] {
            let (run, key) = selected(&mut file.open(), retries);
            let mut ids = BTreeSet::new();
            let limit = if status == Status::Failed { retries } else { 0 };
            for index in 0..=limit {
                let mut db = file.open();
                let now = 10 * i64::from(index);
                let (id, attempt) = db.claim_next(run, now).unwrap().unwrap();
                assert!(ids.insert(id));
                assert_eq!((attempt.run, attempt.key), (run, key));
                assert!(db.begin_send(id, now + 1).unwrap());
                db.acknowledge(id, &format!("receipt-{id}"), now + 2)
                    .unwrap();
                let mut outcome = Outcome::success(now + 3, "result");
                outcome.status = status.clone();
                db.finish(id, outcome).unwrap();
            }
            let mut db = file.open();
            idle(&mut db, run, 100);
            for id in ids {
                assert_eq!(db.outcome(id).unwrap().unwrap().status, status);
                assert!(!db.begin_send(id, 101).unwrap());
            }
        }
    }
}

#[test]
fn recheck_control_and_revision_before_send() {
    let file = Database::new("controls");
    for action in ["resume", "cancel", "edit"] {
        let mut db = file.open();
        let (run, key) = selected(&mut db, 1);
        db.pause(run, 1).unwrap();
        drop(db);
        let mut db = file.open();
        assert_eq!(db.run_state(run).unwrap(), RunState::Paused);
        idle(&mut db, run, 2);
        db.resume(run, 3).unwrap();
        let (id, _) = db.claim_next(run, 4).unwrap().unwrap();
        db.pause(run, 5).unwrap();
        assert!(!db.begin_send(id, 6).unwrap());
        if action == "cancel" {
            db.cancel(run, 7).unwrap();
        } else {
            db.resume(run, 7).unwrap();
            if action == "edit" {
                db.edit(key, Task::new("edited", "never send")).unwrap();
            }
        }
        drop(db);
        let mut db = file.open();
        if action == "cancel" {
            assert_eq!(db.run_state(run).unwrap(), RunState::Cancelled);
            assert!(db.resume(run, 8).is_err());
            assert_eq!(db.run_state(run).unwrap(), RunState::Cancelled);
        } else {
            assert_eq!(db.run_state(run).unwrap(), RunState::Active);
        }
        assert_eq!(db.begin_send(id, 9).unwrap(), action == "resume");
        idle(&mut db, run, 10);
    }
}

#[test]
fn cancelled_unknown_holds_lease_until_late_completion() {
    let file = Database::new("late");
    let mut db = file.open();
    let mut task = Task::new("shared", "work");
    task.target = Target::Existing("shared".into());
    task.retries = 1;
    let key = db.create(task).unwrap();
    let queued = db.create(Task::new("queued", "never send")).unwrap();
    let run = db
        .start_selected(Selection::new(vec![key, queued]))
        .unwrap();
    let other = db.start_selected(Selection::new(vec![key])).unwrap();
    let (id, _) = db.claim_next(run, 1).unwrap().unwrap();
    assert!(db.begin_send(id, 2).unwrap());
    db.cancel(run, 3).unwrap();
    drop(db);
    let mut db = file.open();
    assert_eq!(db.dispatch(id).unwrap(), Dispatch::Unknown);
    idle(&mut db, other, 4);
    db.acknowledge(id, "late", 5).unwrap();
    idle(&mut db, other, 6);
    let mut failed = Outcome::success(7, "error");
    failed.status = Status::Failed;
    db.finish(id, failed).unwrap();
    drop(db);
    let mut db = file.open();
    idle(&mut db, run, 8);
    assert_eq!(db.claim_next(other, 9).unwrap().unwrap().1.key, key);
}

#[test]
fn edit_frees_only_unsent_reservations() {
    let mut db = Store::open(":memory:").unwrap();
    let task = Task::new("work", "original");
    let a = db.create(task.clone()).unwrap();
    let b = db.create(task.clone()).unwrap();
    let run = db.start_selected(Selection::new(vec![a, b])).unwrap();
    let (id, _) = db.claim_next(run, 1).unwrap().unwrap();
    db.edit(a, Task::new("edited", "not authorized")).unwrap();
    assert_eq!(db.dispatch(id).unwrap(), Dispatch::NotSent);
    assert!(!db.begin_send(id, 2).unwrap());
    let (next, attempt) = db.claim_next(run, 3).unwrap().unwrap();
    assert_eq!(attempt.key, b);
    assert!(db.begin_send(next, 4).unwrap());
    db.edit(b, Task::new("edited", "not authorized")).unwrap();
    assert_eq!(db.dispatch(next).unwrap(), Dispatch::Unknown);
    assert_eq!(db.outcome(next).unwrap(), None);
}

#[test]
fn recover_pending_from_storage_alone() {
    let file = Database::new("unknown");
    {
        let mut db = file.open();
        for n in 0..3 {
            let (run, _) = selected(&mut db, 0);
            let (id, _) = db.claim_next(run, 1).unwrap().unwrap();
            if n > 0 {
                assert!(db.begin_send(id, 2).unwrap());
            }
            if n == 1 {
                db.cancel(run, 3).unwrap();
            }
            if n == 2 {
                db.acknowledge(id, "recorded", 3).unwrap();
            }
        }
    }
    let mut db = file.open();
    let pending = db.pending().unwrap();
    assert_eq!(pending.len(), 3);
    assert_eq!(pending[0].2, Dispatch::Reserved);
    assert_eq!(pending[1].2, Dispatch::Unknown);
    assert_eq!(pending[2].2, Dispatch::Acknowledged("recorded".into()));
    for (id, _, state) in pending {
        assert_eq!(db.begin_send(id, 4).unwrap(), state == Dispatch::Reserved);
    }
}

#[test]
fn competing_dispatchers_get_one_permit_and_replayed_resume_cannot_unpause() {
    let file = Database::new("contested");
    let mut db = file.open();
    let (run, _) = selected(&mut db, 1);
    let (id, _) = db.claim_next(run, 1).unwrap().unwrap();
    db.pause(run, 2).unwrap();
    assert!(db.resume(run, 2).is_err());
    db.resume(run, 3).unwrap();
    db.pause(run, 4).unwrap();
    assert!(db.resume(run, 3).is_err());
    assert!(!db.begin_send(id, 5).unwrap());
    db.resume(run, 6).unwrap();
    let gate = std::sync::Barrier::new(2);
    let permits = std::thread::scope(|scope| {
        let start = || {
            let mut s = file.open();
            gate.wait();
            s.begin_send(id, 7).unwrap()
        };
        let a = scope.spawn(start);
        let b = scope.spawn(start);
        usize::from(a.join().unwrap()) + usize::from(b.join().unwrap())
    });
    assert_eq!(permits, 1);
    assert_eq!(db.dispatch(id).unwrap(), Dispatch::Unknown);
    assert!(db.finish(id, Outcome::success(8, "no receipt")).is_err());
}
