use super::*;
use canopy_scheduler::{Input, Outcome, Status, Task};

fn pair() -> Result<(Store, Key, Key)> {
    let mut db = Store::open(":memory:")?;
    let a = db.create(Task::new("A", "Draft"))?;
    let mut review = Task::new("B", "Review");
    review.dependencies.push(a.task);
    let b = db.create(review)?;
    db.replace_queue(0, vec![b])?;
    Ok((db, a, b))
}

fn finish(db: &mut Store, key: Key, status: Status) -> Result<i64> {
    let mut result = Outcome::success(2, "draft");
    result.status = status;
    result.outputs.insert("stderr".into(), String::new());
    record(db, key, result)
}

fn record(db: &mut Store, key: Key, result: Outcome) -> Result<i64> {
    let run = db.start_selected(Selection::new(vec![key]))?;
    let (id, _) = db.claim_next(run, 1)?.unwrap();
    assert!(db.begin_send(id, 1)?);
    db.acknowledge(id, &format!("test-{id}"), 1)?;
    db.finish(id, result)?;
    Ok(id)
}

#[test]
fn latest_success_after_failure_requires_explicit_pin() -> Result<()> {
    let (mut db, a, b) = pair()?;
    finish(&mut db, a, Status::Succeeded)?;
    let latest = finish(&mut db, a, Status::Succeeded)?;
    finish(&mut db, a, Status::Failed)?;
    let history = db.attempt_ids(a.task)?;
    let pins = candidates(&db, &[b])?;
    assert_eq!(pins.len(), 1);
    assert_eq!(i64::from(pins[0].source), a.task);
    assert_eq!(i64::from(pins[0].attempt), latest);
    assert!(candidates(&db, &[a, b])?.is_empty());

    let mut selection = Selection::new(vec![b]);
    apply(&db, &mut selection, vec![])?;
    assert!(selection.reuse.is_empty());
    let blocked = db.start_selected(selection.clone())?;
    assert!(db.claim_next(blocked, 3)?.is_none());

    apply(&db, &mut selection, pins)?;
    let run = db.start_queue(1, selection)?;
    assert_eq!(db.selection(run)?.reuse[&a.task], latest);
    assert!(!db.authorized(run, a)?);
    assert_eq!(db.claim_next(run, 4)?.unwrap().1.key, b);
    assert_eq!(db.attempt_ids(a.task)?, history);
    Ok(())
}

#[test]
fn duplicate_and_superseded_pins_preserve_reviewed_queue() -> Result<()> {
    let (mut db, a, b) = pair()?;
    finish(&mut db, a, Status::Succeeded)?;
    let mut duplicate = candidates(&db, &[b])?;
    duplicate.extend(candidates(&db, &[b])?);
    let mut selection = Selection::new(vec![b]);
    assert!(apply(&db, &mut selection.clone(), duplicate).is_err());
    let mut wrong = candidates(&db, &[b])?;
    wrong[0].revision += 1;
    assert!(apply(&db, &mut selection.clone(), wrong).is_err());
    let preview = candidates(&db, &[b])?;
    apply(&db, &mut selection, candidates(&db, &[b])?)?;
    finish(&mut db, a, Status::Succeeded)?;
    assert!(apply(&db, &mut Selection::new(vec![b]), preview).is_err());
    assert!(db.start_queue(1, selection).is_err());
    assert_eq!(db.queue()?, (1, vec![b]));
    assert!(db.attempt_ids(b.task)?.is_empty());
    Ok(())
}

#[test]
fn one_attempt_must_supply_every_consumers_named_outputs() -> Result<()> {
    let (mut db, a, _) = pair()?;
    finish(&mut db, a, Status::Succeeded)?;
    let mut consumer = |output: &str| {
        let mut task = Task::new(output, "Review {{draft}}");
        task.provider = "codex".into();
        task.inputs.insert(
            "draft".into(),
            Input {
                source: a.task,
                output: output.into(),
            },
        );
        db.create(task)
    };
    let valid = consumer("output")?;
    let missing = consumer("summary")?;
    let empty = consumer("stderr")?;
    assert!(candidates(&db, &[empty])?.is_empty());
    let mut invalid = db.task(valid)?;
    invalid.instruction = "Review {{typo}}".into();
    let typo = db.create(invalid)?;
    assert!(candidates(&db, &[typo])?.is_empty());
    for ordered in [[valid, missing], [missing, valid]] {
        let pins = candidates(&db, &[valid])?;
        assert_eq!(pins.len(), 1);
        assert!(candidates(&db, &ordered)?.is_empty());
        assert!(apply(&db, &mut Selection::new(ordered.to_vec()), pins).is_err());
    }
    let mut selection = Selection::new(vec![valid]);
    apply(&db, &mut selection, candidates(&db, &[valid])?)?;
    let pin = selection.reuse[&a.task];
    let run = db.start_selected(selection)?;
    let (id, _) = db.claim_next(run, 3)?.unwrap();
    let transfer = canopy_orchestration::preview(&db, id)?;
    assert_eq!(transfer.sources["draft"], pin);
    assert!(transfer.instruction.ends_with(r#"{"draft":"draft"}"#));
    assert_eq!(db.attempt_ids(a.task)?, vec![pin]);
    Ok(())
}

#[test]
fn combined_pins_must_fit_before_start() -> Result<()> {
    let mut db = Store::open(":memory:")?;
    let mut review = Task::new("Review", "Review both");
    review.provider = "codex".into();
    for name in ["left", "right"] {
        let key = db.create(Task::new(name, "Draft"))?;
        record(&mut db, key, Outcome::success(2, &"x".repeat(8192)))?;
        review.inputs.insert(
            name.into(),
            Input {
                source: key.task,
                output: "output".into(),
            },
        );
    }
    let b = db.create(review)?;
    db.replace_queue(0, vec![b])?;
    let pins = candidates(&db, &[b])?;
    assert_eq!(pins.len(), 2);
    let mut selection = Selection::new(vec![b]);
    assert!(apply(&db, &mut selection, pins).is_err());
    assert!(selection.reuse.is_empty());
    assert_eq!(db.queue()?, (1, vec![b]));
    Ok(())
}

#[test]
fn workspace_requires_matching_directory_and_revision_artifact() -> Result<()> {
    let mut db = Store::open(":memory:")?;
    let mut task = Task::new("Source", "Draft");
    task.cwd = "workspace".into();
    let a = db.create(task.clone())?;
    task.workspace = Some(a.task);
    let same = db.create(task.clone())?;
    task.cwd = "other".into();
    let other = db.create(task)?;
    finish(&mut db, a, Status::Succeeded)?;
    assert!(candidates(&db, &[same])?.is_empty());
    let mut result = Outcome::success(2, "draft");
    result.artifacts.push(format!("sha256:{}", "a".repeat(64)));
    record(&mut db, a, result)?;
    assert_eq!(candidates(&db, &[same])?.len(), 1);
    assert!(candidates(&db, &[same, other])?.is_empty());
    Ok(())
}
