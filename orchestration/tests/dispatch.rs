use anyhow::{bail, Result};
use canopy_orchestration::{Capabilities, Command, Dispatcher};
use canopy_scheduler::*;
use std::sync::atomic::AtomicBool;

fn managed(target: Target) -> Task {
    let mut task = Task::new("Test", "  /review\n$skill 雪\n");
    task.provider = "codex".into();
    task.target = target;
    task
}
fn caps() -> Capabilities {
    Capabilities {
        observe: true,
        send: true,
        capture: true,
        correlate: true,
        resume: true,
        goal: true,
    }
}
#[test]
fn conversation_targets_and_manual_timing() -> Result<()> {
    for target in [
        Target::New,
        Target::Existing("fixture".into()),
        Target::Resume("fixture".into()),
    ] {
        let mut db = Store::open(":memory:")?;
        let task = managed(target);
        let key = db.create(task.clone())?;
        let child = db.create(managed(Target::Continue(key.task)))?;
        let run = db.start_selected(Selection::new(vec![child, key]))?;
        let (id, a) = db.claim_next(run, 1)?.unwrap();
        let logical = a.session.unwrap();
        let mut router = Dispatcher::default();
        router.bind("codex", &logical, "fixture", caps())?;
        assert!(router.bind("codex", "new/9/9", "fixture", caps()).is_err());
        let manual = router.takeover();
        manual.suspend("fixture");
        assert!(!router.send(&mut db, id, 2, |_| panic!())?);
        assert_eq!(db.run_state(run)?, RunState::Paused);
        manual.release("fixture");
        db.resume(run, 3)?;
        assert!(router.send(&mut db, id, 4, |cmd| {
            let Command::Codex { method, params } = cmd else {
                panic!()
            };
            assert_eq!(method, "turn/start");
            assert_eq!(params["threadId"], "fixture");
            assert_eq!(params["input"][0]["text"], task.instruction);
            assert_eq!(manual.suspend("fixture"), Some(id));
            Ok("turn-1".into())
        })?);
        db.finish(id, Outcome::success(5, "verified"))?;
        let (next, b) = db.claim_next(run, 6)?.unwrap();
        assert_eq!(b.session.as_ref(), Some(&logical));
        if logical.starts_with("new/") {
            let mut recreated = Dispatcher::default();
            recreated.bind("codex", &logical, "different", caps())?;
            assert!(recreated.send(&mut db, next, 7, |_| panic!()).is_err());
        }
        assert!(!router.send(&mut db, next, 7, |_| panic!())?);
        manual.release("fixture");
        db.resume(run, 8)?;
        assert!(router.send(&mut db, next, 9, |_| Ok("turn-2".into()))?);
        assert!(!router.send(&mut db, next, 10, |_| panic!())?);
    }
    Ok(())
}

#[test]
fn unverified_capabilities_and_lost_receipt_hold_work() -> Result<()> {
    let mut db = Store::open(":memory:")?;
    let key = db.create(managed(Target::Resume("thread".into())))?;
    let run = db.start_selected(Selection::new(vec![key]))?;
    let (id, _) = db.claim_next(run, 1)?.unwrap();
    for capabilities in [
        Capabilities::default(),
        Capabilities {
            resume: false,
            ..caps()
        },
        Capabilities {
            correlate: false,
            ..caps()
        },
    ] {
        let mut dispatcher = Dispatcher::default();
        dispatcher.bind("codex", "thread", "thread", capabilities)?;
        assert!(dispatcher.send(&mut db, id, 2, |_| panic!()).is_err());
        assert_eq!(db.dispatch(id)?, Dispatch::Reserved);
    }
    let mut dispatcher = Dispatcher::default();
    assert!(dispatcher
        .bind("interactive", "thread", "thread", caps())
        .is_err());
    dispatcher.bind("codex", "thread", "thread", caps())?;
    assert!(dispatcher
        .send(&mut db, id, 3, |_| bail!("lost response"))
        .is_err());
    assert_eq!(db.dispatch(id)?, Dispatch::Unknown);
    assert!(!dispatcher.send(&mut db, id, 4, |_| panic!())?);
    Ok(())
}

#[test]
fn selected_shell_runs_once_in_bound_directory() -> Result<()> {
    let mut db = Store::open(":memory:")?;
    let mut task = Task::new(
        "shell",
        if cfg!(windows) {
            "type marker.txt"
        } else {
            "cat marker.txt"
        },
    );
    let temp = std::env::temp_dir();
    #[cfg(unix)]
    let temp = temp.canonicalize()?;
    let cwd = temp.join(format!("canopy-selected shell {}", std::process::id()));
    std::fs::create_dir(&cwd)?;
    std::fs::write(cwd.join("marker.txt"), "local-marker")?;
    task.cwd = cwd.to_str().unwrap().to_string();
    let key = db.create(task)?;
    let run = db.start_selected(Selection::new(vec![key]))?;
    let (id, _) = db.claim_next(run, 1)?.unwrap();
    let dispatcher = Dispatcher::default();
    let cancel = AtomicBool::new(false);
    let report = dispatcher.run_shell(&mut db, id, 2, &cancel)?.unwrap();
    std::fs::remove_file(cwd.join("marker.txt"))?;
    std::fs::remove_dir(cwd)?;
    assert_eq!(report.code, Some(0));
    assert_eq!(report.stdout, b"local-marker");
    assert!(dispatcher.run_shell(&mut db, id, 3, &cancel)?.is_none());
    Ok(())
}

#[test]
fn context_mismatch_stops_dispatch_and_unknown_sends_block_takeover() -> Result<()> {
    let mut db = Store::open(":memory:")?;
    let mut task = managed(Target::Existing("thread".into()));
    task.project = "other".into();
    let key = db.create(task)?;
    let run = db.start_selected(Selection::new(vec![key]))?;
    let (id, _) = db.claim_next(run, 1)?.unwrap();
    let mut router = Dispatcher::default();
    router.bind("codex", "thread", "thread", caps())?;
    assert!(router.send(&mut db, id, 2, |_| panic!()).is_err());
    assert_eq!(db.dispatch(id)?, Dispatch::Reserved);
    db.cancel(run, 3)?;
    let key = db.create(managed(Target::Existing("thread".into())))?;
    let run = db.start_selected(Selection::new(vec![key]))?;
    let (id, _) = db.claim_next(run, 4)?.unwrap();
    assert!(router.send(&mut db, id, 5, |_| bail!("lost")).is_err());
    assert_eq!(router.request_manual(&mut db, "thread", 6)?, vec![id]);
    assert_eq!(db.run_state(run)?, RunState::Paused);
    Ok(())
}
