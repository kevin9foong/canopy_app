//! Offline replay of sanitized observations. The caller binds an attempt to one
//! provider stream and reserves goalRequest for a read after turn completion.
//! This probe neither issues requests nor authorizes downstream actions.
use serde_json::Value;

fn present(value: &Value) -> bool {
    value.as_str().is_some_and(|s| !s.trim().is_empty())
}

pub fn assess(binding: &Value, events: &[Value]) -> &'static str {
    if !present(&binding["session"])
        || !present(&binding["attempt"])
        || binding.get("objective").is_some_and(|v| !present(v))
        || binding
            .get("goalRequest")
            .is_some_and(|id| binding.get("objective").is_none() || !(id.is_i64() || present(id)))
    {
        return "review";
    }
    let messages = events
        .iter()
        .filter(|e| e["attempt"] == binding["attempt"])
        .map(|e| &e["message"]);
    match binding["provider"].as_str() {
        Some("claude") => claude(binding, messages),
        Some("codex") if present(&binding["turn"]) => codex(binding, messages),
        _ => "review",
    }
}

fn claude<'a>(binding: &Value, messages: impl Iterator<Item = &'a Value>) -> &'static str {
    let mut result = None;
    for msg in messages {
        if msg["type"] != "result" || msg["session_id"] != binding["session"] {
            continue;
        }
        if msg["is_error"] == true
            || msg["subtype"]
                .as_str()
                .is_some_and(|s| s.starts_with("error_"))
        {
            return "failed";
        }
        if result.replace(msg).is_some_and(|old| old != msg) {
            return "review";
        }
    }
    match result {
        None => "pending",
        Some(msg)
            if msg["subtype"] == "success"
                && msg["is_error"] == false
                && msg["error"].is_null()
                && (msg["errors"].is_null()
                    || msg["errors"].as_array().is_some_and(Vec::is_empty))
                && (msg.get("stop_reason").is_none() || msg["stop_reason"] == "end_turn")
                && present(&msg["result"])
                && binding.get("objective").is_none() =>
        {
            "succeeded"
        }
        _ => "review",
    }
}

fn codex<'a>(binding: &Value, messages: impl Iterator<Item = &'a Value>) -> &'static str {
    let session = &binding["session"];
    let turn = &binding["turn"];
    let mut final_item = None;
    let mut completed = false;
    let mut approval = false;
    let mut read = None;
    for msg in messages {
        let Some(method) = msg["method"].as_str() else {
            // Response IDs and server request IDs occupy different namespaces.
            if msg.get("method").is_some()
                || msg["id"].is_null()
                || msg["id"] != binding["goalRequest"]
            {
                continue;
            }
            if !completed || read.replace(msg).is_some_and(|old| old != msg) {
                return "review";
            }
            continue;
        };
        let p = &msg["params"];
        if p["threadId"] != *session {
            continue;
        }
        match method {
            // A change after our read makes that verdict stale. Require
            // another correlated check even if the update looks successful.
            "thread/goal/updated" | "thread/goal/cleared" if read.is_some() => return "review",
            "turn/completed" if p["turn"]["id"] == *turn => {
                let terminal = &p["turn"];
                match terminal["status"].as_str() {
                    Some("failed") => return "failed",
                    Some("interrupted") => return "interrupted",
                    Some("completed") if !terminal["error"].is_null() => return "failed",
                    Some("completed") if terminal.get("error").is_some() => completed = true,
                    _ => return "review",
                }
            }
            _ if p["turnId"] != *turn => continue,
            "item/completed" if p["item"]["type"] == "agentMessage" => {
                let item = &p["item"];
                if item["phase"] == "final_answer"
                    && (!present(&item["id"])
                        || !present(&item["text"])
                        || final_item.replace(item).is_some_and(|old| old != item))
                {
                    return "review";
                }
            }
            "item/commandExecution/requestApproval"
            | "item/fileChange/requestApproval"
            | "item/permissions/requestApproval" => approval = true,
            "error" if p["willRetry"] != true => return "failed",
            _ => {}
        }
    }
    if approval {
        return "approval";
    }
    if !completed || final_item.is_none() {
        return "pending";
    }
    let Some(objective) = binding.get("objective") else {
        return "succeeded";
    };
    let Some(response) = read else {
        return "pending";
    };
    let goal = &response["result"]["goal"];
    if response.get("error").is_some()
        || goal["threadId"] != *session
        || goal["objective"] != *objective
    {
        return "review";
    }
    match goal["status"].as_str() {
        Some("complete") => "succeeded",
        Some("active") => "pending",
        Some("blocked" | "usageLimited" | "budgetLimited") => "blocked",
        Some("paused") => "paused",
        _ => "review",
    }
}
