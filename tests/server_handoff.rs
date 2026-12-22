#[path = "../src/handoff.rs"]
mod handoff;
#[path = "../src/provider.rs"]
mod provider;

use serde_json::Value;
use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};

#[test]
#[ignore = "requires installed Codex, invoked by verify.mjs with CANOPY_CODEX_EXE"]
fn two_offline_threads() {
    let mut server = Command::new("node")
        .args(["tests/provider-server.mjs", "--handoff"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    // Deliberately split JSON and UTF-8 at transport boundaries.
    let mut lines = BufReader::with_capacity(3, server.stdout.take().unwrap()).lines();
    let envelope: Value = serde_json::from_str(&lines.next().unwrap().unwrap()).unwrap();
    let mut gate = handoff::Handoff::new(
        envelope["binding"].clone(),
        envelope["destination"].as_str().unwrap().to_owned(),
    )
    .unwrap();
    let events = envelope["events"].as_array().unwrap();
    for event in events {
        gate.ingest(event.clone());
    }
    let request = gate.take().expect("missing correlated handoff");
    for event in events.iter().rev() {
        gate.ingest(event.clone());
        assert!(gate.take().is_none(), "duplicate dispatch");
    }
    writeln!(server.stdin.take().unwrap(), "{request}").unwrap();
    let summary: Value = serde_json::from_str(&lines.next().unwrap().unwrap()).unwrap();
    assert!(server.wait().unwrap().success());
    assert_eq!(summary["distinctThreads"], true);
    assert_eq!(summary["deliveries"], 1);
    println!("Offline handoff {summary}");
}

#[test]
#[ignore = "requires installed Codex, invoked by verify.mjs with CANOPY_CODEX_EXE"]
fn scheduled_offline_handoff() -> anyhow::Result<()> {
    use canopy_orchestration::{Capabilities, Command as AdapterCommand, Dispatcher};
    use canopy_scheduler::*;

    let mut server = Command::new("node")
        .args(["tests/provider-server.mjs", "--handoff", "--scheduled"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let mut lines = BufReader::with_capacity(3, server.stdout.take().unwrap()).lines();
    let envelope: Value = serde_json::from_str(&lines.next().unwrap()?)?;
    let destination = envelope["destination"].as_str().unwrap().to_owned();
    let mut gate = handoff::Handoff::new(envelope["binding"].clone(), destination.clone()).unwrap();
    for event in envelope["events"].as_array().unwrap() {
        gate.ingest(event.clone());
    }
    let request = gate.take().expect("missing correlated handoff");
    let mut task = Task::new(
        "Offline handoff",
        request["input"][0]["text"].as_str().unwrap(),
    );
    task.provider = "codex".into();
    task.target = Target::Existing(destination.clone());
    let mut store = Store::open(":memory:")?;
    let key = store.create(task)?;
    let run = store.start_selected(Selection::new(vec![key]))?;
    let (id, attempt) = store.claim_next(run, 1)?.expect("selected task ready");
    assert_eq!(attempt.key, key);
    assert_eq!(attempt.session.as_ref(), Some(&destination));

    let mut router = Dispatcher::default();
    router.bind(
        "codex",
        &destination,
        &destination,
        Capabilities {
            send: true,
            observe: true,
            correlate: true,
            capture: true,
            resume: false,
            goal: false,
        },
    )?;
    let mut receipt = String::new();
    let mut observations = Vec::new();
    let sent = router.send(&mut store, id, 2, |command| {
        let AdapterCommand::Codex { method, params } = command else {
            panic!("expected Codex command");
        };
        assert_eq!(method, "turn/start");
        assert_eq!(params, request);
        writeln!(server.stdin.take().unwrap(), "{params}")?;
        let summary: Value = serde_json::from_str(&lines.next().unwrap()?)?;
        assert_eq!(summary["distinctThreads"], true);
        assert_eq!(summary["deliveries"], 1);
        assert_eq!(summary["resumed"], true);
        for message in summary["observations"].as_array().unwrap() {
            observations.push(serde_json::json!({"attempt":id.to_string(),"message":message}));
        }
        receipt = summary["turnId"].as_str().unwrap().to_owned();
        assert!(!receipt.trim().is_empty());
        Ok(receipt.clone())
    })?;
    assert!(server.wait()?.success());
    assert!(sent);
    assert!(!router.send(&mut store, id, 3, |_| panic!("duplicate dispatch"))?);
    assert_eq!(
        store.dispatch(id)?,
        Dispatch::Acknowledged(format!(
            "codex:{}:{destination}:{receipt}",
            destination.len()
        ))
    );
    assert!(store.claim_next(run, 4)?.is_none());
    use canopy_orchestration::{complete_managed, Completion, Stream};
    let stream = Stream {
        session: &destination,
        turn: &receipt,
        events: &observations,
        sealed: true,
        goal_request: None,
    };
    assert_eq!(
        complete_managed(&mut store, id, &stream, 5, &[])?,
        Completion::Recorded(Status::Succeeded)
    );
    assert_eq!(store.outcome(id)?.unwrap().outputs["output"], "CANOPY_ACK");
    println!("Scheduled offline handoff delivered once and acknowledged by turn ID");
    Ok(())
}
