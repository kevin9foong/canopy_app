use anyhow::Result;
use canopy_scheduler::*;

#[test]
fn late_completion_does_not_free_an_earlier_slot_or_session() -> Result<()> {
    let mut s = Store::open(":memory:")?;
    let mut t = Task::new("A", "work");
    t.target = Target::Existing("shared".into());
    let a = s.create(t.clone())?;
    let b = s.create(t)?;
    let c = s.create(Task::new("C", "work"))?;
    let first = s.start_selected(Selection::new(vec![a, c]))?;
    let second = s.start_selected(Selection::new(vec![b]))?;
    let preview = s.plan(second, 15)?.ready.remove(0);
    let (id, _) = s.claim_next(first, 10)?.unwrap();
    assert!(s.begin_send(id, 10)?);
    s.acknowledge(id, "test", 10)?;
    s.finish(id, Outcome::success(20, "ok"))?;
    assert_eq!(s.plan(first, 15)?.blocked[&c.task], Block::Capacity);
    assert_eq!(
        s.plan(second, 15)?.blocked[&b.task],
        Block::Busy("shared".into())
    );
    assert!(s.record_attempt(preview).is_err());
    assert!(s.claim_next(second, 15)?.is_none());
    assert!(s.claim_next(first, 15)?.is_none());
    assert!(s.claim_next(first, 20)?.is_some());
    assert!(s.claim_next(second, 20)?.is_some());
    Ok(())
}

#[test]
fn failed_prerequisite_only_blocks_its_branch() -> Result<()> {
    let mut s = Store::open(":memory:")?;
    let a = s.create(Task::new("A", "work"))?;
    let mut t = Task::new("B", "work");
    t.dependencies.push(a.task);
    let b = s.create(t)?;
    let c = s.create(Task::new("C", "work"))?;
    let run = s.start_selected(Selection::new(vec![b, a, c]))?;
    let (id, _) = s.claim_next(run, 1)?.unwrap();
    let mut outcome = Outcome::success(2, "invalid");
    outcome.status = Status::Failed;
    assert!(s.begin_send(id, 1)?);
    s.acknowledge(id, "test", 1)?;
    s.finish(id, outcome)?;
    let plan = s.plan(run, 3)?;
    assert_eq!(plan.blocked[&b.task], Block::Failed(a.task));
    assert_eq!(plan.ready[0].key, c);
    Ok(())
}
