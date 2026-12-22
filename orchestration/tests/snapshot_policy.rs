use anyhow::Result;
use canopy_orchestration::*;
use canopy_scheduler::*;
use std::{fs, path::PathBuf, sync::atomic::AtomicBool};

struct DeepWorkspace(PathBuf);

impl Drop for DeepWorkspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn checked_shell(project: &str, select_consumer: bool) -> Result<Outcome> {
    let temp = std::env::temp_dir();
    #[cfg(unix)]
    let temp = temp.canonicalize()?;
    let root = temp.join(uuid::Uuid::new_v4().to_string());
    fs::create_dir(&root)?;
    let dir = DeepWorkspace(root);
    // Exceed the snapshot depth limit while keeping Windows paths short.
    let mut leaf = dir.0.clone();
    for _ in 0..34 {
        leaf.push("d");
    }
    fs::create_dir_all(leaf)?;

    let mut db = Store::open(":memory:")?;
    let mut task = Task::new("source", "echo ready");
    task.cwd = dir.0.to_str().unwrap().into();
    task.project = project.into();
    task.checks.push("unit".into());
    let source = db.create(task.clone())?;
    // The same saved consumer exists in both cases. Only selection should matter.
    task.workspace = Some(source.task);
    let consumer = db.create(task)?;
    let mut selected = vec![source];
    if select_consumer {
        selected.push(consumer);
    }
    let run = db.start_selected(Selection::new(selected))?;
    let (id, attempt) = db.claim_next(run, 1)?.unwrap();
    assert_eq!(attempt.key, source);
    let report = Dispatcher::default()
        .run_shell(&mut db, id, 2, &AtomicBool::new(false))?
        .unwrap();
    assert_eq!(report.code, Some(0));
    assert_eq!(
        complete_shell(&mut db, &report, 3, &[])?,
        Completion::Validating
    );
    assert!(db.outcome(id)?.is_none());
    let check = Check {
        attempt: id,
        name: "unit".into(),
        passed: true,
        evidence: "unit passed".into(),
    };
    let completion = complete_shell(&mut db, &report, 4, std::slice::from_ref(&check))?;
    let outcome = db.outcome(id)?.unwrap();
    assert_eq!(completion, Completion::Recorded(outcome.status.clone()));
    assert!(outcome.checks["unit"]);
    assert_eq!(outcome.outputs["stdout"].trim(), "ready");
    assert!(outcome.artifacts.is_empty());
    assert!(db.claim_next(run, 5)?.is_none());
    if !select_consumer && !project.is_empty() {
        // Restoring readability cannot retroactively validate the previous workspace.
        fs::remove_dir_all(dir.0.join("d"))?;
        assert_eq!(
            complete_shell(&mut db, &report, 6, &[check])?,
            Completion::Hold(Verdict::Review)
        );
        assert_eq!(db.outcome(id)?.unwrap(), outcome);
        let mut selection = Selection::new(vec![consumer]);
        selection.reuse.insert(source.task, id);
        let next = db.start_selected(selection)?;
        let (child, _) = db.claim_next(next, 7)?.unwrap();
        assert!(Dispatcher::default()
            .run_shell(&mut db, child, 8, &AtomicBool::new(false))
            .is_err());
        assert_eq!(db.dispatch(child)?, Dispatch::NotSent);
    }
    Ok(outcome)
}

#[test]
fn project_label_alone_does_not_require_a_shell_snapshot() -> Result<()> {
    let plain = checked_shell("", false)?;
    assert_eq!(plain.status, Status::Succeeded);
    let mut labelled = checked_shell("Canopy", false)?;
    assert_eq!(
        labelled.evidence.pop().as_deref(),
        Some("Optional workspace revision unavailable")
    );
    assert_eq!(labelled, plain);
    Ok(())
}

#[test]
fn selected_workspace_consumer_requires_a_snapshot_even_after_checks_pass() -> Result<()> {
    for project in ["", "Canopy"] {
        let outcome = checked_shell(project, true)?;
        assert_eq!(outcome.status, Status::Interrupted);
        assert!(outcome
            .evidence
            .iter()
            .any(|line| line == "Workspace revision unavailable"));
    }
    Ok(())
}
