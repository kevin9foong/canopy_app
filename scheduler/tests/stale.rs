use anyhow::Result;
use canopy_scheduler::*;

fn succeed(s: &mut Store, id: Id, now: i64) -> Result<()> {
    assert!(s.begin_send(id, now)?);
    s.acknowledge(id, &format!("test-{id}"), now)?;
    s.finish(id, Outcome::success(now, "checked"))
}

#[test]
fn newer_success_marks_consumers_stale_without_rewriting_or_rerunning() -> Result<()> {
    let mut s = Store::open(":memory:")?;
    let a = s.create(Task::new("a", "draft"))?;
    let mut t = Task::new("b", "critique");
    t.dependencies.push(a.task);
    let b = s.create(t)?;
    let mut t = Task::new("c", "apply");
    t.dependencies.push(b.task);
    let c = s.create(t)?;
    let run = s.start_selected(Selection::new(vec![a, b, c]))?;
    let (first, _) = s.claim_next(run, 1)?.unwrap();
    succeed(&mut s, first, 2)?;
    let (consumer, _) = s.claim_next(run, 3)?.unwrap();
    succeed(&mut s, consumer, 4)?;
    assert!(!s.is_stale(consumer)?);
    let old = s.outcome(consumer)?;
    let fresh = s.start_selected(Selection::new(vec![a]))?;
    let (new, _) = s.claim_next(fresh, 5)?.unwrap();
    succeed(&mut s, new, 6)?;
    assert!(s.is_stale(consumer)?);
    assert_eq!(s.plan(run, 7)?.blocked[&c.task], Block::Stale);
    assert!(s.claim_next(run, 7)?.is_none());
    assert_eq!(s.outcome(consumer)?, old);
    Ok(())
}

#[test]
fn nested_writers_remain_exclusive_through_uncertain_send() -> Result<()> {
    let mut s = Store::open(":memory:")?;
    let a = s.create(Task::new("A", "first"))?;
    let b = s.create(Task::new("B", "second"))?;
    let mut selected = Selection::new(vec![a, b]);
    selected.concurrency = 2;
    let run = s.start_selected(selected)?;
    let (id, _) = s.claim_next(run, 1)?.unwrap();
    let (other, _) = s.claim_next(run, 2)?.unwrap();
    assert!(s.reserve_workspace(id, "repo")?);
    assert!(s.begin_send(id, 3)?);
    assert!(!s.reserve_workspace(other, "repo/nested")?);
    s.acknowledge(id, "first", 4)?;
    assert!(!s.reserve_workspace(other, "repo")?);
    s.finish(id, Outcome::success(5, "ok"))?;
    assert!(s.reserve_workspace(other, "repo")?);
    Ok(())
}

#[test]
fn stale_grandparent_retires_unsent_descendant() -> Result<()> {
    let mut s = Store::open(":memory:")?;
    let a = s.create(Task::new("a", "original"))?;
    let mut t = Task::new("b", "middle");
    t.dependencies.push(a.task);
    let b = s.create(t)?;
    let mut t = Task::new("c", "dependent");
    t.dependencies.push(b.task);
    let c = s.create(t)?;
    let run = s.start_selected(Selection::new(vec![a, b, c]))?;
    for n in [1, 3] {
        let (id, _) = s.claim_next(run, n)?.unwrap();
        succeed(&mut s, id, n + 1)?;
    }
    let (last, _) = s.claim_next(run, 5)?.unwrap();
    s.edit(a, Task::new("a", "changed"))?;
    assert!(!s.begin_send(last, 6)?);
    assert!(s.pending()?.is_empty());
    Ok(())
}
