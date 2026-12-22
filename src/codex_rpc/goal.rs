use super::*;

const GET: u64 = 4;

pub(super) struct Goal {
    thread: String,
    objective: Option<String>,
    turn: Option<String>,
    completed: bool,
    pub(super) delivered: bool,
    requested: bool,
}

impl Goal {
    fn new(thread: String) -> Self {
        Self {
            thread,
            objective: None,
            turn: None,
            completed: false,
            delivered: false,
            requested: false,
        }
    }

    fn activate(&mut self, params: &Value) -> Result<()> {
        let objective = params["objective"]
            .as_str()
            .context("Missing goal objective")?;
        ensure!(
            self.objective.is_none()
                && !objective.trim().is_empty()
                && params
                    == &json!({"threadId":self.thread,"objective":objective,
                                      "status":"active","origin":"user"}),
            "Expected one active user goal for the bound thread"
        );
        self.objective = Some(objective.to_owned());
        Ok(())
    }

    fn receipt(&self, goal: &Value) -> Result<()> {
        ensure!(
            goal["threadId"] == self.thread
                && goal["objective"] == self.objective.as_deref().context("Missing objective")?
                && identifier(&goal["status"]).is_ok(),
            "Unexpected Codex goal receipt"
        );
        Ok(())
    }

    pub(super) fn check_binding(&self, event: &Value) -> Result<()> {
        let method = identifier(&event["method"])?;
        let p = &event["params"];
        let scoped = method.starts_with("turn/")
            || method.starts_with("item/")
            || method.starts_with("thread/goal/");
        if scoped {
            ensure!(
                self.objective.is_some() && p["threadId"] == self.thread,
                "Unbound goal event"
            );
        }
        if method.starts_with("item/") || method == "error" {
            ensure!(
                !self.completed
                    && self.turn.is_some()
                    && p["threadId"] == self.thread
                    && p["turnId"].as_str() == self.turn.as_deref(),
                "Unexpected goal item or error"
            );
        }
        if let Some(id) = p.get("turnId") {
            if !id.is_null() || method.starts_with("turn/") {
                ensure!(
                    Some(identifier(id)?) == self.turn.as_deref(),
                    "Unexpected turn ID"
                );
            }
        }
        if self.requested {
            ensure!(
                !scoped && method != "error" && event.get("id").is_none(),
                "Goal evidence changed during read"
            );
        }
        ensure!(
            event.get("error").is_none()
                && event.get("result").is_none()
                && p.get("threadId").is_none_or(|id| *id == self.thread)
                && (event.get("id").is_none()
                    || (method == COMMAND_APPROVAL
                        && self.turn.is_some()
                        && !self.completed
                        && p["turnId"].as_str() == self.turn.as_deref())),
            "Unexpected Codex goal event"
        );
        Ok(())
    }

    fn read_receipt(&self, message: &Value) -> Result<()> {
        ensure!(
            self.requested
                && message.get("method").is_none()
                && message["id"] == GET
                && message.get("error").is_none(),
            "Invalid goal response"
        );
        self.receipt(&message["result"]["goal"])
    }

    // Validate once on arrival, including early notifications buffered by rpc.
    pub(super) fn observe(&mut self, event: &Value) -> Result<()> {
        let method = identifier(&event["method"])?;
        let turn = &event["params"]["turn"];
        if method == "turn/started" {
            ensure!(
                self.objective.is_some()
                    && self.turn.is_none()
                    && turn["status"] == "inProgress"
                    && turn.get("error") == Some(&Value::Null),
                "Unexpected automatic goal turn"
            );
            self.turn = Some(identifier(&turn["id"])?.to_owned());
        }
        self.check_binding(event)?;
        if method == "turn/completed" {
            ensure!(
                !self.completed && Some(identifier(&turn["id"])?) == self.turn.as_deref(),
                "Unexpected goal completion"
            );
            self.completed = true;
        }
        Ok(())
    }
}

impl Client {
    // Server owns the fresh fixture home and its process job for this thread's lifetime.
    pub fn start_goal_thread(&mut self, cwd: &str, cancel: &AtomicBool) -> Result<String> {
        let thread = self.start_thread(cwd, cancel, false)?;
        self.goal = Some(Goal::new(thread.clone()));
        Ok(thread)
    }

    fn buffer_goal(&mut self, message: Value) -> Result<()> {
        ensure!(
            self.pending.len() < MAX_PENDING,
            "Codex event backlog exceeded"
        );
        self.goal
            .as_mut()
            .context("Missing goal thread")?
            .observe(&message)?;
        self.pending.push_back(message);
        Ok(())
    }

    // Do not attribute a queued response or automatic start to a future request.
    fn drain_goal(&mut self, cancel: &AtomicBool) -> Result<()> {
        loop {
            self.remaining(cancel)?;
            let Some(message) = self.server.read(Duration::ZERO)? else {
                return Ok(());
            };
            self.buffer_goal(message)?;
        }
    }

    pub fn send_goal(&mut self, params: Value, cancel: &AtomicBool) -> Result<String> {
        let goal = self.goal.as_mut().context("Missing goal thread")?;
        for event in &self.pending {
            goal.observe(event)?;
        }
        self.drain_goal(cancel)?;
        self.goal
            .as_mut()
            .context("Missing goal thread")?
            .activate(&params)?;
        let start = self.pending.len();
        let result = self.rpc(3, "thread/goal/set", params, cancel)?;
        let goal = self.goal.as_mut().context("Missing goal thread")?;
        goal.receipt(&result["goal"])?;
        ensure!(result["goal"]["status"] == "active", "Goal not activated");
        for event in self.pending.iter().skip(start) {
            goal.observe(event)?;
        }
        loop {
            if let Some(turn) = &self.goal.as_ref().context("Missing goal thread")?.turn {
                self.turn = Some(turn.clone());
                return Ok(turn.clone());
            }
            let message = self.read(cancel)?;
            self.buffer_goal(message)?;
        }
    }

    pub fn read_goal(&mut self, cancel: &AtomicBool) -> Result<Vec<Value>> {
        let goal = self.goal.as_mut().context("Missing goal thread")?;
        ensure!(
            goal.delivered && !goal.requested,
            "Expected one post-turn goal read"
        );
        goal.requested = true;
        self.drain_goal(cancel)?;
        self.remaining(cancel)?;
        self.server.write(
            &json!({"id":GET,"method":"thread/goal/get","params":{"threadId":self.thread}}),
        )?;
        loop {
            let message = self.read(cancel)?;
            if message.get("method").is_none() {
                self.goal
                    .as_ref()
                    .context("Missing goal thread")?
                    .read_receipt(&message)?;
                self.pending.push_back(message);
                break;
            }
            self.buffer_goal(message)?;
        }
        // A second reply or late goal change invalidates the whole exchange.
        self.server.close_input();
        self.deadline = self.deadline.min(Instant::now() + Duration::from_secs(3));
        while let Some(message) = self.server.drain(self.remaining(cancel)?)? {
            self.buffer_goal(message)?;
        }
        self.remaining(cancel)?;
        Ok(self.pending.drain(..).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn params() -> Value {
        json!({"threadId":"s","objective":"Test","status":"active","origin":"user"})
    }

    fn start() -> Value {
        json!({"method":"turn/started","params":{"threadId":"s","turn":{"id":"t","status":"inProgress","error":null}}})
    }

    #[test]
    fn only_new_non_ephemeral_fixture_threads_can_activate_once() {
        let mut result = json!({"thread":{"id":"s","ephemeral":false,"turns":[]},"modelProvider":"fixture",
            "approvalPolicy":"on-request","sandbox":{"type":"readOnly","networkAccess":false}});
        let mut goal = Goal::new(thread_id(&result, false).unwrap());
        assert!(thread_id(&result, true).is_err());
        result["thread"]["turns"] = json!([{}]);
        assert!(thread_id(&result, false).is_err());
        for (key, value) in [
            ("threadId", "other"),
            ("origin", "agent"),
            ("objective", " "),
            ("status", "paused"),
            ("extra", "override"),
        ] {
            let mut invalid = params();
            invalid[key] = json!(value);
            assert!(goal.activate(&invalid).is_err());
        }
        goal.activate(&params()).unwrap();
        assert!(goal.activate(&params()).is_err());
    }

    #[test]
    fn activation_correlates_one_turn_on_either_side_of_receipt() {
        for early in [true, false] {
            let mut goal = Goal::new("s".into());
            assert!(goal.observe(&start()).is_err());
            goal.activate(&params()).unwrap();
            if early {
                goal.observe(&start()).unwrap();
            }
            goal.receipt(&params()).unwrap();
            if !early {
                goal.observe(&start()).unwrap();
            }
            assert!(goal.observe(&start()).is_err());
            let mut item =
                json!({"method":"item/completed","params":{"threadId":"s","turnId":"t"}});
            goal.observe(&item).unwrap();
            item["params"]["turnId"] = Value::Null;
            assert!(goal.observe(&item).is_err());
            let mut done =
                json!({"method":"turn/completed","params":{"threadId":"s","turn":{"id":"other"}}});
            assert!(goal.observe(&done).is_err());
            done["params"]["turn"]["id"] = json!("t");
            goal.observe(&done).unwrap();
            assert!(goal.observe(&done).is_err());
        }
    }

    #[test]
    fn post_turn_read_rejects_stale_and_conflicting_evidence() {
        let mut goal = Goal::new("s".into());
        goal.activate(&params()).unwrap();
        goal.observe(&start()).unwrap();
        goal.observe(
            &json!({"method":"turn/completed","params":{"threadId":"s","turn":{"id":"t"}}}),
        )
        .unwrap();
        let mut reply = json!({"id":4,"result":{"goal":params()}});
        assert!(goal.read_receipt(&reply).is_err());
        goal.requested = true;
        goal.read_receipt(&reply).unwrap();
        assert!(goal.observe(&reply).is_err());
        for method in [
            "thread/goal/updated",
            "thread/goal/cleared",
            "turn/started",
            "error",
            "item/completed",
        ] {
            assert!(goal
                .observe(&json!({"method":method,"params":{"threadId":"s","turnId":"t"}}))
                .is_err());
        }
        assert!(goal.observe(&json!({"method":"unknown","id":4})).is_err());
        reply["id"] = json!(3);
        assert!(goal.read_receipt(&reply).is_err());
        reply["id"] = json!(4);
        reply["result"]["goal"]["objective"] = json!("other");
        assert!(goal.read_receipt(&reply).is_err());
    }
}
