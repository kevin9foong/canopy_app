//! Offline overnight run. Only provider transport and events are simulated.
use anyhow::Result;
use canopy_orchestration::*;
use canopy_scheduler::*;
use serde_json::{json, Value};
use std::{fs, path::Path, sync::atomic::AtomicBool};

const THREAD: &str = "formsg-thread";
const CLAUDE: &str = "550e8400-e29b-41d4-a716-446655440000";
const REVIEW: &str = "550e8400-e29b-41d4-a716-446655440001";
const RECOMMENDATION: &str = "Use a versioned endpoint.\r\nKeep /v1 for existing clients.  ";
const CRITIQUE: &str = "Highway needs GET /v2/forms.\nPreserve the field \"名\".";
const CONTRACT: &str = "GET /v2/forms";

fn task(title: &str, instruction: &str, provider: &str, project: &str, cwd: &Path) -> Task {
    let mut task = Task::new(title, instruction);
    task.provider = provider.into();
    task.project = project.into();
    task.cwd = cwd.to_str().unwrap().into();
    task
}

fn bind_output(task: &mut Task, name: &str, key: Key, output: &str) {
    task.inputs.insert(
        name.into(),
        Input {
            source: key.task,
            output: output.into(),
        },
    );
}

fn codex_events(id: Id, turn: &str, answer: &str) -> Vec<Value> {
    vec![
        json!({"attempt":id.to_string(),"message":{"method":"item/completed","params":{
            "threadId":THREAD,"turnId":turn,"item":{"type":"agentMessage","id":turn,
            "phase":"final_answer","text":answer}}}}),
        json!({"attempt":id.to_string(),"message":{"method":"turn/completed","params":{
            "threadId":THREAD,"turn":{"id":turn,"status":"completed","error":null}}}}),
    ]
}

#[test]
fn five_tasks_with_independent_work_during_approval() -> Result<()> {
    let temp = std::env::temp_dir();
    #[cfg(unix)]
    let temp = temp.canonicalize()?;
    let root = temp.join(format!("canopy five {}", uuid::Uuid::new_v4()));
    fs::create_dir(&root)?;
    let result = overnight(&root);
    fs::remove_dir_all(root)?;
    result
}

fn overnight(root: &Path) -> Result<()> {
    let form = root.join("FormSG");
    let highway = root.join("Highway");
    let cal = root.join("CalSG");
    let scratch = root.join("scratch");
    for dir in [&form, &highway, &cal, &scratch] {
        fs::create_dir(dir)?;
    }
    let db = root.join("board.sqlite");
    let mut store = Store::open(&db)?;
    let research = "Research implementation options and produce a recommendation";
    let one = store.create(task("01", research, "codex", "FormSG", &form))?;
    let mut review = task(
        "02",
        "Critique {{01.output}} against the API contract",
        "claude",
        "Highway",
        &highway,
    );
    bind_output(&mut review, "01.output", one, "output");
    let two = store.create(review)?;
    let raw =
        "/goal Implement the recommendation addressing {{02.output}} and pass the configured tests";
    let mut implement = task("03", raw, "codex", "FormSG", &form);
    implement.target = Target::Continue(one.task);
    bind_output(&mut implement, "02.output", two, "output");
    implement.checks.push("contract".into());
    let three = store.create(implement)?;
    let command = if cfg!(windows) {
        "type route.txt"
    } else {
        "cat route.txt"
    };
    let mut integration = task("04", command, "shell", "FormSG", &form);
    integration.workspace = Some(three.task);
    let four = store.create(integration)?;
    let mut consumer = task(
        "05",
        "Update the consumer using {{03.diff}}",
        "codex",
        "CalSG",
        &cal,
    );
    bind_output(&mut consumer, "03.diff", three, "diff");
    let five = store.create(consumer.clone())?;
    let six = store.create(task("06", "echo independent", "shell", "", &scratch))?;
    let mut selection = Selection::new(vec![one, two, three, four, six]);
    selection.concurrency = 2;
    let run = store.start_selected(selection.clone())?;
    assert!(!store.authorized(run, five)?);

    let mut router = Dispatcher::default();
    let caps = Capabilities {
        send: true,
        observe: true,
        correlate: true,
        capture: true,
        goal: true,
        resume: true,
    };
    let success = Completion::Recorded(Status::Succeeded);
    let (a, first) = store.claim_next(run, 1)?.unwrap();
    assert_eq!(first.key, one);
    let logical = first.session.unwrap();
    router.bind_workspace(
        "codex",
        &logical,
        THREAD,
        caps,
        "FormSG",
        form.to_str().unwrap(),
    )?;
    assert!(router.send(&mut store, a, 2, |cmd| {
        let Command::Codex { method, params } = cmd else {
            panic!()
        };
        assert_eq!(method, "turn/start");
        assert_eq!(params["threadId"], THREAD);
        let text = params["input"][0]["text"].as_str().unwrap();
        let request = text.strip_prefix(research).unwrap();
        assert!(request.contains("passed on to: “02”"));
        Ok("research".into())
    })?);
    let answer = Stream {
        session: THREAD,
        turn: "research",
        goal_request: None,
        events: &codex_events(a, "research", RECOMMENDATION),
        sealed: true,
    };
    assert_eq!(complete_managed(&mut store, a, &answer, 3, &[])?, success);

    let (b, second) = store.claim_next(run, 4)?.unwrap();
    assert_eq!(second.key, two);
    router.bind_workspace(
        "claude",
        &second.session.unwrap(),
        CLAUDE,
        Capabilities {
            goal: false,
            ..caps
        },
        "Highway",
        highway.to_str().unwrap(),
    )?;
    let transfer = preview(&store, b)?;
    assert!(transfer.cross_project);
    assert_eq!(transfer.sources["01.output"], a);
    assert!(transfer
        .instruction
        .starts_with(&store.task(two)?.instruction));
    let mut lines = transfer.instruction.lines();
    let data = lines.find(|line| line.starts_with('{')).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(data)?,
        json!({"01.output": RECOMMENDATION})
    );
    assert!(router.send_preview(&mut store, b, 5, &transfer, |cmd| {
        let Command::Claude { args, stdin } = cmd else {
            panic!()
        };
        assert!(args.ends_with(&["--session-id".into(), CLAUDE.into()]));
        let request: Value = serde_json::from_str(&stdin)?;
        assert_eq!(request["session_id"], CLAUDE);
        assert_eq!(request["message"]["content"], transfer.instruction);
        Ok(REVIEW.into())
    })?);
    let approval = Stream {
        session: CLAUDE,
        turn: REVIEW,
        goal_request: None,
        sealed: false,
        events: &[
            json!({"attempt":b.to_string(),"message":{"type":"control_request","session_id":CLAUDE,
        "request":{"subtype":"can_use_tool","tool_name":"Read"}}}),
        ],
    };
    assert_eq!(
        complete_managed(&mut store, b, &approval, 6, &[])?,
        Completion::Hold(Verdict::Approval)
    );
    let cancel = AtomicBool::new(false);
    let (s, independent) = store.claim_next(run, 7)?.unwrap();
    assert_eq!(independent.key, six);
    let report = router.run_shell(&mut store, s, 8, &cancel)?.unwrap();
    assert_eq!(complete_shell(&mut store, &report, 9, &[])?, success);
    assert_eq!(
        store.outcome(s)?.unwrap().outputs["stdout"].trim(),
        "independent"
    );
    assert!(store.outcome(b)?.is_none());
    assert!(store.claim_next(run, 10)?.is_none());

    // The fixture models the collector after the user resolves the pending request.
    let approved = Stream {
        sealed: true,
        events: &[json!({"attempt":b.to_string(),"message":{
        "type":"result","session_id":CLAUDE,"uuid":REVIEW,"subtype":"success",
        "is_error":false,"stop_reason":"end_turn","result":CRITIQUE}})],
        ..approval
    };
    assert_eq!(
        complete_managed(&mut store, b, &approved, 11, &[])?,
        success
    );
    let (c, third) = store.claim_next(run, 12)?.unwrap();
    assert_eq!(third.key, three);
    assert_eq!(third.session.as_ref(), Some(&logical));
    let transfer = preview(&store, c)?;
    assert!(transfer.cross_project);
    assert_eq!(transfer.sources["02.output"], b);
    assert!(transfer.instruction.starts_with(raw));
    assert_eq!(
        serde_json::from_str::<Value>(transfer.instruction.lines().last().unwrap())?,
        json!({"02.output": CRITIQUE})
    );
    let objective = transfer.instruction.strip_prefix("/goal ").unwrap();
    let file = form.join("route.txt");
    assert!(!file.exists());
    assert!(router.send_preview(&mut store, c, 13, &transfer, |cmd| {
        let Command::Codex { method, params } = cmd else {
            panic!()
        };
        assert_eq!(method, "thread/goal/set");
        assert_eq!(params["threadId"], THREAD);
        assert_eq!(params["objective"], objective);
        fs::write(&file, CONTRACT)?;
        Ok("implementation".into())
    })?);
    let mut events = codex_events(c, "implementation", "Added route.txt");
    events.push(json!({"attempt":c.to_string(),"message":{"id":37,"result":{
        "goal":{"threadId":THREAD,"objective":objective,"status":"complete"}}}}));
    let goal = Stream {
        session: THREAD,
        turn: "implementation",
        goal_request: Some(37),
        sealed: true,
        events: &events,
    };
    assert_eq!(
        complete_managed(&mut store, c, &goal, 14, &[])?,
        Completion::Validating
    );
    assert!(store.claim_next(run, 15)?.is_none());
    let route = fs::read_to_string(file)?;
    let check = Check {
        attempt: c,
        name: "contract".into(),
        passed: route == CONTRACT,
        evidence: route,
    };
    assert_eq!(
        complete_managed(&mut store, c, &goal, 16, &[check])?,
        success
    );
    let (d, fourth) = store.claim_next(run, 17)?.unwrap();
    assert_eq!(fourth.key, four);
    assert_eq!(store.predecessor(d, three.task)?, c);
    let integration = router.run_shell(&mut store, d, 18, &cancel)?.unwrap();
    assert_eq!(integration.code, Some(0));
    assert_eq!(integration.stdout, CONTRACT.as_bytes());
    assert_eq!(complete_shell(&mut store, &integration, 19, &[])?, success);
    assert!(store.claim_next(run, 20)?.is_none());
    drop(router);
    drop(store);

    let mut reopened = Store::open(db)?;
    assert_eq!(reopened.selection(run)?, selection);
    assert_eq!(
        reopened.outcome(a)?.unwrap().outputs["output"],
        RECOMMENDATION
    );
    assert_eq!(reopened.outcome(b)?.unwrap().outputs["output"], CRITIQUE);
    assert_eq!(reopened.attempt(b)?.resolved_inputs["01.output"], a);
    assert_eq!(reopened.attempt(c)?.resolved_inputs["02.output"], b);
    assert_eq!(reopened.task(three)?.instruction, raw);
    assert!(reopened.outcome(c)?.unwrap().checks["contract"]);
    assert_eq!(reopened.outcome(d)?.unwrap().outputs["stdout"], CONTRACT);
    assert!(!reopened.authorized(run, five)?);
    assert_eq!(reopened.task(five)?, consumer);
    assert!(reopened.pending()?.is_empty());
    assert!(reopened.claim_next(run, 21)?.is_none());
    assert!(fs::read_dir(cal)?.next().is_none());
    Ok(())
}
