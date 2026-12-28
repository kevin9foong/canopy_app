//! Offline provider soak. Run explicitly with --overnight or rehearse with --smoke.
use anyhow::{bail, ensure, Context, Result};
use canopy_orchestration::*;
use canopy_scheduler::*;
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    fs,
    io::{self, Write},
    path::Path,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

#[cfg(windows)]
#[path = "soak/resource.rs"]
mod resource;

const PERIOD: Duration = Duration::from_secs(60);
const REQUIRED: Duration = Duration::from_secs(12 * 3600);

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Totals {
    cycles: u32,
    dispatches: u32,
    successes: u32,
    approvals: u32,
    throttles: u32,
    independent: u32,
    handoffs: u32,
    reopens: u32,
    replay_blocks: u32,
    unselected_checks: u32,
    unauthorized: u32,
    duplicates: u32,
    max_gap_ms: u128,
}

fn now() -> Result<i64> {
    Ok(SystemTime::now()
        .duration_since(UNIX_EPOCH)?
        .as_millis()
        .try_into()?)
}

fn task(text: &str) -> Task {
    let mut t = Task::new(text, text);
    t.provider = "claude".into();
    t
}

struct Turn {
    id: Id,
    session: String,
    token: String,
}

impl Turn {
    fn send(
        store: &mut Store,
        router: &mut Dispatcher,
        run: Id,
        key: Key,
        source: Option<(Id, &str)>,
        totals: &mut Totals,
    ) -> Result<Self> {
        let (id, attempt) = store
            .claim_next(run, now()?)?
            .context("expected ready task")?;
        if !store.authorized(run, attempt.key)? {
            totals.unauthorized += 1;
            bail!("unauthorized claim");
        }
        ensure!(attempt.key == key, "unexpected dispatch order");
        let session = Uuid::new_v4().to_string();
        let token = Uuid::new_v4().to_string();
        router.bind(
            "claude",
            attempt.session.as_deref().context("session")?,
            &session,
            Capabilities {
                send: true,
                observe: true,
                capture: true,
                correlate: true,
                ..Default::default()
            },
        )?;
        let transfer = preview(store, id)?;
        if let Some((parent, output)) = source {
            ensure!(transfer.sources.get("prior") == Some(&parent));
            // A request for the next task can follow the input JSON.
            let payload = transfer
                .instruction
                .lines()
                .find(|line| line.starts_with('{'))
                .context("missing input JSON")?;
            ensure!(serde_json::from_str::<Value>(payload)? == json!({"prior": output}));
        }
        ensure!(router.send_preview(store, id, now()?, &transfer, |cmd| {
            let Command::Claude { stdin, .. } = cmd else {
                bail!("wrong adapter")
            };
            let request: Value = serde_json::from_str(&stdin)?;
            ensure!(
                request["session_id"] == session
                    && request["message"]["content"] == transfer.instruction
            );
            totals.dispatches += 1;
            Ok(token.clone())
        })?);
        if source.is_some() {
            totals.handoffs += 1;
        }
        Ok(Self { id, session, token })
    }

    fn observe(&self, store: &mut Store, events: &[Value], sealed: bool) -> Result<Completion> {
        let stream = Stream {
            session: &self.session,
            turn: &self.token,
            goal_request: None,
            events,
            sealed,
        };
        complete_managed(store, self.id, &stream, now()?, &[])
    }

    fn finish(&self, store: &mut Store, output: &str, totals: &mut Totals) -> Result<()> {
        let event = json!({"attempt":self.id.to_string(),"message":{
            "type":"result","session_id":self.session,"uuid":self.token,"subtype":"success",
            "is_error":false,"stop_reason":"end_turn","result":output
        }});
        let mut stale = event.clone();
        stale["message"]["uuid"] = json!("wrong-turn");
        stale["message"]["result"] = json!("stale");
        ensure!(self.observe(store, &[stale], true)? == Completion::Hold(Verdict::Review));
        ensure!(store.outcome(self.id)?.is_none());
        ensure!(
            self.observe(store, &[event.clone(), event], true)?
                == Completion::Recorded(Status::Succeeded)
        );
        let result = store.outcome(self.id)?.context("missing output")?;
        ensure!(result.outputs.get("output").map(String::as_str) == Some(output));
        ensure!(result.provider_turn.as_ref() == Some(&self.token));
        totals.successes += 1;
        Ok(())
    }
}

fn cycle(db: &Path, totals: &mut Totals, wait: Duration) -> Result<()> {
    let started = Instant::now();
    let mut store = Store::open(db)?;
    let first = store.create(task("Recommend"))?;
    let mut review = task("Review {{prior}}");
    review.inputs.insert(
        "prior".into(),
        Input {
            source: first.task,
            output: "output".into(),
        },
    );
    let second = store.create(review)?;
    let independent = store.create(task("Independent"))?;
    let mut excluded = task("Never selected");
    excluded.dependencies.push(second.task);
    let omitted = store.create(excluded)?;
    let mut selection = Selection::new(vec![first, second, independent]);
    selection.concurrency = 2;
    let run = store.start_selected(selection.clone())?;
    ensure!(!store.authorized(run, omitted)?);

    let mut router = Dispatcher::default();
    let a = Turn::send(&mut store, &mut router, run, first, None, totals)?;
    let (message, expected) = if totals.cycles & 1 == 0 {
        (
            json!({"type":"control_request","session_id":a.session,"request":{"subtype":"can_use_tool","tool_name":"Read"}}),
            Verdict::Approval,
        )
    } else {
        (
            json!({"type":"rate_limit_event","session_id":a.session,"rate_limit_info":{"status":"rejected"}}),
            Verdict::Throttled,
        )
    };
    let hold = [json!({"attempt":a.id.to_string(),"message":message})];
    ensure!(a.observe(&mut store, &hold, false)? == Completion::Hold(expected.clone()));
    if expected == Verdict::Approval {
        totals.approvals += 1;
    } else {
        totals.throttles += 1;
    }
    let other = Turn::send(&mut store, &mut router, run, independent, None, totals)?;
    other.finish(&mut store, "unrelated", totals)?;
    ensure!(store.outcome(a.id)?.is_none() && store.claim_next(run, now()?)?.is_none());
    totals.independent += 1;
    std::thread::sleep(wait.saturating_sub(started.elapsed()));
    drop(router);
    drop(store);

    let mut store = Store::open(db)?;
    let mut router = Dispatcher::default();
    ensure!(store.selection(run)? == selection);
    let pending = store.pending()?;
    ensure!(pending.len() == 1 && pending[0].0 == a.id);
    ensure!(a.observe(&mut store, &hold, false)? == Completion::Hold(expected));
    ensure!(store.claim_next(run, now()?)?.is_none());
    if router.send(&mut store, a.id, now()?, |_| {
        totals.duplicates += 1;
        bail!("replayed transport")
    })? {
        bail!("replayed dispatch");
    }
    totals.replay_blocks += 1;
    totals.reopens += 1;

    // A simulated user response or end of throttling resumes the original turn.
    let output = format!("run {run}\nrecommendation");
    a.finish(&mut store, &output, totals)?;
    let b = Turn::send(
        &mut store,
        &mut router,
        run,
        second,
        Some((a.id, &output)),
        totals,
    )?;
    b.finish(&mut store, "reviewed", totals)?;
    drop(store);

    let mut store = Store::open(db)?;
    ensure!(store.pending()?.is_empty() && store.claim_next(run, now()?)?.is_none());
    ensure!(store.attempt(b.id)?.resolved_inputs.get("prior") == Some(&a.id));
    for (key, turn) in [(first, a), (second, b), (independent, other)] {
        let ids = store.attempt_ids(key.task)?;
        if ids.len() > 1 {
            totals.duplicates += 1;
        }
        ensure!(ids == [turn.id]);
        ensure!(store.outcome(turn.id)?.context("lost result")?.status == Status::Succeeded);
    }
    if store.authorized(run, omitted)? || !store.attempt_ids(omitted.task)?.is_empty() {
        totals.unauthorized += 1;
        bail!("unselected task was authorized or attempted");
    }
    totals.unselected_checks += 1;
    totals.reopens += 1;
    Ok(())
}

fn emit(value: Value) -> Result<()> {
    let mut out = io::stdout().lock();
    writeln!(out, "{value}")?;
    out.flush()?;
    Ok(())
}

fn main() -> Result<()> {
    let overnight = match std::env::args().skip(1).collect::<Vec<_>>().as_slice() {
        [mode] if mode == "--overnight" => true,
        [mode] if mode == "--smoke" => false,
        _ => bail!("specify --overnight or --smoke"),
    };
    let root = std::env::temp_dir().join(format!("canopy-soak-{}", Uuid::new_v4()));
    fs::create_dir(&root)?;
    let mut totals = Totals::default();
    let wall = SystemTime::now();
    let start = Instant::now();
    // Rehearsal exercises the same Windows counters once. During a full run
    // sample independently of the dispatcher and stop before the result row.
    #[cfg(windows)]
    let (stop, sampler) = {
        let (stop, done) = std::sync::mpsc::channel::<()>();
        let handle = std::thread::spawn(move || -> Result<()> {
            loop {
                let mut row = resource::sample();
                row["utcMs"] = json!(now()?);
                emit(row)?;
                if !overnight
                    || !matches!(
                        done.recv_timeout(Duration::from_secs(55)),
                        Err(std::sync::mpsc::RecvTimeoutError::Timeout)
                    )
                {
                    return Ok(());
                }
            }
        });
        (stop, handle)
    };
    let result = (|| -> Result<()> {
        let mut last = (Duration::ZERO, Duration::ZERO);
        loop {
            cycle(
                &root.join("board.sqlite"),
                &mut totals,
                if overnight { PERIOD } else { Duration::ZERO },
            )?;
            let elapsed = start.elapsed();
            let real = wall.elapsed()?;
            let gap =
                (elapsed - last.0).max(real.checked_sub(last.1).context("wall clock reversed")?);
            totals.max_gap_ms = totals.max_gap_ms.max(gap.as_millis());
            ensure!(gap <= PERIOD * 2, "cycle gap exceeded 120 seconds");
            last = (elapsed, real);
            totals.cycles += 1;
            let mut line = serde_json::to_value(&totals)?;
            line["kind"] = json!("cycle");
            line["cycle"] = json!(totals.cycles);
            line["elapsedMs"] = json!(elapsed.as_millis());
            line["wallMs"] = json!(real.as_millis());
            emit(line)?;
            if !overnight && totals.cycles == 3
                || overnight && totals.cycles >= 720 && elapsed >= REQUIRED && real >= REQUIRED
            {
                break;
            }
        }
        ensure!(totals.dispatches == totals.cycles * 3 && totals.successes == totals.dispatches);
        Ok(())
    })();
    #[cfg(windows)]
    let result = {
        drop(stop);
        result.and(
            sampler
                .join()
                .unwrap_or_else(|_| Err(anyhow::anyhow!("sampler thread failed"))),
        )
    };
    let result = result.and(fs::remove_dir_all(root).context("clean temporary profile"));
    let mut line = serde_json::to_value(&totals)?;
    line["kind"] = json!("result");
    line["overnight"] = json!(overnight);
    line["passed"] = json!(overnight && result.is_ok());
    line["elapsedMs"] = json!(start.elapsed().as_millis());
    line["wallMs"] = json!(wall.elapsed().unwrap_or_default().as_millis());
    if let Err(error) = &result {
        line["error"] = json!(format!("{error:#}"));
    }
    emit(line)?;
    result
}
