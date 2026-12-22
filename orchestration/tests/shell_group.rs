#![cfg(unix)]

use anyhow::{Context, Result};
use canopy_orchestration::{complete_shell, Completion, Dispatcher};
use canopy_scheduler::{Selection, Status, Store, Task};
use std::sync::atomic::AtomicBool;

fn check_exit(command: &str, code: i32, status: Status) -> Result<()> {
    let mut store = Store::open(":memory:")?;
    let mut task = Task::new("group cleanup", command);
    let cwd = std::env::temp_dir().canonicalize()?;
    task.cwd = cwd.to_str().context("non-UTF-8 temp directory")?.into();
    task.timeout_ms = 5000;
    let key = store.create(task)?;
    let run = store.start_selected(Selection::new(vec![key]))?;
    let (id, _) = store.claim_next(run, 1)?.unwrap();
    let execution = Dispatcher::default()
        .run_shell(&mut store, id, 2, &AtomicBool::new(false))?
        .context("shell did not launch")?;
    assert_eq!(execution.code, Some(code));
    assert_eq!(execution.stdout, b"ready");
    assert_eq!(
        complete_shell(&mut store, &execution, 3, &[])?,
        Completion::Recorded(status)
    );
    Ok(())
}

#[test]
fn lone_leader_failure_reaches_the_scheduler_after_cleanup() -> Result<()> {
    check_exit("printf ready; exit 23", 23, Status::Failed)
}

#[test]
fn successful_leader_exit_closes_same_group_descendant_pipes() -> Result<()> {
    // The background subshell inherits stdout. Cleanup gives us EOF immediately.
    // If skipped, the subshell prints a sentinel and exits on its own.
    check_exit(
        "(sleep 1; printf leaked) & kill -0 $! || exit 1; printf ready; exit 0",
        0,
        Status::Succeeded,
    )
}
