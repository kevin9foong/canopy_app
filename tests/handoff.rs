#[path = "../src/handoff.rs"]
mod handoff;
#[path = "../src/provider.rs"]
mod provider;

use handoff::Handoff;
use serde_json::{json, Value};

fn cases() -> Vec<Value> {
    serde_json::from_str(include_str!("fixtures/providers/codex.json")).unwrap()
}

fn success() -> (Value, Value, Value) {
    let case = cases()
        .into_iter()
        .find(|c| c["name"] == "synthetic prompt success")
        .unwrap();
    (
        case["binding"].clone(),
        case["events"][0].clone(),
        case["events"][1].clone(),
    )
}

fn expected(text: &str) -> Value {
    json!({"threadId":"destination","input":[{"type":"text","text":text,"text_elements":[]}]})
}

#[test]
fn only_successful_prompt_fixtures_dispatch() {
    for case in cases() {
        let name = &case["name"];
        let binding = &case["binding"];
        let handoff = Handoff::new(binding.clone(), "destination".into());
        if binding.get("objective").is_some() {
            assert!(handoff.is_none(), "{name}");
            continue;
        }
        let mut handoff = handoff.unwrap();
        for event in case["events"].as_array().unwrap() {
            handoff.ingest(event.clone());
        }
        let output = (case["expected"] == "succeeded").then(|| expected("Summary ready."));
        assert_eq!(handoff.take(), output, "{name}");
        assert_eq!(handoff.take(), None, "{name}");
    }
}

#[test]
fn literal_final_once_in_either_order_despite_replays() {
    let (binding, mut item, terminal) = success();
    let text = "  雨 🌿\r\n$(echo test) & \"}, {\"type\":\"image\"} \\ $env:USERPROFILE\n ";
    item["message"]["params"]["item"]["text"] = json!(text);
    for (first, second) in [(&item, &terminal), (&terminal, &item)] {
        let mut handoff = Handoff::new(binding.clone(), "destination".into()).unwrap();
        for _ in 0..2 {
            handoff.ingest(first.clone());
            assert_eq!(handoff.take(), None);
        }
        handoff.ingest(second.clone());
        assert_eq!(handoff.take(), Some(expected(text)));
        for event in [first, second, second, first] {
            handoff.ingest(event.clone());
            assert_eq!(handoff.take(), None);
        }
    }
}

#[test]
fn unrelated_records_neither_supply_nor_invalidate_either_half() {
    let (binding, item, terminal) = success();
    for (first, second, turn) in [
        (&item, &terminal, "/message/params/turn/id"),
        (&terminal, &item, "/message/params/turnId"),
    ] {
        let mut handoff = Handoff::new(binding.clone(), "destination".into()).unwrap();
        handoff.ingest(first.clone());
        for path in ["/attempt", "/message/params/threadId", turn] {
            let mut other = second.clone();
            *other.pointer_mut(path).unwrap() = json!("other");
            if let Some(text) = other.pointer_mut("/message/params/item/text") {
                *text = json!("unrelated output");
            }
            handoff.ingest(other);
            assert_eq!(handoff.take(), None, "{path}");
        }
        handoff.ingest(second.clone());
        assert_eq!(handoff.take(), Some(expected("Summary ready.")));
    }
}

#[test]
fn matching_conflicts_failures_and_approvals_block_even_before_collection() {
    let (binding, item, terminal) = success();
    let mut blockers = Vec::new();
    for (event, path, value) in [
        (&item, "/message/params/item/text", "changed"),
        (&item, "/message/params/item/id", "another"),
        (&terminal, "/message/params/turn/status", "failed"),
        (&terminal, "/message/params/turn/status", "interrupted"),
        (&terminal, "/message/params/turn/itemsView", "full"),
    ] {
        let mut conflict = event.clone();
        *conflict.pointer_mut(path).unwrap() = json!(value);
        blockers.push(conflict);
    }
    for method in [
        "item/commandExecution/requestApproval",
        "item/fileChange/requestApproval",
        "item/permissions/requestApproval",
        "error",
    ] {
        blockers.push(json!({"attempt":"a","message":{"method":method,"params":{"threadId":"s","turnId":"t","willRetry":false}}}));
    }
    for blocker in blockers {
        for events in [[&blocker, &item, &terminal], [&item, &terminal, &blocker]] {
            let mut handoff = Handoff::new(binding.clone(), "destination".into()).unwrap();
            for event in events {
                handoff.ingest(event.clone());
            }
            assert_eq!(handoff.take(), None, "{blocker}");
        }
    }
}

#[test]
fn reject_invalid_routes_and_bindings() {
    let (binding, _, _) = success();
    for destination in ["", " ", "s"] {
        assert!(Handoff::new(binding.clone(), destination.into()).is_none());
    }
    for (field, value) in [
        ("provider", json!("claude")),
        ("session", json!("")),
        ("turn", json!(" ")),
        ("attempt", json!(null)),
        ("goalRequest", json!(42)),
    ] {
        let mut invalid = binding.clone();
        invalid[field] = value;
        assert!(
            Handoff::new(invalid, "destination".into()).is_none(),
            "{field}"
        );
    }
}

#[test]
fn missing_item_identity_and_oversized_answers_block() {
    let (binding, item, terminal) = success();
    for (key, value) in [
        ("id", json!("")),
        ("text", json!("x".repeat(1024 * 1024 + 1))),
    ] {
        let mut handoff = Handoff::new(binding.clone(), "destination".into()).unwrap();
        let mut invalid = item.clone();
        invalid["message"]["params"]["item"][key] = value;
        handoff.ingest(invalid);
        handoff.ingest(terminal.clone());
        assert!(handoff.take().is_none(), "{key}");
    }
}
