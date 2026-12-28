use crate::queue::Now;
use anyhow::{Context, Result};
use canopy_scheduler::{Dispatch, Id, Status, Store};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[serde(deny_unknown_fields)]
pub enum ProgressActionV1 {
    List,
    Details { id: u32 },
}
/// A result that a task before this one passed on.
#[derive(Serialize, TS)]
pub struct UsedV1 {
    task: u32,
    title: String,
    /// "output" is the reply of an agent, "stdout" what a command printed.
    output: String,
    finished: String,
    /// When that task gave other words since, or nothing.
    newer: Option<String>,
    /// The words that the agent got.
    text: String,
    // The newer result has a different kind after a change of tool.
    #[ts(optional)]
    #[serde(rename = "newerOutput", skip_serializing_if = "Option::is_none")]
    newer_output: Option<String>,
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
    /// The tool and the folder of this session. The task can have changed.
    provider: String,
    cwd: String,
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
    /// What it got from the tasks before it.
    used: Vec<UsedV1>,
}
#[derive(Serialize, TS)]
pub struct ActivityV1 {
    id: u32,
    status: String,
    /// One line: what the agent does now, its answer, or what went wrong.
    summary: String,
    attempt: Option<u32>,
    /// It waits for the turn of its chain. This task is in the chain before it.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    behind: Option<u32>,
    /// It runs or waits, and its chain takes turns. The chain with the lowest number
    /// goes first.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    turn: Option<u32>,
    /// When it started, or when it may start. Milliseconds since 1970.
    started: String,
    finished: String,
    /// The open terminal that it runs in.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    terminal: Option<u32>,
}
#[derive(Serialize, TS)]
pub struct ProgressV1 {
    activity: Vec<ActivityV1>,
    history: Vec<AttemptV1>,
}

fn status(db: &Store, id: Id, result: Option<&Status>, active: bool) -> Result<&'static str> {
    Ok(match result {
        Some(Status::Succeeded) if db.is_stale(id)? => "stale",
        Some(Status::Succeeded) => "done",
        Some(Status::Failed) => "failed",
        Some(Status::Cancelled) => "cancelled",
        Some(Status::Interrupted) => "interrupted",
        None if !active => "review",
        None if crate::managed::waiting(id) => "waiting",
        None if db.dispatch(id)? == Dispatch::Reserved => "queued",
        None => "running",
    })
}
const MISSED: &str = "Canopy closed before this ran";
/// The first line that says something, without the marks of a heading or list.
fn first_line(text: &str) -> String {
    text.lines()
        .map(|line| line.trim_matches(|c: char| c.is_whitespace() || "#*->`_".contains(c)))
        .find(|line| !line.is_empty())
        .unwrap_or_default()
        .to_owned()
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
/// The session of an attempt that can go on, and its agent.
#[cfg(target_os = "macos")]
pub fn session(db: &Store, id: Id) -> Result<Option<(String, String)>> {
    let Dispatch::Acknowledged(receipt) = db.dispatch(id)? else {
        return Ok(None);
    };
    let session = managed_receipt(&receipt).map(|(session, _)| session.to_owned());
    let provider = db.task(db.attempt(id)?.key)?.provider;
    Ok(session.filter(|s| !s.is_empty()).map(|s| (s, provider)))
}
fn details(db: &Store, id: Id, active: bool) -> Result<AttemptV1> {
    let attempt = db.attempt(id)?;
    let outcome = db.outcome(id)?;
    let state = status(db, id, outcome.as_ref().map(|o| &o.status), active)?;
    let task = db.task(attempt.key)?;
    let mut row = AttemptV1 {
        provider: task.provider.clone(),
        cwd: task.cwd.clone(),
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
        used: vec![],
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
    for passed in canopy_orchestration::passed_on(db, id).unwrap_or_default() {
        let source = db.outcome(passed.attempt)?.context("Missing result")?;
        let newest = db.latest_success(passed.source)?.unwrap_or(passed.attempt);
        let newest = db.outcome(newest)?.context("Missing result")?;
        // Automatic handoffs take either an agent reply or command output.
        // An explicit input still asks for the same named output.
        let named = task
            .inputs
            .values()
            .any(|input| input.source == passed.source);
        let output = match passed.output.as_str() {
            "output" if !named && !newest.outputs.contains_key("output") => "stdout",
            "stdout" if !named && newest.outputs.contains_key("output") => "output",
            name => name,
        };
        let newer = newest.outputs.get(output).is_some_and(|words| {
            !words.trim().is_empty() && Some(words) != source.outputs.get(&passed.output)
        });
        row.used.push(UsedV1 {
            newer_output: (newer && output != passed.output).then(|| output.to_owned()),
            newer: newer.then(|| newest.finished_ms.to_string()),
            task: passed.source.try_into()?,
            title: passed.title,
            output: passed.output,
            finished: source.finished_ms.to_string(),
            text: passed.text.unwrap_or_default(),
        });
    }
    let reuse = db.selection(attempt.run)?.reuse;
    if !reuse.is_empty() {
        for source in task.prerequisites() {
            if let Some(pin) = reuse.get(&source) {
                row.inputs
                    .push(format!("Reused task #{source} ← attempt #{pin}"));
            }
        }
    }
    Ok(row)
}

pub fn read(db: &Store, action: ProgressActionV1, now: impl Fn() -> Now) -> Result<ProgressV1> {
    let mut history = vec![];
    let mut activity = vec![];
    if let ProgressActionV1::Details { id } = action {
        let now = now();
        for n in db.attempt_ids(id.into())? {
            history.push(details(db, n, now.runs.contains(&db.attempt(n)?.run))?);
        }
        return Ok(ProgressV1 { activity, history });
    }
    // Before the results, so a run that ends meanwhile never looks lost.
    let latest = &now;
    let mut now = now();
    let line = std::mem::take(&mut now.behind);
    let turns = std::mem::take(&mut now.turns);
    let behind = |id| line.get(&id).map(|id| u32::try_from(*id)).transpose();
    // What the tasks in the queue wait for.
    let mut held = std::collections::BTreeSet::new();
    let board = db.board()?;
    if !now.waiting.is_empty() {
        for key in &board {
            if now.waiting.contains_key(&key.task) {
                held.extend(db.task(*key)?.prerequisites());
            }
        }
        held.retain(|id| board.iter().any(|key| key.task == *id));
    }
    for item in db.activity()? {
        let task = item.task;
        let mut live = now.runs.contains(&item.run);
        if item.status.is_none() && !live {
            // It can also have started since.
            live = latest().runs.contains(&item.run);
        }
        let mut state = status(db, item.attempt, item.status.as_ref(), live)?;
        // Nothing runs it again by itself, so the chain waits for the person.
        let waits = held.remove(&task);
        let doing = now
            .doing
            .remove(&item.attempt)
            .filter(|_| state == "running");
        if let Some((now, _)) = doing {
            state = now;
        } else if waits {
            state = match state {
                "stale" => "changed",
                "cancelled" => "stopped",
                other => other,
            };
        }
        let mut summary = match state {
            _ if doing.is_some() => doing.unwrap_or_default().1,
            "stale" | "changed" => "Edited since it ran".into(),
            "stopped" => "Stopped".into(),
            "running" => String::new(),
            "waiting" => "Wants to run a command".into(),
            "review" => "Canopy closed while this ran".into(),
            _ => first_line(&item.summary),
        };
        let mut started = item.started_ms;
        if let Some(problem) = now.problems.remove(&task) {
            // A task without a result keeps its lease, which matters more.
            if state != "review" {
                (state, summary) = ("failed", problem);
            }
        }
        if let Some(at) = now.waiting.remove(&task) {
            (state, summary, started) = ("queued", String::new(), at);
        } else if let Some(at) = now.missed.remove(&task) {
            (state, summary, started) = ("missed", MISSED.into(), at);
        } else if now.live.remove(&task) && !live {
            (state, summary) = ("queued", String::new());
        }
        activity.push(ActivityV1 {
            id: task.try_into()?,
            status: state.into(),
            summary,
            attempt: Some(item.attempt.try_into()?),
            behind: behind(task)?,
            turn: turns.get(&task).copied(),
            started: started.to_string(),
            finished: item.finished_ms.map_or(String::new(), |ms| ms.to_string()),
            terminal: now.terminals.get(&task).copied(),
        });
    }
    // Tasks that never ran. One that others wait for, and that is not in the
    // queue itself, waits for the person too.
    held.retain(|id| {
        !now.waiting.contains_key(id)
            && !now.missed.contains_key(id)
            && !now.live.contains(id)
            && !now.problems.contains_key(id)
    });
    let held = held
        .into_iter()
        .map(|id| (id, "unstarted", "Not started".into(), 0));
    let waiting = now
        .waiting
        .into_iter()
        .map(|(id, at)| (id, "queued", String::new(), at));
    let missed = now
        .missed
        .into_iter()
        .map(|(id, at)| (id, "missed", MISSED.into(), at));
    let starting = now
        .live
        .into_iter()
        .map(|id| (id, "queued", String::new(), 0));
    let failed = now
        .problems
        .into_iter()
        .map(|(id, why)| (id, "failed", why, 0));
    for (id, state, summary, at) in waiting
        .chain(missed)
        .chain(starting)
        .chain(failed)
        .chain(held)
    {
        activity.push(ActivityV1 {
            id: id.try_into()?,
            status: state.into(),
            summary,
            attempt: None,
            behind: behind(id)?,
            turn: turns.get(&id).copied(),
            started: at.to_string(),
            finished: String::new(),
            terminal: now.terminals.get(&id).copied(),
        });
    }
    Ok(ProgressV1 { activity, history })
}
#[test]
fn progress_bindings_match() {
    let mut source = "// Generated from src/progress.rs\n".to_string();
    for decl in [
        ProgressActionV1::decl(),
        UsedV1::decl(),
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
