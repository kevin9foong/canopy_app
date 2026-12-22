//! One thread on a private, disposable fixture App Server. Never include
//! server messages in diagnostics, since they can contain prompt content.
use crate::codex_process::Server;
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

const MAX_PENDING: usize = 128;
const COMMAND_APPROVAL: &str = "item/commandExecution/requestApproval";
mod goal;

pub struct Client {
    server: Server,
    deadline: Instant,
    pending: VecDeque<Value>,
    thread: Option<String>,
    turn: Option<String>,
    approval: Option<Value>,
    goal: Option<goal::Goal>,
}

fn identifier(value: &Value) -> Result<&str> {
    value
        .as_str()
        .filter(|s| !s.trim().is_empty() && s.len() <= 256)
        .context("Invalid Codex identifier")
}

fn supported(result: &Value) -> bool {
    result["userAgent"]
        .as_str()
        .and_then(|s| s.split_whitespace().next())
        .and_then(|s| s.split_once('/'))
        .is_some_and(|(name, version)| !name.is_empty() && version == "0.179.0")
}

fn thread_id(result: &Value, ephemeral: bool) -> Result<String> {
    ensure!(
        result["thread"]["ephemeral"] == ephemeral
            && (ephemeral || result["thread"]["turns"] == json!([]))
            && result["modelProvider"] == "fixture"
            && result["approvalPolicy"] == "on-request"
            && result["sandbox"]["type"] == "readOnly"
            && result["sandbox"]["networkAccess"] == false,
        "Unexpected Codex thread settings"
    );
    Ok(identifier(&result["thread"]["id"])?.to_owned())
}

fn validate_input(params: &Value, thread: &str) -> Result<()> {
    let text = &params["input"][0]["text"];
    ensure!(
        text.as_str().is_some_and(|s| !s.trim().is_empty())
            && params
                == &json!({"threadId":thread,"input":[
                    {"type":"text","text":text,"text_elements":[]}
                ]}),
        "Expected a single text prompt for the bound thread"
    );
    Ok(())
}

// Server requests and replies can share a numeric ID. Classify by method
// first and preserve wire order even when completion beats the receipt.
fn route(mut message: Value, id: u64, pending: &mut VecDeque<Value>) -> Result<Option<Value>> {
    if message.get("method").is_some() {
        identifier(&message["method"])?;
        ensure!(pending.len() < MAX_PENDING, "Codex event backlog exceeded");
        pending.push_back(message);
        return Ok(None);
    }
    ensure!(
        message["id"] == id && message.get("error").is_none() && message["result"].is_object(),
        "Invalid or unsuccessful Codex response"
    );
    Ok(Some(message["result"].take()))
}

impl Client {
    pub fn new(server: Server, timeout: Duration) -> Self {
        Self {
            server,
            deadline: Instant::now() + timeout,
            pending: VecDeque::new(),
            thread: None,
            turn: None,
            approval: None,
            goal: None,
        }
    }

    fn remaining(&self, cancel: &AtomicBool) -> Result<Duration> {
        ensure!(!cancel.load(Ordering::Acquire), "Codex cancelled");
        self.deadline
            .checked_duration_since(Instant::now())
            .context("Codex timed out")
    }

    fn read(&mut self, cancel: &AtomicBool) -> Result<Value> {
        loop {
            let wait = self.remaining(cancel)?.min(Duration::from_millis(50));
            if let Some(message) = self.server.read(wait)? {
                self.remaining(cancel)?;
                return Ok(message);
            }
        }
    }

    fn rpc(&mut self, id: u64, method: &str, params: Value, cancel: &AtomicBool) -> Result<Value> {
        self.remaining(cancel)?;
        self.server
            .write(&json!({"id":id,"method":method,"params":params}))?;
        loop {
            if let Some(result) = route(self.read(cancel)?, id, &mut self.pending)? {
                return Ok(result);
            }
        }
    }

    pub fn start(&mut self, cwd: &str, cancel: &AtomicBool) -> Result<String> {
        self.start_thread(cwd, cancel, true)
    }

    fn start_thread(&mut self, cwd: &str, cancel: &AtomicBool, ephemeral: bool) -> Result<String> {
        ensure!(self.thread.is_none(), "Thread already started");
        let init = self.rpc(
            1,
            "initialize",
            json!({
                "clientInfo":{"name":"canopy","version":env!("CARGO_PKG_VERSION")},
                "capabilities":{"experimentalApi":true}
            }),
            cancel,
        )?;
        ensure!(supported(&init), "Unsupported Codex App Server version");
        self.remaining(cancel)?;
        self.server
            .write(&json!({"method":"initialized","params":{}}))?;
        let result = self.rpc(
            2,
            "thread/start",
            json!({
                "cwd":cwd,"modelProvider":"fixture","model":"gpt-5",
                "ephemeral":ephemeral,"approvalPolicy":"on-request","sandbox":"read-only"
            }),
            cancel,
        )?;
        ensure!(
            canopy_orchestration::workspace_identity(
                result["cwd"].as_str().context("Missing thread workspace")?
            )? == canopy_orchestration::workspace_identity(cwd)?,
            "Unexpected Codex working directory"
        );
        let thread = thread_id(&result, ephemeral)?;
        self.thread = Some(thread.clone());
        Ok(thread)
    }

    pub fn send(&mut self, params: Value, cancel: &AtomicBool) -> Result<String> {
        ensure!(self.goal.is_none(), "Expected a prompt thread");
        ensure!(self.turn.is_none(), "Turn already sent");
        validate_input(&params, self.thread.as_deref().context("Missing thread")?)?;
        let result = self.rpc(3, "turn/start", params, cancel)?;
        let turn = &result["turn"];
        ensure!(
            turn["status"] == "inProgress" && turn.get("error") == Some(&Value::Null),
            "Unexpected Codex turn receipt"
        );
        let id = identifier(&turn["id"])?.to_owned();
        self.turn = Some(id.clone());
        Ok(id)
    }

    pub fn next(&mut self, cancel: &AtomicBool) -> Result<Value> {
        self.remaining(cancel)?;
        let event = match self.pending.pop_front() {
            Some(message) => message,
            None => {
                let message = self.read(cancel)?;
                if let Some(goal) = &mut self.goal {
                    goal.observe(&message)?;
                }
                message
            }
        };
        let method = identifier(&event["method"])?;
        if method == "turn/completed" {
            if let Some(goal) = &mut self.goal {
                goal.delivered = true;
            }
        }
        let p = &event["params"];
        self.approval = None;
        if method == COMMAND_APPROVAL
            && p["threadId"].as_str() == self.thread.as_deref()
            && self.turn.is_some()
            && p["turnId"].as_str() == self.turn.as_deref()
        {
            identifier(&p["itemId"])?;
            let id = &event["id"];
            ensure!(id.is_i64() || identifier(id).is_ok(), "Invalid approval ID");
            self.approval = Some(id.clone());
        }
        Ok(event)
    }

    // Drain notifications while a decision is outstanding, without treating
    // a disconnected or superseded request as a valid operator decision.
    pub fn parked(&mut self, cancel: &AtomicBool) -> Result<()> {
        let timeout = self.remaining(cancel)?.min(Duration::from_millis(50));
        let event = if let Some(event) = self.pending.pop_front() {
            event
        } else if let Some(event) = self.server.read(timeout)? {
            event
        } else {
            return Ok(());
        };
        let method = identifier(&event["method"])?;
        if let Some(goal) = &self.goal {
            ensure!(method != "turn/started", "Unexpected second turn");
            goal.check_binding(&event)?;
        }
        ensure!(
            event.get("id").is_none()
                && !matches!(
                    method,
                    "turn/completed" | "error" | "serverRequest/resolved" | "thread/closed"
                ),
            "Approval no longer pending"
        );
        Ok(())
    }

    pub fn confirmed_cancel(&mut self, id: Value, cancel: &AtomicBool) -> Result<()> {
        self.decline(id)?;
        self.deadline = self.deadline.min(Instant::now() + Duration::from_secs(5));
        for _ in 0..128 {
            let m = self.next(cancel)?;
            ensure!(m.get("id").is_none(), "Unexpected request");
            if m["method"] == "turn/completed" {
                let p = &m["params"];
                ensure!(
                    p["threadId"].as_str() == self.thread.as_deref()
                        && p["turn"]["id"].as_str() == self.turn.as_deref()
                        && p["turn"]["status"] == "interrupted",
                    "Unconfirmed cancellation"
                );
                return Ok(());
            }
        }
        anyhow::bail!("No cancellation receipt")
    }

    fn decline(&mut self, id: Value) -> Result<()> {
        ensure!(
            self.approval.take() == Some(id.clone()),
            "No matching command approval"
        );
        self.server
            .write(&json!({"id":id,"result":{"decision":"cancel"}}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pins_server_and_thread_policy() {
        assert!(supported(&json!({"userAgent":"canopy/0.179.0 (Windows)"})));
        for bad in [
            "canopy/0.179.01",
            "canopy/0.179.0-dev",
            "other/1 canopy/0.179.0",
        ] {
            assert!(!supported(&json!({"userAgent":bad})));
        }
        let receipt = json!({"thread":{"id":"s","ephemeral":true},"modelProvider":"fixture",
            "approvalPolicy":"on-request","sandbox":{"type":"readOnly","networkAccess":false}});
        assert_eq!(thread_id(&receipt, true).unwrap(), "s");
        for path in [
            "/thread/id",
            "/thread/ephemeral",
            "/modelProvider",
            "/approvalPolicy",
            "/sandbox/type",
            "/sandbox/networkAccess",
        ] {
            let mut bad = receipt.clone();
            *bad.pointer_mut(path).unwrap() = Value::Null;
            assert!(thread_id(&bad, true).is_err());
        }
    }

    #[test]
    fn rejects_overrides_and_wrong_target() {
        let mut params = json!({"threadId":"s","input":[{"type":"text","text":" /goal\n$data","text_elements":[]}]});
        validate_input(&params, "s").unwrap();
        assert!(validate_input(&params, "other").is_err());
        params["approvalPolicy"] = json!("never");
        assert!(validate_input(&params, "s").is_err());
    }

    #[test]
    fn preserves_early_events_and_distinguishes_server_request_ids() {
        let mut pending = VecDeque::new();
        let request = json!({"method":COMMAND_APPROVAL,"id":3});
        let done = json!({"method":"turn/completed"});
        for event in [&request, &done] {
            assert!(route(event.clone(), 3, &mut pending).unwrap().is_none());
        }
        assert!(route(json!({"id":4,"result":{}}), 3, &mut pending).is_err());
        assert!(route(json!({"id":3,"error":{},"result":{}}), 3, &mut pending).is_err());
        assert_eq!(
            route(json!({"id":3,"result":{}}), 3, &mut pending).unwrap(),
            Some(json!({}))
        );
        assert_eq!(pending, [request, done.clone()]);
        pending.resize(MAX_PENDING, Value::Null);
        assert!(route(done, 3, &mut pending).is_err());
    }
}
