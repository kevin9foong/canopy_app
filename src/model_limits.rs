//! The limits that an agent has for one model. Canopy asks the agent, which
//! reads them from the account. The answer names the models, so Canopy knows
//! none by name.
use crate::{
    agents,
    usage::{percent, whole, LimitV1, UsageV1},
};
use anyhow::{Context, Result};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    path::Path,
    sync::{Mutex, MutexGuard},
    thread,
    time::{Duration, Instant},
};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

/// Each question starts the agent and sends a request to its server.
const REST: Duration = Duration::from_secs(5 * 60);

#[derive(Default)]
struct Known {
    /// When Canopy asked last, and the time of the report that it had then.
    asked: Option<(Instant, u32)>,
    limits: Vec<LimitV1>,
}

/// By agent.
static KNOWN: Mutex<BTreeMap<String, Known>> = Mutex::new(BTreeMap::new());

fn known() -> MutexGuard<'static, BTreeMap<String, Known>> {
    KNOWN.lock().unwrap_or_else(|e| e.into_inner())
}

/// Adds the limits of single models to those that the agents reported. This
/// does not wait for an agent: a new answer is there at the next read.
pub fn with_models(mut usage: UsageV1, profile: &Path) -> UsageV1 {
    let connected = usage.claude == "connected";
    for agent in &mut usage.agents {
        if agent.agent == "claude" && !connected {
            continue;
        }
        let mut all = known();
        let known = all.entry(agent.agent.clone()).or_default();
        agent.limits.extend(known.limits.iter().cloned());
        if due(known.asked, agent.updated) {
            known.asked = Some((Instant::now(), agent.updated));
            let (provider, profile) = (agent.agent.clone(), profile.to_owned());
            thread::spawn(move || {
                // An older agent, or one without a connection, has no answer.
                // The last one stays.
                if let Ok(limits) = ask(&provider, &profile) {
                    self::known().entry(provider).or_default().limits = limits;
                }
            });
        }
    }
    usage
}

/// Limits change only when the agent works, and then it reports again.
fn due(asked: Option<(Instant, u32)>, updated: u32) -> bool {
    asked.is_none_or(|(at, had)| updated != had && at.elapsed() >= REST)
}

fn ask(provider: &str, cwd: &Path) -> Result<Vec<LimitV1>> {
    let agent = agents::find(provider)?;
    if provider == "claude" {
        // Without `skip_behaviors` Claude Code also studies every session log.
        let request = json!({"subtype": "get_usage", "skip_behaviors": true});
        of_claude(&agents::ask_claude(&agent, cwd, &[], request)?)
    } else {
        let params = json!({"excludeResetCreditDetails": true});
        of_codex(&agents::ask_codex(
            &agent,
            cwd,
            "account/rateLimits/read",
            params,
        )?)
    }
    .context("no limits in the answer")
}

fn of_claude(answer: &Value) -> Option<Vec<LimitV1>> {
    let limits = answer["rate_limits"]["limits"].as_array()?;
    let of_model = |limit: &Value| {
        Some(LimitV1 {
            model: Some(limit["scope"]["model"]["display_name"].as_str()?.into()),
            minutes: match limit["group"].as_str() {
                Some("session") => Some(300),
                Some("weekly") => Some(10080),
                _ => None,
            },
            used: percent(&limit["percent"])?,
            resets_at: limit["resets_at"]
                .as_str()
                .and_then(|at| OffsetDateTime::parse(at, &Rfc3339).ok())
                .and_then(|at| at.unix_timestamp().try_into().ok()),
        })
    };
    Some(limits.iter().filter_map(of_model).collect())
}

/// Codex gives each limit an identifier, and says which one is for all models.
fn of_codex(answer: &Value) -> Option<Vec<LimitV1>> {
    let all = answer["rateLimits"]["limitId"].as_str()?;
    let limits = answer["rateLimitsByLimitId"].as_object()?;
    let of_model = |(id, limit): (&String, &Value)| {
        let model = limit["limitName"].as_str().unwrap_or(id).to_owned();
        ["primary", "secondary"].map(|name| {
            let window = &limit[name];
            Some(LimitV1 {
                model: Some(model.clone()),
                minutes: whole(&window["windowDurationMins"]),
                used: percent(&window["usedPercent"])?,
                resets_at: whole(&window["resetsAt"]),
            })
        })
    };
    let of_models = limits.iter().filter(|(id, _)| *id != all);
    Some(of_models.flat_map(of_model).flatten().collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn of(model: &str, minutes: Option<u32>, used: f32) -> LimitV1 {
        LimitV1 {
            model: Some(model.into()),
            minutes,
            used,
            resets_at: Some(1_798_444_800),
        }
    }

    #[test]
    fn a_limit_of_a_model_has_the_name_that_claude_code_gives_it() {
        let limit = |group: &str, percent: u32, scope: Value| {
            json!({"group": group, "percent": percent, "scope": scope,
                "resets_at": "2026-12-28T08:00:00.5+00:00"})
        };
        let model = |name: &str| json!({"model": {"id": null, "display_name": name}});
        let answer = |limits: Vec<Value>| json!({"rate_limits": {"limits": limits}});
        let found = of_claude(&answer(vec![
            limit("session", 35, Value::Null),
            limit("weekly", 42, Value::Null),
            limit("weekly", 38, model("Fable")),
            limit("session", 7, model("A model of next year")),
            limit("monthly", 8, model("A model of next year")),
            limit("weekly", 9, json!({"model": null, "surface": "cowork"})),
        ]));
        assert_eq!(
            found.unwrap(),
            [
                of("Fable", Some(10080), 38.0),
                of("A model of next year", Some(300), 7.0),
                of("A model of next year", None, 8.0),
            ]
        );
        // A model that lost its limit goes. No answer is not the same.
        assert_eq!(of_claude(&answer(vec![])), Some(vec![]));
        assert_eq!(of_claude(&json!({"rate_limits": null})), None);
    }

    #[test]
    fn a_limit_of_a_model_has_the_name_that_codex_gives_it() {
        let window = |used: u32, minutes: Value| {
            json!({"usedPercent": used, "windowDurationMins": minutes,
                "resetsAt": 1_798_444_800})
        };
        let general = json!({"limitId": "codex", "limitName": null,
            "primary": window(1, json!(10080)), "secondary": null});
        let found = of_codex(&json!({"rateLimits": general, "rateLimitsByLimitId": {
            "codex": general,
            "codex_a": {"limitName": "GPT-Next", "primary": window(20, json!(300)),
                "secondary": window(30, json!(10080))},
            "codex_b": {"limitName": null, "primary": window(40, Value::Null)},
        }}));
        assert_eq!(
            found.unwrap(),
            [
                of("GPT-Next", Some(300), 20.0),
                of("GPT-Next", Some(10080), 30.0),
                of("codex_b", None, 40.0),
            ]
        );
        let only = json!({"rateLimits": general, "rateLimitsByLimitId": {"codex": general}});
        assert_eq!(of_codex(&only), Some(vec![]));
        // An error, and a Codex that does not list its limits.
        assert_eq!(of_codex(&Value::Null), None);
        assert_eq!(of_codex(&json!({"rateLimits": general})), None);
    }

    #[test]
    fn an_agent_is_asked_after_new_work_and_a_rest() {
        let now = Instant::now();
        assert!(due(None, 10));
        assert!(!due(Some((now, 10)), 11));
        if let Some(earlier) = now.checked_sub(REST) {
            assert!(due(Some((earlier, 10)), 11));
            assert!(!due(Some((earlier, 10)), 10));
        }
    }
}
