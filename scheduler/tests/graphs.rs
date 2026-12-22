use anyhow::{Context, Result};
use canopy_scheduler::{Id, Input, Key, Outcome, Selection, Store, Target, Task};
use std::collections::BTreeMap;

#[test]
fn generated_dags_match_a_queue_and_completion_model() -> Result<()> {
    for seed in 1..=64 {
        exercise(seed).with_context(|| format!("seed {seed}"))?;
    }
    Ok(())
}

fn exercise(seed: u32) -> Result<()> {
    let mut state = seed;
    let mut pick = |limit: usize| {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        state as usize % limit
    };
    let mut db = Store::open(":memory:")?;
    // Two roots feed a join. A separate branch depends on omitted node 3.
    // Additional edges always point to earlier nodes, including omitted ones.
    let mut parents: Vec<Vec<usize>> = vec![vec![], vec![], vec![0, 1], vec![], vec![3], vec![4]];
    for i in 6..14 {
        parents.push((0..i).filter(|_| pick(4) == 0).collect());
    }
    let mut keys: Vec<Key> = Vec::new();
    let mut order = Vec::new();
    for (i, sources) in parents.iter().enumerate() {
        let mut task = Task::new(&format!("node {i}"), "work");
        for &source in sources {
            let id = keys[source].task;
            if i == 2 || pick(2) == 0 {
                task.inputs.insert(
                    source.to_string(),
                    Input {
                        source: id,
                        output: "output".into(),
                    },
                );
            } else {
                task.dependencies.push(id);
            }
        }
        keys.push(db.create(task)?);
        if i != 3 && (i < 6 || pick(5) != 0) {
            order.insert(pick(order.len() + 1), i);
        }
    }
    let cap = 1 + seed as usize % 4;
    let mut selection = Selection::new(order.iter().map(|&i| keys[i]).collect());
    selection.concurrency = cap as u16;
    let run = db.start_selected(selection)?;
    db.move_card(keys[3].task, -1)?;
    db.create(Task::new("late addition", "work"))?;

    let mut active: Vec<(usize, Id)> = vec![];
    let mut done: BTreeMap<usize, Id> = BTreeMap::new();
    let mut now = 0;
    loop {
        now += 1;
        let expected: Vec<_> = order
            .iter()
            .copied()
            .filter(|i| !done.contains_key(i) && !active.iter().any(|(j, _)| j == i))
            .filter(|&i| parents[i].iter().all(|p| done.contains_key(p)))
            .take(cap - active.len())
            .collect();
        let plan = db.plan(run, now)?;
        let ready: Vec<_> = plan.ready.iter().map(|a| a.key).collect();
        assert_eq!(
            ready,
            expected.iter().map(|&i| keys[i]).collect::<Vec<_>>(),
            "seed {seed}, tick {now}"
        );
        let claim = db.claim_next(run, now)?;
        if let Some(&i) = expected.first() {
            let (attempt, intent) = claim.context("eligible work did not start")?;
            assert_eq!(intent, plan.ready[0], "seed {seed}");
            assert_eq!(intent.run, run);
            assert_eq!(db.attempt(attempt)?, intent);
            if i == 2 {
                assert_eq!(
                    intent.resolved_inputs,
                    BTreeMap::from([("0".into(), done[&0]), ("1".into(), done[&1])])
                );
            }
            assert!(db.begin_send(attempt, now)?);
            db.acknowledge(attempt, &format!("fixture-{attempt}"), now)?;
            active.push((i, attempt));
        } else if !active.is_empty() {
            assert!(claim.is_none(), "seed {seed}");
            let (i, attempt) = active.swap_remove(pick(active.len()));
            db.finish(attempt, Outcome::success(now, "ok"))?;
            done.insert(i, attempt);
        } else {
            assert!(claim.is_none(), "seed {seed}");
            assert!(plan.blocked.contains_key(&keys[4].task), "seed {seed}");
            break;
        }
    }
    // Independent topological pass checks the exact reachable subset.
    let mut reachable = vec![false; keys.len()];
    for (i, sources) in parents.iter().enumerate() {
        reachable[i] = order.contains(&i) && sources.iter().all(|&p| reachable[p]);
        assert_eq!(done.contains_key(&i), reachable[i], "seed {seed}, node {i}");
    }
    Ok(())
}

#[test]
fn every_edge_kind_closes_a_cycle_at_selection() -> Result<()> {
    let mut db = Store::open(":memory:")?;
    let first = db.create(Task::new("first", "work"))?;
    let mut middle = Task::new("middle", "work");
    middle.dependencies.push(first.task);
    let middle = db.create(middle)?;
    let mut last = Task::new("last", "work");
    last.dependencies.push(middle.task);
    let last = db.create(last)?;
    let mut first = first;
    for edge in ["dependency", "input", "workspace", "continue", "self"] {
        let mut task = Task::new("first", "work");
        match edge {
            "dependency" => task.dependencies.push(last.task),
            "input" => {
                task.inputs.insert(
                    "data".into(),
                    Input {
                        source: last.task,
                        output: "output".into(),
                    },
                );
            }
            "workspace" => task.workspace = Some(last.task),
            "continue" => task.target = Target::Continue(last.task),
            _ => task.dependencies.push(first.task),
        }
        first = db.edit(first, task)?;
        assert!(
            db.start_selected(Selection::new(vec![middle, last, first]))
                .is_err(),
            "{edge}"
        );
    }
    first = db.edit(first, Task::new("first", "work"))?;
    db.start_selected(Selection::new(vec![middle, last, first]))?;
    Ok(())
}
