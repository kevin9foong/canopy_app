//! Debug-only transport for the desktop counterpart of orchestration/tests/five.rs.
use crate::queue::now;
use anyhow::{bail, ensure, Context, Result};
use canopy_orchestration::{
    complete_managed, preview, workspace_identity, Capabilities, Check, Command, Completion,
    Dispatcher, Stream, Verdict,
};
use canopy_scheduler::{Id, Status, Store, Target, Task};
use serde_json::{json, Value};
use std::{
    env, fs,
    io::{Read, Seek, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{Duration, Instant},
};

const THREAD: &str = "formsg-thread";
const CLAUDE: &str = "550e8400-e29b-41d4-a716-446655440000";
const REVIEW: &str = "550e8400-e29b-41d4-a716-446655440001";
const RESEARCH: &str = "Research implementation options and produce a recommendation";
const REVIEW_PROMPT: &str = "Critique {{01.output}} against the API contract";
const GOAL: &str =
    "/goal Implement the recommendation addressing {{02.output}} and pass the configured tests";
const RECOMMENDATION: &str = "Use a versioned endpoint.\r\nKeep /v1 for existing clients.  ";
const CRITIQUE: &str = "Highway needs GET /v2/forms.\nPreserve the field \"名\".";
const CONTRACT: &str = "GET /v2/forms";

pub fn enabled() -> bool {
    env::var_os("CANOPY_TEST").is_some_and(|p| Path::new(&p).is_absolute())
        && env::var("CANOPY_FIVE").as_deref() == Ok("1")
}

fn root() -> Result<PathBuf> {
    ensure!(enabled(), "Fixture disabled");
    Ok(env::var_os("CANOPY_TEST")
        .context("Missing profile")?
        .into())
}

pub fn validate(task: &Task) -> Result<()> {
    let (provider, project, input) = match task.instruction.as_str() {
        RESEARCH => ("codex", "FormSG", None),
        REVIEW_PROMPT => ("claude", "Highway", Some("01.output")),
        GOAL => ("codex", "FormSG", Some("02.output")),
        _ => bail!("Unknown fixture instruction"),
    };
    let expected = root()?.join(project);
    // workspace_identity rejects symlinks and Windows reparse points in all ancestors.
    ensure!(
        task.provider == provider
            && task.project == project
            && Path::new(&task.cwd) == expected
            && workspace_identity(&task.cwd)?
                == workspace_identity(expected.to_str().context("Invalid profile")?)?
            && task.workspace.is_none(),
        "Wrong fixture workspace"
    );
    ensure!(
        match input {
            None => task.inputs.is_empty(),
            Some(name) =>
                task.inputs.len() == 1
                    && task
                        .inputs
                        .get(name)
                        .is_some_and(|binding| binding.output == "output"),
        },
        "Wrong fixture binding"
    );
    ensure!(
        if task.instruction == GOAL {
            matches!(task.target, Target::Continue(_)) && task.checks == ["contract"]
        } else {
            task.target == Target::New && task.checks.is_empty()
        },
        "Wrong fixture target or checks"
    );
    Ok(())
}

fn await_approval(db: &mut Store, id: Id, cancel: &AtomicBool, deadline: Instant) -> Result<()> {
    let approval = Stream {
        session: CLAUDE,
        turn: REVIEW,
        goal_request: None,
        sealed: false,
        events: &[json!({"attempt":id.to_string(),"message":{
            "type":"control_request","session_id":CLAUDE,
            "request":{"subtype":"can_use_tool","tool_name":"Read"}}})],
    };
    ensure!(
        complete_managed(db, id, &approval, now(), &[])? == Completion::Hold(Verdict::Approval),
        "Expected pending approval"
    );
    let dir = root()?;
    let approved = dir.join("approved");
    ensure!(!approved.try_exists()?, "Stale approval");
    write!(fs::File::create_new(dir.join("waiting"))?, "{id}")?;
    db.park(id, "approval")?;
    loop {
        ensure!(!cancel.load(Ordering::Acquire), "Fixture stopped");
        ensure!(Instant::now() < deadline, "Approval timed out");
        if approved.try_exists()? && db.unpark(id, now())? {
            ensure!(approved.symlink_metadata()?.is_file(), "Invalid approval");
            return Ok(());
        }
        thread::sleep(Duration::from_millis(40));
    }
}

pub fn execute(db: &mut Store, id: Id, cancel: &AtomicBool) -> Result<()> {
    let start = Instant::now();
    let attempt = db.attempt(id)?;
    let task = db.task(attempt.key)?;
    validate(&task)?;
    let session = attempt.session.context("Missing fixture session")?;
    let transfer = preview(db, id)?;
    let (remote, turn) = match task.instruction.as_str() {
        RESEARCH => (THREAD, "research"),
        REVIEW_PROMPT => (CLAUDE, REVIEW),
        GOAL => (THREAD, "implementation"),
        _ => bail!("Unknown fixture turn"),
    };
    if let Target::Continue(source) = task.target {
        let prior = db.attempt(db.predecessor(id, source)?)?;
        ensure!(
            prior.session.as_ref() == Some(&session) && db.task(prior.key)?.instruction == RESEARCH,
            "Wrong fixture conversation"
        );
    }
    for (name, input) in &task.inputs {
        let source = db.predecessor(id, input.source)?;
        let payload: Value = serde_json::from_str(
            transfer
                .instruction
                .lines()
                .last()
                .context("Missing handoff")?,
        )?;
        let expected = if remote == CLAUDE {
            RECOMMENDATION
        } else {
            CRITIQUE
        };
        ensure!(
            transfer.cross_project
                && transfer.sources.get(name) == Some(&source)
                && payload == json!({(name): expected}),
            "Wrong fixture handoff"
        );
    }
    let mut router = Dispatcher::with_clock(now);
    router.bind_workspace(
        &task.provider,
        &session,
        remote,
        Capabilities {
            send: true,
            observe: true,
            correlate: true,
            capture: true,
            resume: true,
            goal: remote == THREAD,
        },
        &task.project,
        &task.cwd,
    )?;
    let objective = transfer.instruction.strip_prefix("/goal ");
    let sent = router.send_preview(db, id, now(), &transfer, |command| {
        ensure!(!cancel.load(Ordering::Acquire), "Fixture stopped");
        match command {
            Command::Claude { args, stdin } => {
                let request: Value = serde_json::from_str(&stdin)?;
                ensure!(
                    remote == CLAUDE
                        && args.ends_with(&["--session-id".into(), CLAUDE.into()])
                        && request["session_id"] == CLAUDE
                        && request["message"]["content"] == transfer.instruction,
                    "Wrong review request"
                );
            }
            Command::Codex { method, params } => {
                ensure!(params["threadId"] == THREAD, "Wrong thread");
                if let Some(goal) = objective {
                    ensure!(
                        method == "thread/goal/set" && params["objective"] == goal,
                        "Wrong goal"
                    );
                } else {
                    ensure!(
                        method == "turn/start" && params["input"][0]["text"] == RESEARCH,
                        "Wrong research request"
                    );
                }
            }
        }
        Ok(turn.into())
    })?;
    ensure!(sent, "Fixture request not sent");
    let mut checks = Vec::new();
    let mut events = Vec::new();
    if remote == CLAUDE {
        let deadline = start + Duration::from_millis(task.timeout_ms.min(120000));
        let dir = root()?;
        if dir.join("exercise-throttle").is_file() {
            let limited = Stream {
                session: CLAUDE,
                turn: REVIEW,
                goal_request: None,
                sealed: false,
                events: &[
                    json!({"attempt":id.to_string(),"message":{"type":"rate_limit_event","session_id":CLAUDE,"rate_limit_info":{"status":"rejected"}}}),
                ],
            };
            ensure!(
                complete_managed(db, id, &limited, now(), &[])?
                    == Completion::Hold(Verdict::Throttled),
                "Expected throttle"
            );
            write!(fs::File::create_new(dir.join("throttle"))?, "{id}")?;
            db.park(id, "throttle")?;
            while !dir.join("cleared").is_file() {
                ensure!(
                    Instant::now() < deadline && !cancel.load(Ordering::Acquire),
                    "Throttle unresolved"
                );
                thread::sleep(Duration::from_millis(40));
            }
        }
        await_approval(db, id, cancel, deadline)?;
        events.push(json!({"attempt":id.to_string(),"message":{
            "type":"result","session_id":CLAUDE,"uuid":REVIEW,"subtype":"success",
            "is_error":false,"stop_reason":"end_turn","result":CRITIQUE}}));
    } else {
        let answer = if objective.is_some() {
            "Added route.txt"
        } else {
            RECOMMENDATION
        };
        events.push(
            json!({"attempt":id.to_string(),"message":{"method":"item/completed",
            "params":{"threadId":THREAD,"turnId":turn,"item":{"type":"agentMessage",
            "id":turn,"phase":"final_answer","text":answer}}}}),
        );
        events.push(
            json!({"attempt":id.to_string(),"message":{"method":"turn/completed",
            "params":{"threadId":THREAD,"turn":{"id":turn,"status":"completed","error":null}}}}),
        );
    }
    if let Some(goal) = objective {
        validate(&task)?;
        ensure!(!cancel.load(Ordering::Acquire), "Fixture stopped");
        let mut file = fs::File::create_new(root()?.join("FormSG/route.txt"))?;
        file.write_all(CONTRACT.as_bytes())?;
        file.rewind()?;
        let mut evidence = String::new();
        file.read_to_string(&mut evidence)?;
        checks.push(Check {
            attempt: id,
            name: "contract".into(),
            passed: evidence == CONTRACT,
            evidence,
        });
        events.push(
            json!({"attempt":id.to_string(),"message":{"id":37,"result":{
            "goal":{"threadId":THREAD,"objective":goal,"status":"complete"}}}}),
        );
    }
    let stream = Stream {
        session: remote,
        turn,
        goal_request: objective.map(|_| 37),
        events: &events,
        sealed: true,
    };
    ensure!(
        complete_managed(db, id, &stream, now(), &checks)?
            == Completion::Recorded(Status::Succeeded),
        "Fixture outcome requires review"
    );
    Ok(())
}
