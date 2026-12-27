use crate::queue::now;
use anyhow::{ensure, Result};
use canopy_scheduler::{Block, Dispatch, Id, Status, Store};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use ts_rs::TS;

#[derive(Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[serde(deny_unknown_fields)]
pub enum ProgressActionV1 {
    List,
    Details { id: u32 },
    Approve { attempt: u32 },
}
#[derive(Serialize, TS)]
pub struct OutputV1 {
    name: String,
    text: String,
}
#[derive(Serialize, TS)]
pub struct AttemptV1 {
    id: u32,
    run: u32,
    revision: u32,
    session: String,
    turn: String,
    status: String,
    started: String,
    finished: String,
    evidence: Vec<String>,
    checks: Vec<String>,
    outputs: Vec<OutputV1>,
    artifacts: Vec<String>,
    inputs: Vec<String>,
}
#[derive(Serialize, TS)]
pub struct ActivityV1 {
    id: u32,
    revision: u32,
    runs: Vec<u32>,
    status: String,
    reason: String,
    attempt: Option<u32>,
}
#[derive(Serialize, TS)]
pub struct ProgressV1 {
    fixture: bool,
    activity: Vec<ActivityV1>,
    history: Vec<AttemptV1>,
    notice: String,
}

fn fixture() -> bool {
    #[cfg(debug_assertions)]
    {
        crate::fixture::enabled()
    }
    #[cfg(not(debug_assertions))]
    {
        false
    }
}
fn throttled(id: Id) -> bool {
    #[cfg(debug_assertions)]
    if fixture() {
        let root = std::path::PathBuf::from(std::env::var_os("CANOPY_TEST").unwrap());
        return !root.join("cleared").exists()
            && std::fs::read_to_string(root.join("throttle")).is_ok_and(|s| s == id.to_string());
    }
    let _ = id;
    false
}
fn waiting(id: Id) -> bool {
    #[cfg(debug_assertions)]
    if fixture() {
        let root = std::path::PathBuf::from(std::env::var_os("CANOPY_TEST").unwrap());
        return !root.join("approved").exists()
            && std::fs::read_to_string(root.join("waiting")).is_ok_and(|s| s == id.to_string());
    }
    let _ = id;
    false
}
fn status(db: &Store, id: Id, result: Option<&Status>, active: bool) -> Result<&'static str> {
    Ok(match result {
        Some(Status::Succeeded) if db.is_stale(id)? => "stale",
        Some(Status::Succeeded) => "done",
        Some(Status::Failed) => "failed",
        Some(Status::Cancelled) => "cancelled",
        Some(Status::Interrupted) => "interrupted",
        None if !active => "review",
        None if throttled(id) => "throttled",
        None if waiting(id) || crate::managed::waiting(id) => "waiting",
        None if db.dispatch(id)? == Dispatch::Reserved => "queued",
        None => "running",
    })
}
fn reason(b: &Block) -> String {
    match b {
        Block::Missing(id) => format!("Excluded prerequisite #{id}"),
        Block::Waiting(id) => format!("Waiting for #{id}"),
        Block::Failed(id) => format!("Prerequisite #{id} did not succeed"),
        Block::MissingOutput(id) => format!("Missing output from #{id}"),
        Block::MissingSession(id) => format!("Missing session from #{id}"),
        Block::Stale => "Changed revision · select again".into(),
        Block::Busy(_) => "Session busy".into(),
        Block::Capacity => "Waiting for capacity".into(),
        Block::Clock(_) => "Check system clock".into(),
        Block::Paused => "Paused".into(),
        Block::Cancelled => "Cancelled".into(),
    }
}
fn managed_receipt(receipt: &str) -> Option<(&str, &str)> {
    let (provider, rest) = receipt.split_once(':')?;
    if !matches!(provider, "codex" | "claude") {
        return None;
    }
    let (size, tail) = rest.split_once(':')?;
    let (session, turn) = tail.split_at_checked(size.parse().ok()?)?;
    Some((session, turn.strip_prefix(':')?))
}
fn details(db: &Store, id: Id, active: bool) -> Result<AttemptV1> {
    let attempt = db.attempt(id)?;
    let outcome = db.outcome(id)?;
    let state = status(db, id, outcome.as_ref().map(|o| &o.status), active)?;
    let mut row = AttemptV1 {
        id: id.try_into()?,
        run: attempt.run.try_into()?,
        revision: attempt.key.revision.try_into()?,
        session: attempt.session.unwrap_or_default(),
        turn: String::new(),
        status: state.into(),
        started: attempt.started_ms.to_string(),
        finished: String::new(),
        inputs: attempt
            .resolved_inputs
            .into_iter()
            .map(|(k, v)| format!("{k} ← attempt #{v}"))
            .collect(),
        outputs: vec![],
        evidence: vec![],
        checks: vec![],
        artifacts: vec![],
    };
    if let Dispatch::Acknowledged(receipt) = db.dispatch(id)? {
        if let Some((session, turn)) = managed_receipt(&receipt) {
            row.session = session.to_owned();
            row.turn = turn.to_owned();
        }
    }
    if let Some(o) = outcome {
        row.finished = o.finished_ms.to_string();
        if let Some(turn) = o.provider_turn {
            row.turn = turn;
        }
        row.outputs = o
            .outputs
            .into_iter()
            .map(|(name, text)| OutputV1 { name, text })
            .collect();
        row.evidence = o.evidence;
        row.artifacts = o.artifacts;
        row.checks = o
            .checks
            .into_iter()
            .map(|(n, v)| format!("{n} · {}", if v { "passed" } else { "failed" }))
            .collect();
    }
    let reuse = db.selection(attempt.run)?.reuse;
    if !reuse.is_empty() {
        for source in db.task(attempt.key)?.prerequisites() {
            if let Some(pin) = reuse.get(&source) {
                row.inputs
                    .push(format!("Reused task #{source} ← attempt #{pin}"));
            }
        }
    }
    Ok(row)
}
pub fn read(
    db: &Store,
    action: ProgressActionV1,
    active: Option<Id>,
    notice: String,
) -> Result<ProgressV1> {
    let mut history = vec![];
    let mut activity = vec![];
    match action {
        ProgressActionV1::Approve { attempt } => {
            ensure!(
                waiting(attempt.into())
                    && Some(db.attempt(attempt.into())?.run) == active
                    && db.outcome(attempt.into())?.is_none(),
                "Approval unavailable"
            );
            #[cfg(debug_assertions)]
            if fixture() {
                std::fs::File::create_new(
                    std::path::PathBuf::from(std::env::var_os("CANOPY_TEST").unwrap())
                        .join("approved"),
                )?;
            }
        }
        ProgressActionV1::Details { id } => {
            for n in db.attempt_ids(id.into())? {
                history.push(details(db, n, Some(db.attempt(n)?.run) == active)?);
            }
            return Ok(ProgressV1 {
                fixture: fixture(),
                notice,
                activity,
                history,
            });
        }
        ProgressActionV1::List => {}
    }
    let mut plans = BTreeMap::new();
    for item in db.activity()? {
        let live = active == Some(item.run);
        let (state, message) = if let Some((id, result)) = &item.latest {
            let s = status(db, *id, result.as_ref(), live)?;
            let message = match s {
                "throttled" => "Rate limited · waiting for provider",
                "waiting" => "Waiting for approval",
                "review" => "Needs reconciliation",
                "stale" => "Inputs changed · review result",
                _ => s,
            };
            #[cfg(target_os = "macos")]
            let doing = crate::agents::doing(*id).filter(|_| s == "running");
            #[cfg(not(target_os = "macos"))]
            let doing: Option<String> = None;
            let message = doing.as_deref().unwrap_or(message);
            (s, format!("Run #{} · Attempt #{id} · {message}", item.run))
        } else {
            if let std::collections::btree_map::Entry::Vacant(slot) = plans.entry(item.run) {
                slot.insert(db.plan(item.run, now())?);
            }
            if db.run_state(item.run)? == canopy_scheduler::RunState::Cancelled {
                ("cancelled", "Run cancelled".into())
            } else if let Some(limit) = db.limit_reason(item.run, now())? {
                ("blocked", limit)
            } else if let Some(b) = plans[&item.run].blocked.get(&item.key.task) {
                ("blocked", reason(b))
            } else if live {
                ("queued", "Ready".into())
            } else {
                ("review", "Run inactive · review before retry".into())
            }
        };
        activity.push(ActivityV1 {
            id: item.key.task.try_into()?,
            revision: item.key.revision.try_into()?,
            runs: item
                .runs
                .into_iter()
                .map(u32::try_from)
                .collect::<Result<_, _>>()?,
            status: state.into(),
            reason: message,
            attempt: item.latest.map(|(n, _)| n.try_into()).transpose()?,
        });
    }
    Ok(ProgressV1 {
        fixture: fixture(),
        activity,
        history,
        notice,
    })
}
#[test]
fn progress_bindings_match() {
    let mut source = "// Generated from src/progress.rs\n".to_string();
    for decl in [
        ProgressActionV1::decl(),
        OutputV1::decl(),
        AttemptV1::decl(),
        ActivityV1::decl(),
        ProgressV1::decl(),
    ] {
        source.push_str(&format!("export {decl}\n"));
    }
    if std::env::var_os("UPDATE_BINDINGS").is_some() {
        std::fs::write("src/progress-api.ts", &source).unwrap();
    }
    assert_eq!(
        std::fs::read_to_string("src/progress-api.ts")
            .unwrap()
            .replace("\r\n", "\n"),
        source
    );
}
