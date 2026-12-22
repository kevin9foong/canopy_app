use super::*;
use std::collections::{BTreeMap, BTreeSet};

fn workspace_revision(value: &str) -> bool {
    value.strip_prefix("sha256:").is_some_and(|digest| {
        digest.len() == 64
            && digest
                .bytes()
                .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    })
}

fn inputs_fit(
    task: &canopy_scheduler::Task,
    source: Id,
    result: &canopy_scheduler::Outcome,
    data: &mut BTreeMap<String, String>,
) -> bool {
    for (name, input) in &task.inputs {
        if input.source != source {
            continue;
        }
        let Some(value) = result.outputs.get(&input.output) else {
            return false;
        };
        data.insert(name.clone(), value.clone());
        if canopy_orchestration::validate_inline(data).is_err() {
            return false;
        }
    }
    true
}

pub(super) fn candidates(db: &Store, ordered: &[Key]) -> Result<Vec<ReuseV1>> {
    let selected: BTreeSet<_> = ordered.iter().map(|key| key.task).collect();
    let tasks = ordered
        .iter()
        .map(|&key| db.task(key))
        .collect::<Result<Vec<_>>>()?;
    let mut consumers = BTreeMap::new();
    for task in &tasks {
        for source in task.prerequisites().difference(&selected) {
            consumers.entry(*source).or_insert_with(Vec::new).push(task);
        }
    }

    let mut available = Vec::new();
    for (source, users) in consumers {
        let Some(attempt) = db.latest_success(source)? else {
            continue;
        };
        if db.is_stale(attempt)? {
            continue;
        }
        let result = db.outcome(attempt)?.context("Missing successful result")?;
        let key = db.attempt(attempt)?.key;
        let producer = db.task(key)?;
        if users.iter().all(|task| {
            // Production runners cannot resume a prior conversation.
            task.target != Target::Continue(source)
                && canopy_orchestration::validate_template(task).is_ok()
                && inputs_fit(task, source, &result, &mut BTreeMap::new())
                // Dispatch verifies the live digest under the workspace reservation.
                && (task.workspace != Some(source)
                    || (!task.cwd.is_empty()
                        && task.cwd == producer.cwd
                        && result.artifacts.iter().any(|a| workspace_revision(a))))
        }) {
            available.push(ReuseV1 {
                source: source.try_into()?,
                revision: key.revision.try_into()?,
                attempt: attempt.try_into()?,
            });
        }
    }
    Ok(available)
}

pub(super) fn apply(db: &Store, selection: &mut Selection, pins: Vec<ReuseV1>) -> Result<()> {
    let mut reuse = BTreeMap::new();
    if !pins.is_empty() {
        let mut available: BTreeMap<_, _> = candidates(db, &selection.ordered)?
            .into_iter()
            .map(|pin| (pin.source, (pin.revision, pin.attempt)))
            .collect();
        for pin in pins {
            ensure!(
                available.remove(&pin.source) == Some((pin.revision, pin.attempt)),
                "Invalid or duplicate result for task #{}. Reopen the preview.",
                pin.source
            );
            reuse.insert(Id::from(pin.source), Id::from(pin.attempt));
        }
    }
    if reuse.len() > 1 {
        for &key in &selection.ordered {
            let task = db.task(key)?;
            let mut data = BTreeMap::new();
            for source in task
                .inputs
                .values()
                .map(|i| i.source)
                .collect::<BTreeSet<_>>()
            {
                if let Some(&id) = reuse.get(&source) {
                    let result = db.outcome(id)?.context("Missing result")?;
                    ensure!(
                        inputs_fit(&task, source, &result, &mut data),
                        "Combined inputs cannot be transferred"
                    );
                }
            }
        }
    }
    selection.reuse = reuse;
    Ok(())
}

#[cfg(test)]
mod tests;
