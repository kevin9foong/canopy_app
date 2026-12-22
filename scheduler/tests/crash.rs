use anyhow::Result;
use canopy_scheduler::*;
use rusqlite::Connection;
use std::{
    env, fs,
    path::Path,
    process::{self, Command},
    time::{SystemTime, UNIX_EPOCH},
};

const EXIT: i32 = 82;
const WAKE: i64 = 8 * 60 * 60 * 1000;

// Run in a separate copy of the test executable. exit skips Rust destructors,
// in particular Connection::drop and Transaction::drop.
#[test]
#[ignore = "invoked by the crash harness with an isolated database"]
fn crash_child() -> Result<()> {
    let path = env::var_os("CANOPY_CRASH_DB").unwrap();
    let path = Path::new(&path);
    let phase = env::var("CANOPY_CRASH_PHASE")?;
    let run = env::var("CANOPY_CRASH_RUN")?.parse()?;
    let mut db = Store::open(path)?;
    let (id, _) = db.claim_next(run, 10)?.unwrap();
    if phase == "reserved" {
        process::exit(EXIT);
    }
    assert!(db.begin_send(id, 11)?);
    if phase == "permit" {
        process::exit(EXIT);
    }
    // Independent simulated provider receipt, outside scheduler storage.
    fs::write(path.with_extension("receipt"), id.to_string())?;
    match phase.as_str() {
        "sent" => process::exit(EXIT),
        "cancelled" => {
            db.cancel(run, 12)?;
            process::exit(EXIT);
        }
        _ => db.acknowledge(id, "turn", 12)?,
    }
    match phase.as_str() {
        "ack" | "sleep" => process::exit(EXIT),
        "writing" => {
            let mut raw = Connection::open(path)?;
            raw.execute_batch("PRAGMA cache_size=4; PRAGMA cache_spill=ON;")?;
            let before = fs::File::open(path)?.metadata()?.len();
            let tx = raw.transaction()?;
            let body = serde_json::to_string(&Outcome::success(13, &"x".repeat(512 * 1024)))?;
            tx.execute(
                "INSERT INTO results VALUES (?,?)",
                rusqlite::params![id, body],
            )?;
            // Require actual dirty page spill before interrupting the write.
            assert!(fs::File::open(path)?.metadata()?.len() > before);
            process::exit(EXIT);
        }
        "finished" => {
            db.finish(id, Outcome::success(13, "committed"))?;
            process::exit(EXIT);
        }
        _ => panic!("unexpected crash phase"),
    }
}

fn exercise(phase: &str) -> Result<()> {
    let path = env::temp_dir().join(format!(
        "canopy-crash-{phase}-{}-{}.sqlite",
        process::id(),
        SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos()
    ));
    let mut db = Store::open(&path)?;
    let mut task = Task::new("Source", "work");
    task.retries = 1;
    let source = db.create(task)?;
    let mut task = Task::new("Dependent", "review");
    task.inputs.insert(
        "answer".into(),
        Input {
            source: source.task,
            output: "output".into(),
        },
    );
    let dependent = db.create(task)?;
    let keys = vec![source, dependent];
    db.replace_queue(0, keys.clone())?;
    let limits = Limits {
        deadline: (phase == "sleep").then_some(100),
        max_attempts: 4,
        awake: false,
    };
    let run = db.start_limited(1, Selection::new(keys), limits, 1)?;
    drop(db);

    let status = Command::new(env::current_exe()?)
        .args(["--ignored", "--exact", "crash_child"])
        .env("CANOPY_CRASH_DB", &path)
        .env("CANOPY_CRASH_PHASE", phase)
        .env("CANOPY_CRASH_RUN", run.to_string())
        .status()?;
    assert_eq!(status.code(), Some(EXIT), "{phase}");
    if phase == "writing" {
        assert!(fs::metadata(path.with_extension("sqlite-journal"))?.len() > 512);
    }
    let mut db = Store::open(&path)?;
    db.recover(WAKE)?;
    drop(db);
    let mut db = Store::open(&path)?;
    db.recover(WAKE + 1)?;
    let raw = Connection::open(&path)?;
    let integrity: String = raw.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
    assert_eq!(integrity, "ok");
    assert!(!raw.prepare("PRAGMA foreign_key_check")?.exists([])?);
    let (id, count): (Id, i64) =
        raw.query_row("SELECT min(id), count(*) FROM attempts", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })?;
    assert_eq!(count, 1);
    drop(raw);
    assert_eq!(db.attempt(id)?.key, source);
    assert_eq!(db.limits(run)?, Some(limits));
    assert!(!db.begin_send(id, WAKE + 2)?);
    assert!(db.claim_next(run, WAKE + 2)?.is_none());
    let receipt = path.with_extension("receipt");
    if matches!(phase, "reserved" | "permit") {
        assert!(!receipt.try_exists()?);
    } else {
        assert_eq!(fs::read_to_string(&receipt)?, id.to_string());
        fs::remove_file(receipt)?;
    }

    if phase == "cancelled" {
        assert_eq!(db.run_state(run)?, RunState::Cancelled);
        assert!(db.resume(run, WAKE + 3).is_err());
    } else {
        assert_eq!(db.run_state(run)?, RunState::Paused);
        db.resume(run, WAKE + 3)?;
    }
    assert!(!db.begin_send(id, WAKE + 4)?);
    if phase != "finished" {
        assert!(db.claim_next(run, WAKE + 4)?.is_none());
    }
    match phase {
        "reserved" => {
            assert_eq!(db.dispatch(id)?, Dispatch::NotSent);
            assert_eq!(db.outcome(id)?.unwrap().status, Status::Cancelled);
            assert!(db.pending()?.is_empty());
        }
        "permit" => {
            assert_eq!(db.dispatch(id)?, Dispatch::Unknown);
            // The simulated provider confirms no submission. Spend one retry.
            db.reconcile_not_sent(id, WAKE + 5)?;
            let (retry, attempt) = db.claim_next(run, WAKE + 6)?.unwrap();
            assert_ne!(retry, id);
            assert_eq!(attempt.key, source);
            assert!(db.begin_send(retry, WAKE + 7)?);
            db.reconcile_not_sent(retry, WAKE + 8)?;
            drop(db);
            db = Store::open(&path)?;
            db.recover(WAKE + 9)?;
            db.resume(run, WAKE + 10)?;
            assert!(db.claim_next(run, WAKE + 11)?.is_none());
        }
        _ => {
            if phase == "finished" {
                assert!(db.pending()?.is_empty());
                assert_eq!(db.outcome(id)?, Some(Outcome::success(13, "committed")));
            } else {
                let expected = if matches!(phase, "sent" | "cancelled") {
                    Dispatch::Unknown
                } else {
                    Dispatch::Acknowledged("turn".into())
                };
                assert_eq!(db.pending()?, [(id, db.attempt(id)?, expected)]);
                assert!(db.outcome(id)?.is_none());
                db.acknowledge(id, "turn", WAKE + 5)?;
                db.finish(id, Outcome::success(WAKE + 6, "confirmed"))?;
            }
            assert!(db
                .finish(id, Outcome::success(WAKE + 7, "duplicate"))
                .is_err());
            if matches!(phase, "cancelled" | "sleep") {
                assert!(db.claim_next(run, WAKE + 8)?.is_none());
                if phase == "cancelled" {
                    assert!(db.resume(run, WAKE + 9).is_err());
                } else {
                    assert!(db.limit_reason(run, WAKE + 9)?.is_some());
                }
            } else {
                let (_, next) = db.claim_next(run, WAKE + 8)?.unwrap();
                assert_eq!(next.key, dependent);
                assert_eq!(next.resolved_inputs["answer"], id);
                assert!(db.claim_next(run, WAKE + 9)?.is_none());
            }
        }
    }
    drop(db);
    fs::remove_file(path)?;
    Ok(())
}

#[test]
fn process_exit_across_dispatch_and_result_commits() -> Result<()> {
    for phase in [
        "reserved",
        "permit",
        "sent",
        "ack",
        "writing",
        "finished",
        "cancelled",
        "sleep",
    ] {
        eprintln!("crash at {phase}");
        exercise(phase)?;
    }
    Ok(())
}
