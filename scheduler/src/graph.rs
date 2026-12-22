use crate::*;
use anyhow::{ensure, Result};
use std::collections::{BTreeMap, VecDeque};

pub(crate) fn acyclic(tasks: &BTreeMap<Id, Task>) -> Result<()> {
    // Only selected tasks can run. External prerequisites are checked against pins.
    let mut incoming = BTreeMap::new();
    let mut consumers = BTreeMap::<Id, Vec<Id>>::new();
    let mut roots = VecDeque::new();
    for (&id, task) in tasks {
        let mut count = 0usize;
        for source in task.prerequisites() {
            if tasks.contains_key(&source) {
                consumers.entry(source).or_default().push(id);
                count += 1;
            }
        }
        if count == 0 {
            roots.push_back(id);
        }
        incoming.insert(id, count);
    }
    let mut visited = 0;
    while let Some(source) = roots.pop_front() {
        visited += 1;
        for id in consumers.remove(&source).unwrap_or_default() {
            let count = incoming.get_mut(&id).expect("consumer is selected");
            *count -= 1;
            if *count == 0 {
                roots.push_back(id);
            }
        }
    }
    ensure!(visited == tasks.len(), "Dependency cycle in selection");
    Ok(())
}

pub(crate) fn plan(state: &Snapshot, now: i64) -> Result<Plan> {
    plan_available(state, now, |_| true)
}
pub(crate) fn plan_available(
    state: &Snapshot,
    now: i64,
    available: impl Fn(Key) -> bool,
) -> Result<Plan> {
    ensure!(now >= 0, "Invalid scheduling time");
    state.selection.validate()?;
    let selected: BTreeMap<_, _> = state
        .selection
        .ordered
        .iter()
        .map(|&k| (k.task, k))
        .collect();
    ensure!(
        selected.keys().eq(state.tasks.keys()),
        "Incomplete selection snapshot"
    );
    acyclic(&state.tasks)?;

    let mut plan = Plan::default();
    let mut leased = state.leased.clone();
    let mut slots = usize::from(state.selection.concurrency).saturating_sub(state.running);
    for &key in &state.selection.ordered {
        if let Some(previous) = state.latest.get(&key.task) {
            let Some(result) = &previous.outcome else {
                continue;
            };
            if result.status != Status::Failed
                || state.counts[&key.task] > usize::from(state.tasks[&key.task].retries)
            {
                continue;
            }
            if result.finished_ms > now {
                plan.blocked.insert(key.task, Block::Clock(key.task));
                continue;
            }
        }
        if let Some(reason) = &state.held {
            plan.blocked.insert(key.task, reason.clone());
            continue;
        }
        let reason = match resolve(state, &selected, key, now) {
            Err(reason) => reason,
            Ok(_) if !available(key) => Block::Busy("workspace".into()),
            Ok(_) if slots == 0 => Block::Capacity,
            Ok((_, session)) if leased.contains(&session) => Block::Busy(session),
            Ok((mut attempt, session)) => {
                leased.insert(session.clone());
                attempt.session = Some(session);
                plan.ready.push(attempt);
                slots -= 1;
                continue;
            }
        };
        plan.blocked.insert(key.task, reason);
    }
    Ok(plan)
}

fn resolve(
    state: &Snapshot,
    selected: &BTreeMap<Id, Key>,
    key: Key,
    now: i64,
) -> Result<(Attempt, String), Block> {
    if !state.current.contains(&key) {
        return Err(Block::Stale);
    }
    let task = &state.tasks[&key.task];
    let mut completed = BTreeMap::new();
    for source in task.prerequisites() {
        let history = if let Some(required) = selected.get(&source) {
            if !state.current.contains(required) {
                return Err(Block::Stale);
            }
            state
                .latest
                .get(&source)
                .filter(|h| h.attempt.run == state.run && h.attempt.key == *required)
                .ok_or(Block::Waiting(source))?
        } else {
            state
                .latest
                .get(&source)
                .filter(|h| {
                    h.attempt.key.task == source
                        && state.selection.reuse.get(&source) == Some(&h.id)
                })
                .ok_or(Block::Missing(source))?
        };
        if !state.current.contains(&history.attempt.key) {
            return Err(Block::Stale);
        }
        let outcome = history.outcome.as_ref().ok_or(Block::Waiting(source))?;
        if outcome.status != Status::Succeeded {
            return Err(Block::Failed(source));
        }
        if outcome.finished_ms > now || outcome.finished_ms < history.attempt.started_ms {
            return Err(Block::Clock(source));
        }
        completed.insert(source, (history, outcome));
    }

    let mut attempt = Attempt::new(state.run, key, now);
    for (name, input) in &task.inputs {
        let (history, outcome) = completed[&input.source];
        if !outcome.outputs.contains_key(&input.output) {
            return Err(Block::MissingOutput(input.source));
        }
        attempt.resolved_inputs.insert(name.clone(), history.id);
    }
    let session = match &task.target {
        Target::New => format!("new/{}/{}", state.run, key.task),
        Target::Existing(id) | Target::Resume(id) => id.clone(),
        Target::Continue(source) => completed[source]
            .0
            .attempt
            .session
            .as_ref()
            .filter(|session| !session.trim().is_empty())
            .ok_or(Block::MissingSession(*source))?
            .clone(),
    };
    Ok((attempt, session))
}
