//! Offline engine coverage only. All times are simulated milliseconds.
use anyhow::Result;
use canopy_orchestration::*;
use canopy_scheduler::*;
use serde_json::{json, Value};

const MINUTE: i64 = 60_000;
const NIGHT: i64 = 12 * 60 * MINUTE;

fn task(text: &str) -> Task {
    let mut task = Task::new(text, text);
    task.provider = "claude".into();
    task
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
        now: i64,
        prior: Option<(Id, &str)>,
    ) -> Result<Self> {
        let (id, attempt) = store.claim_next(run, now)?.expect("ready task");
        assert_eq!(attempt.key, key);
        assert!(store.authorized(run, key)?);
        let session = format!("00000000-0000-4000-8000-{id:012x}");
        let token = format!("turn-{id}");
        router.bind(
            "claude",
            attempt.session.as_deref().unwrap(),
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
        if let Some((parent, output)) = prior {
            assert_eq!(attempt.resolved_inputs.get("prior"), Some(&parent));
            assert_eq!(transfer.sources.get("prior"), Some(&parent));
            let mut lines = transfer.instruction.lines();
            let data = lines.find(|line| line.starts_with('{')).unwrap();
            let data: Value = serde_json::from_str(data)?;
            assert_eq!(data, json!({"prior": output}));
        }
        assert!(router.send_preview(store, id, now, &transfer, |cmd| {
            let Command::Claude { stdin, .. } = cmd else {
                panic!("wrong provider")
            };
            let request: Value = serde_json::from_str(&stdin)?;
            assert_eq!(request["session_id"], session);
            assert_eq!(request["message"]["content"], transfer.instruction);
            Ok(token.clone())
        })?);
        Ok(Self { id, session, token })
    }

    fn observe(
        &self,
        store: &mut Store,
        now: i64,
        message: Value,
        sealed: bool,
    ) -> Result<Completion> {
        let events = [json!({"attempt":self.id.to_string(),"message":message})];
        let stream = Stream {
            session: &self.session,
            turn: &self.token,
            goal_request: None,
            events: &events,
            sealed,
        };
        complete_managed(store, self.id, &stream, now, &[])
    }

    fn finish(&self, store: &mut Store, now: i64, output: &str) -> Result<()> {
        let message = json!({"type":"result","session_id":self.session,"uuid":self.token,
            "subtype":"success","is_error":false,"stop_reason":"end_turn","result":output});
        assert_eq!(
            self.observe(store, now, message, true)?,
            Completion::Recorded(Status::Succeeded)
        );
        let result = store.outcome(self.id)?.unwrap();
        assert_eq!(result.outputs["output"], output);
        assert_eq!(result.provider_turn.as_ref(), Some(&self.token));
        Ok(())
    }
}

#[test]
fn twelve_virtual_hours_of_selected_work() -> Result<()> {
    let mut store = Store::open(":memory:")?;
    let mut now = 0;
    for minute in 0..720 {
        let next = now + MINUTE;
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
        let run = store.start_selected(selection)?;
        assert!(!store.authorized(run, omitted)?);
        let mut router = Dispatcher::default();
        let a = Turn::send(&mut store, &mut router, run, first, now, None)?;
        let (event, verdict) = if minute % 2 == 0 {
            (
                json!({"type":"control_request","session_id":a.session,
                "request":{"subtype":"can_use_tool","tool_name":"Read"}}),
                Verdict::Approval,
            )
        } else {
            (
                json!({"type":"rate_limit_event","session_id":a.session,
                "rate_limit_info":{"status":"rejected"}}),
                Verdict::Throttled,
            )
        };
        assert_eq!(
            a.observe(&mut store, now, event.clone(), false)?,
            Completion::Hold(verdict.clone())
        );
        let other = Turn::send(&mut store, &mut router, run, independent, now, None)?;
        other.finish(&mut store, now, "unrelated")?;
        assert!(store.claim_next(run, now)?.is_none());

        // A fresh dispatcher must respect the accepted turn after the clock advances.
        let mut router = Dispatcher::default();
        assert_eq!(
            a.observe(&mut store, next, event, false)?,
            Completion::Hold(verdict)
        );
        assert!(store.outcome(a.id)?.is_none());
        assert!(store.claim_next(run, next)?.is_none());
        assert!(!router.send(&mut store, a.id, next, |_| panic!("duplicate dispatch"))?);
        let output = format!("minute {minute}\nrecommendation");
        a.finish(&mut store, next, &output)?;
        let b = Turn::send(
            &mut store,
            &mut router,
            run,
            second,
            next,
            Some((a.id, &output)),
        )?;
        b.finish(&mut store, next, "reviewed")?;
        assert!(store.claim_next(run, next)?.is_none());
        assert!(!store.authorized(run, omitted)?);
        assert!(store.attempt_ids(omitted.task)?.is_empty());
        for (key, turn) in [(first, a), (second, b), (independent, other)] {
            assert_eq!(store.attempt_ids(key.task)?, [turn.id]);
        }
        now = next;
    }
    assert_eq!(now, NIGHT);
    assert!(store.pending()?.is_empty());
    Ok(())
}
