#[path = "../src/provider.rs"]
mod provider;

use serde_json::{json, Value};
use std::collections::BTreeSet;

#[test]
fn replay_provider_contracts() {
    let mut names = BTreeSet::new();
    let mut providers = BTreeSet::new();
    for file in ["codex", "claude", "observed"] {
        let path = format!("tests/fixtures/providers/{file}.json");
        let cases: Vec<Value> = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        for case in cases {
            let name = case["name"].as_str().unwrap();
            let binding = &case["binding"];
            let events = case["events"].as_array().unwrap();
            let expected = case["expected"].as_str().unwrap();
            let source = binding["provider"].as_str().unwrap();
            assert!(names.insert((source.to_owned(), name.to_owned())));
            providers.insert(source.to_owned());
            assert_eq!(provider::assess(binding, events), expected, "{name}");
            let mut stale = binding.clone();
            stale["attempt"] = Value::from("unrelated-attempt");
            assert_ne!(provider::assess(&stale, events), "succeeded", "{name}");
            if name == "synthetic goal complete" {
                for method in ["thread/goal/updated", "thread/goal/cleared"] {
                    let mut changed = events.clone();
                    changed.push(json!({"attempt":"a","message":{"method":method,
                        "params":{"threadId":"s","goal":{"status":"paused"}}}}));
                    assert_eq!(provider::assess(binding, &changed), "review");
                }
            }
            if source == "claude" && name == "synthetic prompt success" {
                for (field, value) in [
                    ("errors", json!(["failed"])),
                    ("stop_reason", json!("max_tokens")),
                    ("stop_reason", json!("refusal")),
                ] {
                    let mut changed = events.clone();
                    changed[0]["message"][field] = value;
                    assert_eq!(provider::assess(binding, &changed), "review");
                }
            }
        }
    }
    assert!(providers.contains("claude") && providers.contains("codex"));
    println!("{} contract cases", names.len());
}
