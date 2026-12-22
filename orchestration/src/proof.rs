//! Replay one attempt. The adapter owns the stream boundary, Claude UUID
//! binding and reservation of a unique post-turn goal/get request ID.
use crate::Verdict::{self, *};
use serde_json::Value;

fn present(v: &Value) -> bool {
    v.as_str()
        .is_some_and(|s| !s.trim().is_empty() && s.len() <= 65536)
}

fn conflict<'a>(slot: &mut Option<&'a Value>, next: &'a Value) -> bool {
    slot.replace(next).is_some_and(|old| old != next)
}

pub(crate) fn assess(binding: &Value, events: &[Value], sealed: bool) -> Verdict {
    if events.len() > 4096
        || ["session", "turn", "attempt"]
            .iter()
            .any(|&key| !present(&binding[key]))
        || binding.get("objective").is_some_and(|v| !present(v))
        || binding
            .get("goalRequest")
            .is_some_and(|id| binding.get("objective").is_none() || !(id.is_i64() || present(id)))
    {
        return Review;
    }
    let messages = events
        .iter()
        .filter(|e| e["attempt"] == binding["attempt"])
        .map(|e| &e["message"]);
    match binding["provider"].as_str() {
        Some("claude") => claude(binding, messages, sealed),
        Some("codex") => codex(binding, messages, sealed),
        _ => Review,
    }
}

fn unfinished(sealed: bool) -> Verdict {
    if sealed {
        Review
    } else {
        Pending
    }
}

fn claude<'a>(b: &Value, messages: impl Iterator<Item = &'a Value>, sealed: bool) -> Verdict {
    let mut result = None;
    let mut hold = None;
    for m in messages {
        if m.get("session_id").is_some() && m["session_id"] != b["session"] {
            continue;
        }
        match m["type"].as_str() {
            Some("result") if m["session_id"] == b["session"] && m["uuid"] == b["turn"] => {
                if conflict(&mut result, m) {
                    return Review;
                }
            }
            Some("control_request") => {
                hold = Some(
                    if m["request"]["subtype"] == "can_use_tool"
                        && m["request"]["tool_name"] != "AskUserQuestion"
                    {
                        Approval
                    } else {
                        Input
                    },
                );
            }
            Some("rate_limit_event") if m["rate_limit_info"]["status"] == "rejected" => {
                hold = Some(Throttled);
            }
            Some("error") => return Review,
            None => return Review,
            _ => {}
        }
    }
    let Some(m) = result else {
        return hold.unwrap_or_else(|| unfinished(sealed));
    };
    if let Some(verdict) = hold {
        return verdict;
    }
    if m["is_error"] == true
        || m["subtype"]
            .as_str()
            .is_some_and(|s| s.starts_with("error_"))
    {
        return Failed;
    }
    if b.get("objective").is_some()
        || m["subtype"] != "success"
        || m["is_error"] != false
        || !m["error"].is_null()
        || ["errors", "permission_denials"]
            .iter()
            .any(|&key| !m[key].is_null() && !m[key].as_array().is_some_and(Vec::is_empty))
        || m.get("stop_reason").is_some_and(|s| s != "end_turn")
        || !present(&m["result"])
    {
        return Review;
    }
    if sealed {
        Answer(m["result"].as_str().unwrap().to_owned())
    } else {
        Pending
    }
}

fn limited(error: &Value) -> bool {
    matches!(
        error["codexErrorInfo"].as_str(),
        Some("usageLimitExceeded" | "rateLimitExceeded")
    ) || error["code"] == 429
}

fn codex<'a>(b: &Value, messages: impl Iterator<Item = &'a Value>, sealed: bool) -> Verdict {
    let mut terminal = None;
    let mut answer = None;
    let mut read = None;
    let mut hold = None;
    let mut failed = false;
    let mut items = std::collections::BTreeMap::new();
    for m in messages {
        let Some(method) = m["method"].as_str() else {
            if !m.is_object() || m.get("method").is_some() {
                return Review;
            }
            if !m["id"].is_null()
                && m["id"] == b["goalRequest"]
                && (terminal.is_none() || conflict(&mut read, m))
            {
                return Review;
            }
            continue;
        };
        let p = &m["params"];
        if p["threadId"] != b["session"] {
            continue;
        }
        match method {
            "thread/goal/updated" | "thread/goal/cleared" if read.is_some() => return Review,
            "turn/completed" if p["turn"]["id"] == b["turn"] => {
                if p.get("turnId").is_some_and(|id| *id != b["turn"])
                    || conflict(&mut terminal, &p["turn"])
                {
                    return Review;
                }
            }
            _ if !present(&p["turnId"])
                && (method.ends_with("/requestApproval")
                    || matches!(
                        method,
                        "item/tool/requestUserInput" | "mcpServer/elicitation/request" | "error"
                    )) =>
            {
                return Review
            }
            _ if p["turnId"] != b["turn"] => continue,
            "item/completed" => {
                let item = &p["item"];
                if let Some(id) = item["id"].as_str() {
                    if items.insert(id, item).is_some_and(|prior| prior != item) {
                        return Review;
                    }
                }
                if item["type"] == "agentMessage"
                    && item["phase"] == "final_answer"
                    && (!present(&item["id"])
                        || !present(&item["text"])
                        || conflict(&mut answer, item))
                {
                    return Review;
                }
            }
            "item/tool/requestUserInput" | "mcpServer/elicitation/request" => hold = Some(Input),
            name if name.ends_with("/requestApproval") => hold = Some(Approval),
            "error" if limited(&p["error"]) => hold = Some(Throttled),
            "error" if p["willRetry"] != true => failed = true,
            _ if !m["id"].is_null() => return Review,
            _ => {}
        }
    }
    if let Some(verdict) = hold {
        return verdict;
    }
    if let Some(t) = terminal {
        match t["status"].as_str() {
            Some("interrupted") => return Interrupted,
            Some("failed" | "completed") if limited(&t["error"]) => return Throttled,
            Some("failed") => return Failed,
            Some("completed") if !t["error"].is_null() => return Failed,
            Some("completed") if t.get("error").is_some() && !failed => {}
            _ => return Review,
        }
    }
    if failed {
        return Failed;
    }
    if let Some(objective) = b.get("objective") {
        let Some(response) = read else {
            return unfinished(sealed);
        };
        let goal = &response["result"]["goal"];
        if response.get("error").is_some()
            || goal["threadId"] != b["session"]
            || goal["objective"] != *objective
        {
            return Review;
        }
        match goal["status"].as_str() {
            Some("complete") => {}
            Some("active") => return unfinished(sealed),
            Some("usageLimited" | "budgetLimited") => return Throttled,
            _ => return Review,
        }
    }
    match answer {
        Some(item) if sealed && terminal.is_some() => {
            Answer(item["text"].as_str().unwrap().to_owned())
        }
        _ => unfinished(sealed),
    }
}
