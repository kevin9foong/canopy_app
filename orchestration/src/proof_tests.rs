use crate::{proof::assess, Verdict};
use serde_json::{json, Value};
use Verdict::*;

fn observed(name: &str) -> (Value, Vec<Value>) {
    let cases: Vec<Value> =
        serde_json::from_str(include_str!("../../tests/fixtures/providers/observed.json")).unwrap();
    let mut case = cases.into_iter().find(|c| c["name"] == name).unwrap();
    (
        case["binding"].take(),
        case["events"].as_array().unwrap().clone(),
    )
}

fn ack() -> Verdict {
    Answer("CANOPY_ACK".into())
}

#[test]
fn shuffled_replay_needs_a_seal_and_both_halves() {
    let (b, mut events) = observed("observed success");
    for event in &events {
        assert_eq!(assess(&b, std::slice::from_ref(event), true), Review);
    }
    events.reverse();
    events.extend_from_within(..);
    assert_eq!(assess(&b, &events, false), Pending);
    assert_eq!(assess(&b, &events, true), ack());
}

#[test]
fn never_splice_evidence_across_bindings() {
    let (b, events) = observed("observed success");
    for (index, path) in [
        (0, "/attempt"),
        (1, "/attempt"),
        (0, "/message/params/threadId"),
        (1, "/message/params/threadId"),
        (0, "/message/params/turnId"),
        (1, "/message/params/turn/id"),
        (0, "/message/params/item/phase"),
    ] {
        let mut wrong = events.clone();
        *wrong[index].pointer_mut(path).unwrap() = json!("other");
        assert_eq!(assess(&b, &wrong, true), Review, "{index} {path}");
    }
}

#[test]
fn conflicting_finals_or_terminals_hold_in_either_order() {
    let (b, events) = observed("observed success");
    let mut changed = events[0].clone();
    changed["message"]["params"]["item"]["text"] = json!("replacement");
    for (name, expected) in [("observed failure", Failed), ("observed hold", Interrupted)] {
        let (_, mut terminal) = observed(name);
        assert_eq!(assess(&b, &terminal, true), expected);
        for conflict in [changed.clone(), terminal.pop().unwrap()] {
            let mut mixed = events.clone();
            mixed.push(conflict);
            assert_eq!(assess(&b, &mixed, true), Review);
            mixed.reverse();
            assert_eq!(assess(&b, &mixed, true), Review);
        }
    }
}

#[test]
fn pending_requests_and_limits_override_a_plausible_answer() {
    let (b, success) = observed("observed success");
    let (_, requests) = observed("observed approval request");
    let mut input = requests[0].clone();
    input["message"]["method"] = json!("item/tool/requestUserInput");
    let limit = json!({"attempt":"a","message":{"method":"error","params":{
        "threadId":"s","turnId":"t","willRetry":false,
        "error":{"message":"limit","codexErrorInfo":"usageLimitExceeded"}
    }}});
    for (event, expected) in [
        (requests[0].clone(), Approval),
        (input, Input),
        (limit, Throttled),
    ] {
        assert_eq!(assess(&b, std::slice::from_ref(&event), false), expected);
        let mut events = success.clone();
        events.push(event);
        assert_eq!(assess(&b, &events, true), expected);
        events.last_mut().unwrap()["message"]["params"]["turnId"] = json!("old");
        assert_eq!(assess(&b, &events, true), ack());
    }
}

fn completed_goal() -> (Value, Vec<Value>) {
    let (b, mut events) = observed("observed paused read after prompt");
    events[2]["message"]["result"]["goal"]["status"] = json!("complete");
    (b, events)
}

#[test]
fn only_complete_passes_the_goal_check() {
    let (b, mut events) = completed_goal();
    assert_eq!(assess(&b, &events[..2], true), Review);
    assert_eq!(assess(&b, &events, false), Pending);
    assert_eq!(assess(&b, &events, true), ack());
    for status in ["paused", "active", "blocked", "unknown"] {
        events[2]["message"]["result"]["goal"]["status"] = json!(status);
        assert_eq!(assess(&b, &events, true), Review, "{status}");
    }
    for status in ["usageLimited", "budgetLimited"] {
        events[2]["message"]["result"]["goal"]["status"] = json!(status);
        assert_eq!(assess(&b, &events, true), Throttled);
    }
}

#[test]
fn goal_read_must_match_and_remain_current_after_turn_completion() {
    let (b, events) = completed_goal();
    for path in [
        "/attempt",
        "/message/id",
        "/message/result/goal/threadId",
        "/message/result/goal/objective",
    ] {
        let mut stale = events.clone();
        *stale[2].pointer_mut(path).unwrap() = json!("old");
        assert_eq!(assess(&b, &stale, true), Review, "{path}");
    }
    let mut early = events.clone();
    early.swap(1, 2);
    assert_eq!(assess(&b, &early, true), Review);
    for method in ["thread/goal/updated", "thread/goal/cleared"] {
        let mut stale = events.clone();
        stale.push(json!({"attempt":"a","message":{"method":method,"params":{"threadId":"s"}}}));
        assert_eq!(assess(&b, &stale, true), Review);
    }
}

fn claude() -> (Value, Value) {
    let binding = json!({"provider":"claude","session":"s","turn":"t","attempt":"a"});
    let event = json!({"attempt":"a","message":{
        "type":"result","uuid":"t","session_id":"s","subtype":"success",
        "is_error":false,"stop_reason":"end_turn","result":"CANOPY_ACK"
    }});
    (binding, event)
}

#[test]
fn claude_holds_survive_a_success_result() {
    let (b, result) = claude();
    let approval =
        json!({"type":"control_request","request":{"subtype":"can_use_tool","tool_name":"Write"}});
    let mut question = approval.clone();
    question["request"]["tool_name"] = json!("AskUserQuestion");
    let limit = json!({"type":"rate_limit_event","rate_limit_info":{"status":"rejected"}});
    for (message, expected) in [(approval, Approval), (question, Input), (limit, Throttled)] {
        let hold = json!({"attempt":"a","message":message});
        assert_eq!(assess(&b, &[hold, result.clone()], true), expected);
    }
}

#[test]
fn claude_requires_exact_result_identity_and_cannot_self_certify_a_goal() {
    let (mut b, result) = claude();
    let replay = [result.clone(), result.clone()];
    assert_eq!(assess(&b, &replay, false), Pending);
    assert_eq!(assess(&b, &replay, true), ack());
    for path in [
        "/attempt",
        "/message/session_id",
        "/message/uuid",
        "/message/stop_reason",
    ] {
        let mut wrong = result.clone();
        *wrong.pointer_mut(path).unwrap() = json!("other");
        assert_eq!(assess(&b, &[wrong], true), Review, "{path}");
    }
    let mut failed = result.clone();
    failed["message"]["is_error"] = json!(true);
    assert_eq!(assess(&b, &[failed], true), Failed);
    let mut changed = result.clone();
    changed["message"]["result"] = json!("different");
    assert_eq!(assess(&b, &[result, changed], true), Review);
    b["objective"] = json!("Verify fixture only");
    assert_eq!(assess(&b, &replay, true), Review);
}

#[test]
fn conflicts_do_not_issue_retry_or_release_work() {
    let (b, mut events) = observed("observed success");
    let mut changed = events[0].clone();
    changed["message"]["params"]["item"]["phase"] = json!("commentary");
    events.push(changed);
    assert_eq!(assess(&b, &events, true), Review);
    events.reverse();
    assert_eq!(assess(&b, &events, true), Review);
    let (_, mut failed) = observed("observed failure");
    let (_, requests) = observed("observed approval request");
    failed.push(requests[0].clone());
    assert_eq!(assess(&b, &failed, true), Approval);
    let (_, mut success) = observed("observed success");
    let mut missing = requests[0].clone();
    missing["message"]["params"]["turnId"] = Value::Null;
    success.push(missing);
    assert_eq!(assess(&b, &success, true), Review);
    let (claude, result) = claude();
    let error = json!({"attempt":"a","message":{"type":"error"}});
    assert_eq!(assess(&claude, &[error, result], true), Review);
}
