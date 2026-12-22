use anyhow::Result;
use canopy_orchestration::*;
use canopy_scheduler::*;
use std::{fs, sync::atomic::AtomicBool};
#[test]
fn missing_or_changed_output_withdraws_only_the_unsent_writer() -> Result<()> {
    for missing in [true, false] {
        let temp = std::env::temp_dir();
        #[cfg(unix)]
        let temp = temp.canonicalize()?;
        let dir = temp.join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&dir)?;
        let file = dir.join("marker.txt");
        fs::write(&file, "before")?;
        let mut db = Store::open(":memory:")?;
        let mut task = Task::new("source", "echo ready");
        task.cwd = dir.to_str().unwrap().into();
        let source = db.create(task.clone())?;
        let free = db.create(task.clone())?;
        task.workspace = Some(source.task);
        let child = db.create(task)?;
        let run = db.start_selected(Selection::new(vec![source, child, free]))?;
        let router = Dispatcher::default();
        let cancel = AtomicBool::new(false);
        let (id, _) = db.claim_next(run, 1)?.unwrap();
        let report = router.run_shell(&mut db, id, 2, &cancel)?.unwrap();
        assert_eq!(
            complete_shell(&mut db, &report, 3, &[])?,
            Completion::Recorded(Status::Succeeded)
        );
        assert_eq!(db.outcome(id)?.unwrap().artifacts.len(), 1);
        let (next, _) = db.claim_next(run, 4)?.unwrap();
        if missing {
            fs::remove_file(&file)?;
        } else {
            fs::write(&file, "changed")?;
        }
        assert!(router.run_shell(&mut db, next, 5, &cancel).is_err());
        assert_eq!(db.dispatch(next)?, Dispatch::NotSent);
        assert_eq!(db.outcome(next)?.unwrap().status, Status::Cancelled);
        let (final_id, attempt) = db.claim_next(run, 6)?.unwrap();
        assert_eq!(attempt.key, free);
        assert!(router.run_shell(&mut db, final_id, 7, &cancel)?.is_some());
        fs::remove_dir_all(&dir)?;
    }
    Ok(())
}

#[test]
fn expiry_between_permit_and_spawn_has_no_effect() -> Result<()> {
    use std::sync::atomic::{AtomicI64, Ordering};
    static CLOCK: AtomicI64 = AtomicI64::new(99);
    let temp = std::env::temp_dir();
    #[cfg(unix)]
    let temp = temp.canonicalize()?;
    let dir = temp.join(uuid::Uuid::new_v4().to_string());
    fs::create_dir(&dir)?;
    let mut db = Store::open(":memory:")?;
    let mut task = Task::new("late", "echo forbidden>marker.txt");
    task.cwd = dir.to_str().unwrap().into();
    let key = db.create(task)?;
    db.replace_queue(0, vec![key])?;
    let run = db.start_limited(
        1,
        Selection::new(vec![key]),
        Limits {
            deadline: Some(100),
            max_attempts: 1,
            awake: false,
        },
        80,
    )?;
    let (id, _) = db.claim_next(run, 90)?.unwrap();
    let router = Dispatcher::with_clock(|| CLOCK.fetch_add(1, Ordering::Relaxed));
    let error = router
        .run_shell(&mut db, id, 95, &AtomicBool::new(false))
        .err()
        .expect("deadline should prevent shell launch");
    assert_eq!(error.to_string(), "Stop-launching time reached");
    assert!(!dir.join("marker.txt").exists());
    assert_eq!(db.dispatch(id)?, Dispatch::NotSent);
    fs::remove_dir(dir)?;
    Ok(())
}
