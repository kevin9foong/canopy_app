use canopy_scheduler::{Attempt, Block, Id, Key, Outcome, Selection, Status, Store, Target, Task};
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Barrier,
};
use std::{env, fs, path::PathBuf, process, thread, time::SystemTime};

struct Database(PathBuf);

impl Database {
    fn new() -> Self {
        static SERIAL: AtomicUsize = AtomicUsize::new(0);
        let serial = SERIAL.fetch_add(1, Ordering::Relaxed);
        let nanos = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = env::temp_dir().join(format!("canopy-leases-{}-{nanos}-{serial}", process::id()));
        fs::create_dir(&dir).unwrap();
        Self(dir)
    }

    fn open(&self) -> Store {
        Store::open(self.0.join("tasks.sqlite")).unwrap()
    }
}

impl Drop for Database {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn add(store: &mut Store, target: Target) -> Key {
    let mut task = Task::new("Check", "Run tests");
    task.target = target;
    store.create(task).unwrap()
}

fn start(store: &mut Store, ordered: Vec<Key>, concurrency: u16) -> Id {
    let mut selection = Selection::new(ordered);
    selection.concurrency = concurrency;
    store.start_selected(selection).unwrap()
}

// Both connections are open before either writer starts. Either may win.
fn race(db: &Database, runs: [Id; 2]) -> (Id, Attempt) {
    let stores = [db.open(), db.open()];
    let gate = &Barrier::new(2);
    thread::scope(|scope| {
        let mut runs = runs.into_iter();
        let handles = stores.map(|mut store| {
            let run = runs.next().unwrap();
            scope.spawn(move || {
                gate.wait();
                store.claim_next(run, 10).unwrap()
            })
        });
        let [a, b] = handles.map(|handle| handle.join().unwrap());
        match (a, b) {
            (Some(winner), None) | (None, Some(winner)) => winner,
            pair => panic!("expected one claim, got {pair:?}"),
        }
    })
}

#[test]
fn existing_and_resume_share_a_lease_across_writers_and_restart() {
    let db = Database::new();
    let mut store = db.open();
    let existing = add(&mut store, Target::Existing("shared".into()));
    let resume = add(&mut store, Target::Resume("shared".into()));
    let runs = [existing, resume].map(|key| start(&mut store, vec![key], 1));
    let previews = runs.map(|run| store.plan(run, 10).unwrap().ready.remove(0));
    drop(store);

    let (id, winner) = race(&db, runs);
    let loser = usize::from(winner.run == runs[0]);
    assert_eq!(winner, previews[1 - loser]);
    assert_eq!(winner.session.as_deref(), Some("shared"));
    let mut store = db.open();
    assert_eq!(store.attempt(id).unwrap(), winner);
    let waiting = previews[loser].clone();
    let run = waiting.run;
    assert!(store.record_attempt(waiting.clone()).is_err());
    let mut forged = waiting.clone();
    forged.session = Some("other".into());
    assert!(store.record_attempt(forged).is_err());
    assert!(store
        .record_attempt(Attempt::new(run, waiting.key, 10))
        .is_err());
    receipt(&mut store, id);
    assert!(store.finish(id, Outcome::success(9, "early")).is_err());

    // A stale revision and elapsed timeout must not free a still-active session.
    store
        .edit(winner.key, Task::new("Revised", "Run again"))
        .unwrap();
    let later = 1_000_000;
    let plan = store.plan(run, later).unwrap();
    assert_eq!(
        plan.blocked[&waiting.key.task],
        Block::Busy("shared".into())
    );
    assert!(plan.ready.is_empty());
    assert!(store.claim_next(run, later).unwrap().is_none());

    let mut result = Outcome::success(later, "");
    result.status = Status::Failed;
    store.finish(id, result).unwrap();
    let (_, next) = store.claim_next(run, later + 1).unwrap().unwrap();
    assert_eq!(
        next,
        Attempt {
            started_ms: later + 1,
            ..waiting
        }
    );
}

#[test]
fn competing_writers_respect_the_last_slot_and_selection_order() {
    let db = Database::new();
    let mut store = db.open();
    let last = add(&mut store, Target::New);
    let first = add(&mut store, Target::New);
    let second = add(&mut store, Target::New);
    let run = start(&mut store, vec![first, second, last], 2);
    let (id, active) = store.claim_next(run, 1).unwrap().unwrap();
    assert_eq!(active.key, first);
    let expected = store.plan(run, 10).unwrap().ready.remove(0);
    assert_eq!(expected.key, second);
    let (_, other) = race(&db, [run, run]);
    assert_eq!(other, expected);
    assert_eq!(
        store.plan(run, 11).unwrap().blocked[&last.task],
        Block::Capacity
    );
    let later = Attempt::new(run, last, 11);
    assert!(store.record_attempt(later).is_err());
    assert!(store.claim_next(run, 11).unwrap().is_none());
    receipt(&mut store, id);
    store.finish(id, Outcome::success(12, "done")).unwrap();
    assert_eq!(store.claim_next(run, 13).unwrap().unwrap().1.key, last);
}

#[test]
fn continuation_uses_the_predecessor_session_and_skips_busy_work_in_order() {
    let db = Database::new();
    let mut store = db.open();
    let source = add(&mut store, Target::Existing("thread".into()));
    let follow = add(&mut store, Target::Continue(source.task));
    let resume = add(&mut store, Target::Resume("thread".into()));
    let last = add(&mut store, Target::New);
    let free = add(&mut store, Target::New);
    let run = start(&mut store, vec![follow, source, free, last], 2);
    let (id, initial) = store.claim_next(run, 1).unwrap().unwrap();
    assert_eq!(initial.key, source);
    receipt(&mut store, id);
    store.finish(id, Outcome::success(2, "done")).unwrap();
    let preview = store.plan(run, 3).unwrap().ready.remove(0);
    assert_eq!(preview.key, follow);
    assert_eq!(preview.session.as_deref(), Some("thread"));

    let competing = start(&mut store, vec![resume], 1);
    let (held, _) = store.claim_next(competing, 3).unwrap().unwrap();
    assert!(store.record_attempt(preview).is_err());
    let plan = store.plan(run, 4).unwrap();
    assert_eq!(plan.blocked[&follow.task], Block::Busy("thread".into()));
    assert_eq!(
        plan.ready.iter().map(|a| a.key).collect::<Vec<_>>(),
        [free, last]
    );
    assert_eq!(store.claim_next(run, 4).unwrap().unwrap().1.key, free);
    receipt(&mut store, held);
    store.finish(held, Outcome::success(5, "released")).unwrap();
    let (_, next) = store.claim_next(run, 6).unwrap().unwrap();
    assert_eq!(next.key, follow);
    assert_eq!(next.session, initial.session);
    assert!(store.record_attempt(plan.ready[1].clone()).is_err());
}

fn receipt(store: &mut Store, id: Id) {
    let at = store.attempt(id).unwrap().started_ms;
    assert!(store.begin_send(id, at).unwrap());
    store.acknowledge(id, &format!("lease-{id}"), at).unwrap();
}
