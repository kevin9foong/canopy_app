#[cfg(any(test, windows))]
use anyhow::ensure;
use anyhow::Result;
use serde::Deserialize;
use ts_rs::TS;

#[derive(Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum ManagedActionV1 {
    Status,
    Decline { attempt: u32 },
}

#[tauri::command]
pub fn managed_action(
    window: tauri::WebviewWindow,
    action: ManagedActionV1,
) -> Result<Option<u16>, String> {
    crate::authorize(&window)?;
    match action {
        ManagedActionV1::Status => Ok(port()),
        ManagedActionV1::Decline { attempt } => {
            if !decline(attempt.into()) {
                return Err("Request no longer pending".into());
            }
            Ok(port())
        }
    }
}

use canopy_scheduler::Id;
use std::{
    collections::BTreeMap,
    sync::{mpsc::Sender, Mutex},
};
static PENDING: Mutex<BTreeMap<Id, Sender<()>>> = Mutex::new(BTreeMap::new());
pub fn waiting(id: Id) -> bool {
    PENDING.lock().unwrap().contains_key(&id)
}
fn decline(id: Id) -> bool {
    PENDING
        .lock()
        .unwrap()
        .remove(&id)
        .is_some_and(|tx| tx.send(()).is_ok())
}

#[cfg(not(windows))]
fn port() -> Option<u16> {
    None
}
#[cfg(windows)]
fn port() -> Option<u16> {
    settings().map(|(_, port)| port)
}
#[cfg(windows)]
fn settings() -> Option<(std::path::PathBuf, u16)> {
    let exe = std::path::PathBuf::from(std::env::var_os("CANOPY_MANAGED_CODEX_EXE")?);
    let port = std::env::var("CANOPY_CODEX_LOCAL_PORT")
        .ok()?
        .parse::<u16>()
        .ok()?;
    (port != 0
        && exe.is_absolute()
        && exe.is_file()
        && exe.file_name()?.eq_ignore_ascii_case("codex.exe"))
    .then_some((exe, port))
}
#[cfg(windows)]
pub fn validate(task: &canopy_scheduler::Task) -> Result<()> {
    ensure!(port().is_some(), "Managed Codex is not configured");
    validate_prompt(task)
}
#[cfg(any(test, windows))]
fn is_goal(instruction: &str) -> bool {
    instruction
        .strip_prefix("/goal ")
        .is_some_and(|text| !text.trim().is_empty())
}
#[cfg(any(test, windows))]
fn validate_prompt(task: &canopy_scheduler::Task) -> Result<()> {
    ensure!(
        task.provider == "codex"
            && task.target == canopy_scheduler::Target::New
            && (!task.instruction.trim_start().starts_with('/') || is_goal(&task.instruction))
            && task.images.is_empty()
            && task.checks.is_empty()
            && task.workspace.is_none()
            && task.retries == 0,
        "Choose a new Codex prompt or /goal objective without images, retries, checks or workspace bindings"
    );
    canopy_orchestration::validate_template(task)
}

#[cfg(windows)]
pub use windows::execute;
#[cfg(windows)]
mod windows {
    use super::*;
    use crate::{codex_process::Server, codex_rpc::Client, queue::now};
    use anyhow::{bail, Context};
    use canopy_orchestration::{
        complete_managed, preview, Capabilities, Command, Completion, Dispatcher, Stream,
    };
    use canopy_scheduler::{Outcome, Status, Store};
    use serde_json::json;
    use std::{
        path::Path,
        sync::{
            atomic::{AtomicBool, Ordering},
            mpsc,
        },
        time::{Duration, Instant},
    };

    struct Park(Id);
    impl Drop for Park {
        fn drop(&mut self) {
            PENDING.lock().unwrap().remove(&self.0);
        }
    }
    fn wait_for_decline(
        db: &mut Store,
        id: Id,
        cancel: &AtomicBool,
        client: &mut Client,
    ) -> Result<()> {
        let (tx, rx) = mpsc::channel();
        db.park(id, "approval")?;
        {
            let mut pending = PENDING.lock().unwrap();
            ensure!(!pending.contains_key(&id), "Duplicate approval");
            pending.insert(id, tx);
        }
        let _guard = Park(id);
        loop {
            ensure!(!cancel.load(Ordering::Acquire), "Stopped");
            match rx.try_recv() {
                Ok(()) => return Ok(()),
                Err(mpsc::TryRecvError::Empty) => client.parked(cancel)?,
                Err(_) => bail!("Lost approval"),
            }
        }
    }
    fn interrupted(db: &mut Store, id: Id, turn: String, reason: &str) -> Result<()> {
        let mut result = Outcome::success(now(), "");
        result.status = Status::Interrupted;
        result.outputs.clear();
        result.provider_turn = Some(turn);
        result.evidence.push(reason.to_string());
        db.finish(id, result)
    }
    enum Collected {
        Interrupted(String, &'static str),
        Finished {
            remote: String,
            turn: String,
            events: Vec<serde_json::Value>,
        },
    }
    pub fn execute(db: &mut Store, id: Id, cancel: &AtomicBool) -> Result<()> {
        let attempt = db.attempt(id)?;
        let task = db.task(attempt.key)?;
        validate_prompt(&task)?;
        let (exe, port) = settings().context("Missing local endpoint")?;
        // Refuse what cannot be sent before the server starts.
        preview(db, id)?;
        let goal = is_goal(&task.instruction);
        let timeout = Duration::from_millis(task.timeout_ms);
        let deadline = Instant::now()
            .checked_add(timeout)
            .context("Invalid timeout")?;
        ensure!(!cancel.load(Ordering::Acquire), "Stopped");
        let server = Server::start(&exe, port, Path::new(&task.cwd))?;
        let home = goal.then(|| server.home());
        let mut client = Client::new(
            server,
            deadline
                .checked_duration_since(Instant::now())
                .context("Timed out")?,
        );
        let mut collect = |client: &mut Client| -> Result<Collected> {
            let remote = if goal {
                client.start_goal_thread(&task.cwd, cancel)?
            } else {
                client.start(&task.cwd, cancel)?
            };
            let mut router = Dispatcher::with_clock(now);
            router.bind_workspace(
                "codex",
                attempt.session.as_deref().context("Missing session")?,
                &remote,
                Capabilities {
                    send: true,
                    observe: true,
                    capture: true,
                    correlate: true,
                    goal,
                    ..Default::default()
                },
                &task.project,
                &task.cwd,
            )?;
            let mut turn = String::new();
            // The board can change while the server starts.
            let transfer = preview(db, id)?;
            ensure!(
                router.send_preview(db, id, now(), &transfer, |command| {
                    let Command::Codex { method, params } = command else {
                        bail!("Unexpected provider")
                    };
                    turn = match (goal, method.as_str()) {
                        (true, "thread/goal/set") => client.send_goal(params, cancel)?,
                        (false, "turn/start") => client.send(params, cancel)?,
                        _ => bail!("Unexpected Codex dispatch mode"),
                    };
                    Ok(turn.clone())
                })?,
                "Not issued"
            );
            let mut events = Vec::new();
            let mut bytes = 0usize;
            loop {
                let message = match client.next(cancel) {
                    Ok(m) => m,
                    Err(_) if cancel.load(Ordering::Acquire) || Instant::now() >= deadline => {
                        return Ok(Collected::Interrupted(
                            turn,
                            "Local Codex stopped or expired",
                        ));
                    }
                    Err(error) => return Err(error),
                };
                let p = &message["params"];
                let method = &message["method"];
                if message.get("id").is_some() {
                    ensure!(
                        method == "item/commandExecution/requestApproval"
                            && p["threadId"] == remote
                            && p["turnId"] == turn,
                        "Unsupported provider request"
                    );
                    let decision = wait_for_decline(db, id, cancel, client);
                    let reason = if decision.is_ok() {
                        if client
                            .confirmed_cancel(message["id"].clone(), cancel)
                            .is_ok()
                        {
                            "Operator declined command. Codex confirmed interruption."
                        } else {
                            "Operator declined command. Provider interruption unconfirmed."
                        }
                    } else {
                        "Approval interrupted. Local thread stopped."
                    };
                    return Ok(Collected::Interrupted(turn, reason));
                }
                if p["threadId"] != remote {
                    continue;
                }
                let end = method == "turn/completed" && p["turn"]["id"] == turn;
                bytes += serde_json::to_vec(&message)?.len();
                ensure!(
                    events.len() < 4096 && bytes <= 4 * 1024 * 1024,
                    "Provider event limit"
                );
                events.push(json!({"attempt":id.to_string(),"message":message}));
                if end {
                    break;
                }
            }
            if goal {
                for message in client.read_goal(cancel)? {
                    bytes += serde_json::to_vec(&message)?.len();
                    ensure!(
                        events.len() < 4096 && bytes <= 4 * 1024 * 1024,
                        "Provider event limit"
                    );
                    events.push(json!({"attempt":id.to_string(),"message":message}));
                }
            }
            Ok(Collected::Finished {
                remote,
                turn,
                events,
            })
        };
        let collected = collect(&mut client);
        drop(client);
        if let Some(home) = home {
            ensure!(!home.try_exists()?, "Temporary goal data needs cleanup");
        }
        let (remote, turn, events) = match collected? {
            Collected::Interrupted(turn, reason) => return interrupted(db, id, turn, reason),
            Collected::Finished {
                remote,
                turn,
                events,
            } => (remote, turn, events),
        };
        if goal && (cancel.load(Ordering::Acquire) || Instant::now() >= deadline) {
            return interrupted(db, id, turn, "Local Codex stopped or expired");
        }
        let stream = Stream {
            session: &remote,
            turn: &turn,
            events: &events,
            sealed: true,
            goal_request: goal.then_some(4),
        };
        ensure!(
            matches!(
                complete_managed(db, id, &stream, now(), &[])?,
                Completion::Recorded(_)
            ),
            "Review provider result"
        );
        Ok(())
    }
}
#[test]
fn managed_bindings_match() {
    let source = format!(
        "// Generated from src/managed.rs\nexport {}\n",
        ManagedActionV1::decl()
    );
    if std::env::var_os("UPDATE_BINDINGS").is_some() {
        std::fs::write("src/managed-api.ts", &source).unwrap();
    }
    assert_eq!(
        std::fs::read_to_string("src/managed-api.ts")
            .unwrap()
            .replace("\r\n", "\n"),
        source
    );
}
#[test]
fn input_placeholders_checked_before_start() {
    let mut task = canopy_scheduler::Task::new("review", "Review {{typo}}");
    task.provider = "codex".into();
    assert!(validate_prompt(&task).is_ok(), "literal when unbound");
    task.inputs.insert(
        "draft".into(),
        canopy_scheduler::Input {
            source: 1,
            output: "output".into(),
        },
    );
    assert!(validate_prompt(&task).is_err());
    task.instruction = "Review {{draft".into();
    assert!(validate_prompt(&task).is_err());
    task.instruction = "Review {{draft}}".into();
    assert!(validate_prompt(&task).is_ok());
}

#[test]
fn goal_limits() {
    let mut task = canopy_scheduler::Task::new("test", "/goal Summarize the contract");
    task.provider = "codex".into();
    assert!(validate_prompt(&task).is_ok());
    for bad in [
        "/goal",
        "/goal   ",
        "/goal\nWrite",
        "/goals Write",
        "/review",
        " /goal Write",
    ] {
        task.instruction = bad.into();
        assert!(validate_prompt(&task).is_err());
    }
    task.instruction = "/goal Summarize".into();
    task.checks.push("unchecked".into());
    assert!(validate_prompt(&task).is_err());
    task.checks.clear();
    task.workspace = Some(5);
    assert!(validate_prompt(&task).is_err());
    task.workspace = None;
    task.retries = 1;
    assert!(validate_prompt(&task).is_err());
    task.retries = 0;
    task.target = canopy_scheduler::Target::Continue(1);
    assert!(validate_prompt(&task).is_err());
}

#[test]
fn prompt_limits() {
    let mut t = canopy_scheduler::Task::new("test", "Plan");
    t.provider = "codex".into();
    assert!(validate_prompt(&t).is_ok());
    t.instruction = "  /goal Write".into();
    assert!(validate_prompt(&t).is_err());
    t.instruction = "Plan".into();
    t.retries = 1;
    assert!(validate_prompt(&t).is_err());
    t.retries = 0;
    t.target = canopy_scheduler::Target::Resume("other".into());
    assert!(validate_prompt(&t).is_err());
    assert!(serde_json::from_str::<ManagedActionV1>(r#"{"kind":"approve","attempt":1}"#).is_err());
}
#[test]
fn only_one_response_reaches_pending_attempt() {
    let (tx, rx) = std::sync::mpsc::channel();
    PENDING.lock().unwrap().insert(98765, tx);
    assert!(!decline(98764));
    assert!(decline(98765));
    assert!(!decline(98765));
    assert_eq!(rx.try_recv(), Ok(()));
}
