use anyhow::Result;
use canopy_orchestration::*;
use canopy_scheduler::*;
use serde_json::json;
#[test]
fn response_requires_receipt_and_all_checks_before_release() -> Result<()> {
    for passed in [true, false] {
        let mut store = Store::open(":memory:")?;
        let mut task = Task::new("agent", "prepare");
        task.target = Target::Existing("s".into());
        task.provider = "codex".into();
        task.checks.push("unit".into());
        let source = store.create(task)?;
        let mut child = Task::new("review", "review");
        child.dependencies.push(source.task);
        let key = store.create(child)?;
        let run = store.start_selected(Selection::new(vec![source, key]))?;
        let (id, _) = store.claim_next(run, 1)?.unwrap();
        let mut router = Dispatcher::default();
        router.bind(
            "codex",
            "s",
            "s",
            Capabilities {
                send: true,
                observe: true,
                correlate: true,
                capture: true,
                ..Default::default()
            },
        )?;
        assert!(router.send(&mut store, id, 2, |_| Ok("t".into()))?);
        let events = [
            json!({"attempt":id.to_string(),"message":{"method":"item/completed","params":{"threadId":"s","turnId":"t","item":{"type":"agentMessage","id":"out","phase":"final_answer","text":"Done"}}}}),
            json!({"attempt":id.to_string(),"message":{"method":"turn/completed","params":{"threadId":"s","turn":{"id":"t","status":"completed","error":null}}}}),
        ];
        let mut stream = Stream {
            session: "s",
            turn: "wrong",
            goal_request: None,
            events: &events,
            sealed: true,
        };
        assert_eq!(
            complete_managed(&mut store, id, &stream, 3, &[])?,
            Completion::Hold(Verdict::Review)
        );
        stream.turn = "t";
        let mut check = Check {
            attempt: id + 1,
            name: "unit".into(),
            passed,
            evidence: "local result".into(),
        };
        assert_eq!(
            complete_managed(&mut store, id, &stream, 4, &[check.clone()])?,
            Completion::Validating
        );
        check.attempt = id;
        let mut conflict = check.clone();
        conflict.passed = !passed;
        assert_eq!(
            complete_managed(&mut store, id, &stream, 4, &[check.clone(), conflict])?,
            Completion::Hold(Verdict::Review)
        );
        assert!(store.outcome(id)?.is_none());
        assert!(store.claim_next(run, 5)?.is_none());
        let status = if passed {
            Status::Succeeded
        } else {
            Status::Failed
        };
        for time in [6, 7] {
            assert_eq!(
                complete_managed(&mut store, id, &stream, time, std::slice::from_ref(&check))?,
                Completion::Recorded(status.clone())
            );
        }
        assert_eq!(store.outcome(id)?.unwrap().finished_ms, 6);
        assert_eq!(store.claim_next(run, 8)?.is_some(), passed);
    }
    Ok(())
}
#[test]
fn isolated_shell_reports_bind_only_to_their_original_database() -> Result<()> {
    let mut a = Store::open(":memory:")?;
    let mut b = Store::open(":memory:")?;
    let run = |store: &mut Store| -> Result<Execution> {
        let mut task = Task::new("test", "echo SHELL_OK");
        let temp = std::env::temp_dir();
        #[cfg(unix)]
        let temp = temp.canonicalize()?;
        task.cwd = temp.to_str().unwrap().to_owned();
        let key = store.create(task)?;
        let run = store.start_selected(Selection::new(vec![key]))?;
        let (id, _) = store.claim_next(run, 1)?.unwrap();
        Ok(Dispatcher::default()
            .run_shell(store, id, 2, &std::sync::atomic::AtomicBool::new(false))?
            .unwrap())
    };
    let first = run(&mut a)?;
    let second = run(&mut b)?;
    assert!(complete_shell(&mut b, &first, 3, &[]).is_err());
    assert_eq!(
        complete_shell(&mut a, &first, 3, &[])?,
        Completion::Recorded(Status::Succeeded)
    );
    assert_eq!(
        complete_shell(&mut b, &second, 3, &[])?,
        Completion::Recorded(Status::Succeeded)
    );
    assert_eq!(a.outcome(1)?.unwrap().outputs["stdout"].trim(), "SHELL_OK");
    Ok(())
}
#[test]
fn goal_without_read_still_shows_pending_requests_and_never_retries_an_open_stream() -> Result<()> {
    let mut db = Store::open(":memory:")?;
    let mut task = Task::new("goal", "/goal exact");
    task.provider = "codex".into();
    let key = db.create(task)?;
    let run = db.start_selected(Selection::new(vec![key]))?;
    let (id, a) = db.claim_next(run, 1)?.unwrap();
    let mut dispatcher = Dispatcher::default();
    dispatcher.bind(
        "codex",
        &a.session.unwrap(),
        "s",
        Capabilities {
            send: true,
            observe: true,
            capture: true,
            correlate: true,
            goal: true,
            ..Default::default()
        },
    )?;
    assert!(dispatcher.send(&mut db, id, 2, |_| Ok("t".into()))?);
    let failed = [
        json!({"attempt":id.to_string(),"message":{"method":"turn/completed","params":{"threadId":"s","turn":{"id":"t","status":"failed"}}}}),
    ];
    let approval = [
        json!({"attempt":id.to_string(),"message":{"method":"item/fileChange/requestApproval","params":{"threadId":"s","turnId":"t"}}}),
    ];
    let mut stream = Stream {
        session: "s",
        turn: "t",
        goal_request: None,
        events: &failed,
        sealed: false,
    };
    assert_eq!(
        complete_managed(&mut db, id, &stream, 3, &[])?,
        Completion::Hold(Verdict::Pending)
    );
    stream.events = &approval;
    assert_eq!(
        complete_managed(&mut db, id, &stream, 4, &[])?,
        Completion::Hold(Verdict::Approval)
    );
    assert!(db.outcome(id)?.is_none());
    Ok(())
}

#[test]
fn late_goal_failure_after_cancellation_releases_lease() -> Result<()> {
    let mut db = Store::open(":memory:")?;
    let mut task = Task::new("late", "/goal expected");
    task.provider = "codex".into();
    task.target = Target::Existing("s".into());
    let key = db.create(task)?;
    let run = db.start_selected(Selection::new(vec![key]))?;
    let (id, _) = db.claim_next(run, 1)?.unwrap();
    let mut router = Dispatcher::default();
    router.bind(
        "codex",
        "s",
        "s",
        Capabilities {
            send: true,
            observe: true,
            capture: true,
            correlate: true,
            goal: true,
            ..Default::default()
        },
    )?;
    assert!(router.send(&mut db, id, 2, |_| Ok("t".into()))?);
    db.cancel(run, 3)?;
    let events = [
        json!({"attempt":id.to_string(),"message":{"method":"turn/completed","params":{"threadId":"s","turn":{"id":"t","status":"failed"}}}}),
    ];
    let stream = Stream {
        session: "s",
        turn: "t",
        goal_request: None,
        events: &events,
        sealed: true,
    };
    assert_eq!(
        complete_managed(&mut db, id, &stream, 4, &[])?,
        Completion::Recorded(Status::Failed)
    );
    assert!(db.pending()?.is_empty());
    assert_eq!(db.run_state(run)?, RunState::Cancelled);
    Ok(())
}
