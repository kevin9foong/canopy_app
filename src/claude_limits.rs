//! The limits that Claude Code has for one model. The status line does not get
//! them, so Canopy asks Claude Code, which reads them from the account. The
//! answer names the models, so Canopy knows none by name.
use crate::{
    agents,
    usage::{percent, LimitV1, UsageV1},
};
use anyhow::{Context, Result};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

/// Each question starts Claude Code and sends a request to its server.
const REST: Duration = Duration::from_secs(5 * 60);

struct Known {
    /// When Canopy asked last, and the time of the report that it had then.
    asked: Option<(Instant, u32)>,
    limits: Vec<LimitV1>,
}

static KNOWN: Mutex<Known> = Mutex::new(Known {
    asked: None,
    limits: Vec::new(),
});

fn known() -> std::sync::MutexGuard<'static, Known> {
    KNOWN.lock().unwrap_or_else(|e| e.into_inner())
}

/// Adds the limits of single models to those that Claude Code reported. This
/// does not wait for Claude Code: a new answer is there at the next read.
pub fn with_models(mut usage: UsageV1, profile: &Path) -> UsageV1 {
    if usage.claude != "connected" {
        return usage;
    }
    let Some(claude) = usage.agents.iter_mut().find(|a| a.agent == "claude") else {
        return usage;
    };
    let mut known = known();
    claude.limits.extend(known.limits.iter().cloned());
    if due(known.asked, claude.updated) {
        known.asked = Some((Instant::now(), claude.updated));
        let profile = profile.to_owned();
        thread::spawn(move || refresh(profile));
    }
    usage
}

/// Limits change only when Claude Code works, and then it reports again.
fn due(asked: Option<(Instant, u32)>, updated: u32) -> bool {
    asked.is_none_or(|(at, had)| updated != had && at.elapsed() >= REST)
}

fn refresh(profile: PathBuf) {
    let ask = || -> Result<Vec<LimitV1>> {
        // Without `skip_behaviors` Claude Code also studies every session log.
        let request = json!({"subtype": "get_usage", "skip_behaviors": true});
        let answer = agents::ask_claude(&agents::find("claude")?, &profile, request)?;
        of_models(&answer).context("no limits in the answer")
    };
    // An older Claude Code, or one without a connection, has no answer. The
    // last one stays.
    if let Ok(limits) = ask() {
        known().limits = limits;
    }
}

fn of_models(answer: &Value) -> Option<Vec<LimitV1>> {
    let limits = answer["rate_limits"]["limits"].as_array()?;
    let of_model = |limit: &Value| {
        Some(LimitV1 {
            model: Some(limit["scope"]["model"]["display_name"].as_str()?.into()),
            minutes: match limit["group"].as_str()? {
                "session" => 300,
                "weekly" => 10080,
                _ => return None,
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_limit_of_a_model_has_the_name_that_claude_code_gives_it() {
        let limit = |group: &str, percent: u32, scope: Value| {
            json!({"group": group, "percent": percent, "scope": scope,
                "resets_at": "2026-12-28T08:00:00.5+00:00"})
        };
        let model = |name: &str| json!({"model": {"id": null, "display_name": name}});
        let answer = |limits: Vec<Value>| json!({"rate_limits": {"limits": limits}});
        let found = of_models(&answer(vec![
            limit("session", 35, Value::Null),
            limit("weekly", 42, Value::Null),
            limit("weekly", 38, model("Fable")),
            limit("session", 7, model("A model of next year")),
            limit("weekly", 9, json!({"model": null, "surface": "cowork"})),
        ]))
        .unwrap();
        let of = |name: &str, minutes, used| LimitV1 {
            model: Some(name.into()),
            minutes,
            used,
            resets_at: Some(1_798_444_800),
        };
        assert_eq!(
            found,
            [
                of("Fable", 10080, 38.0),
                of("A model of next year", 300, 7.0)
            ]
        );
        // A model that lost its limit goes. No answer is not the same.
        assert_eq!(of_models(&answer(vec![])), Some(vec![]));
        assert_eq!(of_models(&json!({"rate_limits": null})), None);
    }

    #[test]
    fn claude_code_is_asked_after_new_work_and_a_rest() {
        let now = Instant::now();
        assert!(due(None, 10));
        assert!(!due(Some((now, 10)), 11));
        if let Some(earlier) = now.checked_sub(REST) {
            assert!(due(Some((earlier, 10)), 11));
            assert!(!due(Some((earlier, 10)), 10));
        }
    }
}
