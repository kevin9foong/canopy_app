//! Only trusted collectors may produce a sealed stream and check receipts.
//! Keep raw messages out of SQLite and the renderer.
use crate::{proof, shell_result, ShellReport, Verdict};
use anyhow::{ensure, Result};
use canopy_scheduler::{Dispatch, Id, Outcome, Status, Store, Task};
use serde_json::{json, Value};
use std::ops::Deref;
pub struct Execution {
    pub(crate) id: Id,
    pub(crate) receipt: String,
    pub(crate) report: ShellReport,
}
impl Deref for Execution {
    type Target = ShellReport;
    fn deref(&self) -> &Self::Target {
        &self.report
    }
}

/// An agent's own report, tied to the receipt that was recorded for it.
#[cfg(unix)]
pub struct AgentExecution {
    pub(crate) id: Id,
    pub(crate) receipt: String,
    pub(crate) report: crate::AgentReport,
}

pub struct Stream<'a> {
    pub session: &'a str,
    pub turn: &'a str,
    /// ID issued for a post-completion thread/goal/get, never a model claim.
    pub goal_request: Option<i64>,
    pub events: &'a [Value],
    pub sealed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Check {
    pub attempt: Id,
    pub name: String,
    pub passed: bool,
    pub evidence: String,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Completion {
    Hold(Verdict),
    Validating,
    Recorded(Status),
}

fn finalize(
    store: &mut Store,
    id: Id,
    task: &Task,
    mut outcome: Outcome,
    checks: &[Check],
) -> Result<Completion> {
    if outcome.status == Status::Succeeded {
        let mut seen = std::collections::BTreeMap::new();
        for check in checks {
            if check.attempt != id {
                continue;
            }
            if !task.checks.contains(&check.name)
                || check.evidence.trim().is_empty()
                || seen
                    .insert(&check.name, check)
                    .is_some_and(|prior| prior != check)
            {
                return Ok(Completion::Hold(Verdict::Review));
            }
        }
        for check in seen.values() {
            outcome.checks.insert(check.name.clone(), check.passed);
            outcome.evidence.push(check.evidence.clone());
        }
        if outcome.checks.values().any(|passed| !*passed) {
            outcome.status = Status::Failed;
        } else if !task
            .checks
            .iter()
            .all(|name| outcome.checks.contains_key(name))
        {
            return Ok(Completion::Validating);
        }
    }
    if outcome.status == Status::Succeeded && !task.cwd.is_empty() {
        let attempt = store.attempt(id)?;
        // Only a task that continues in this workspace needs its exact state.
        // Without one, a folder too large to read does not spoil the result.
        let mut revision_required = false;
        for key in store.selection(attempt.run)?.ordered {
            if store.task(key)?.workspace == Some(attempt.key.task) {
                revision_required = true;
                break;
            }
        }
        // A project label alone requests a best-effort revision for future reuse.
        if revision_required || !task.project.is_empty() {
            match crate::worktree::revision(&task.cwd) {
                Ok(revision) => outcome.artifacts.push(revision),
                Err(_) if !revision_required => outcome
                    .evidence
                    .push("Optional workspace revision unavailable".into()),
                Err(_) => {
                    outcome.status = Status::Interrupted;
                    outcome
                        .evidence
                        .push("Workspace revision unavailable".into());
                }
            }
        }
    }
    let status = outcome.status.clone();
    if let Some(existing) = store.outcome(id)? {
        outcome.finished_ms = existing.finished_ms;
        if existing != outcome {
            return Ok(Completion::Hold(Verdict::Review));
        }
    } else {
        store.finish(id, outcome)?;
    }
    Ok(Completion::Recorded(status))
}

pub fn complete_shell(
    store: &mut Store,
    execution: &Execution,
    now: i64,
    checks: &[Check],
) -> Result<Completion> {
    let id = execution.id;
    let task = store.task(store.attempt(id)?.key)?;
    ensure!(
        task.provider == "shell"
            && store.dispatch(id)? == Dispatch::Acknowledged(execution.receipt.clone()),
        "Unverified shell report"
    );
    finalize(
        store,
        id,
        &task,
        shell_result::evaluate(&execution.report, now),
        checks,
    )
}

#[cfg(unix)]
pub fn complete_agent(
    store: &mut Store,
    execution: &AgentExecution,
    now: i64,
) -> Result<Completion> {
    let id = execution.id;
    let task = store.task(store.attempt(id)?.key)?;
    ensure!(
        store.dispatch(id)? == Dispatch::Acknowledged(execution.receipt.clone()),
        "Unverified agent report"
    );
    let outcome = execution.report.outcome(&task.provider, now);
    finalize(store, id, &task, outcome, &[])
}

pub fn complete_managed(
    store: &mut Store,
    id: Id,
    stream: &Stream<'_>,
    now: i64,
    checks: &[Check],
) -> Result<Completion> {
    let attempt = store.attempt(id)?;
    let task = store.task(attempt.key)?;
    let receipt = format!(
        "{}:{}:{}:{}",
        task.provider,
        stream.session.len(),
        stream.session,
        stream.turn
    );
    if store.dispatch(id)? != Dispatch::Acknowledged(receipt)
        || !matches!(task.provider.as_str(), "claude" | "codex")
    {
        return Ok(Completion::Hold(Verdict::Review));
    }
    let mut binding = json!({"provider":task.provider,"session":stream.session,"turn":stream.turn,"attempt":id.to_string()});
    if task.instruction.split_whitespace().next() == Some("/goal") {
        let transfer = crate::transfer::render(store, id, false)?;
        let objective = transfer.instruction.trim_start()["/goal".len()..]
            .strip_prefix(char::is_whitespace)
            .unwrap_or_default();
        binding["objective"] = json!(objective);
        if let Some(request) = stream.goal_request {
            binding["goalRequest"] = json!(request);
        }
    }
    let verdict = proof::assess(&binding, stream.events, stream.sealed);
    if !stream.sealed
        && matches!(
            verdict,
            Verdict::Failed | Verdict::Interrupted | Verdict::Answer(_)
        )
    {
        return Ok(Completion::Hold(Verdict::Pending));
    }
    let mut outcome = match verdict {
        Verdict::Answer(answer) => Outcome::success(now, &answer),
        Verdict::Failed | Verdict::Interrupted => {
            let mut outcome = Outcome::success(now, "");
            outcome.outputs.clear();
            outcome.status = if verdict == Verdict::Failed {
                Status::Failed
            } else {
                Status::Interrupted
            };
            outcome
        }
        hold => return Ok(Completion::Hold(hold)),
    };
    outcome.provider_turn = Some(stream.turn.into());
    outcome
        .evidence
        .push(format!("{} turn {}", task.provider, stream.turn));
    finalize(store, id, &task, outcome, checks)
}
