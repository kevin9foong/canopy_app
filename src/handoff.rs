//! Test-only, single-attempt Codex prompt probe. The caller owns the stream
//! and calls take after draining available evidence. No dispatch or retries.
use crate::provider::assess;
use serde_json::{json, Value};

const MAX_RECORD: usize = 1024 * 1024;
const FINAL: usize = 0;
const TERMINAL: usize = 1;

pub struct Handoff {
    binding: Value,
    destination: String,
    evidence: [Value; 2],
    closed: bool,
}

impl Handoff {
    pub fn new(binding: Value, destination: String) -> Option<Self> {
        if binding["provider"] != "codex"
            || binding.get("objective").is_some()
            || binding.get("goalRequest").is_some()
            || assess(&binding, &[]) != "pending"
            || destination.trim().is_empty()
            || destination == binding["session"]
            || destination.len() > MAX_RECORD
            || serde_json::to_vec(&binding).ok()?.len() > MAX_RECORD
        {
            return None;
        }
        Some(Self {
            binding,
            destination,
            evidence: [Value::Null, Value::Null],
            closed: false,
        })
    }

    pub fn ingest(&mut self, event: Value) {
        let msg = &event["message"];
        let p = &msg["params"];
        if self.closed
            || event["attempt"] != self.binding["attempt"]
            || p["threadId"] != self.binding["session"]
        {
            return;
        }

        // Neither half alone can succeed. Latch failures, review and approval
        // even if a subsequent pair of events would otherwise look successful.
        if assess(&self.binding, std::slice::from_ref(&event)) != "pending" {
            self.closed = true;
            return;
        }
        let turn = &self.binding["turn"];
        let slot = match msg["method"].as_str() {
            Some("turn/completed") if p["turn"]["id"] == *turn => TERMINAL,
            Some("item/completed")
                if p["turnId"] == *turn
                    && p["item"]["type"] == "agentMessage"
                    && p["item"]["phase"] == "final_answer" =>
            {
                FINAL
            }
            _ => return,
        };
        let prior = &self.evidence[slot];
        if !prior.is_null() {
            self.closed = prior["message"]["params"] != *p;
        } else if serde_json::to_vec(&event).is_ok_and(|bytes| bytes.len() <= MAX_RECORD) {
            self.evidence[slot] = event;
        } else {
            self.closed = true;
        }
    }

    pub fn take(&mut self) -> Option<Value> {
        if self.closed || assess(&self.binding, &self.evidence) != "succeeded" {
            return None;
        }
        self.closed = true;
        let text = &self.evidence[FINAL]["message"]["params"]["item"]["text"];
        Some(json!({
            "threadId": self.destination,
            "input": [{"type": "text", "text": text, "text_elements": []}]
        }))
    }
}
