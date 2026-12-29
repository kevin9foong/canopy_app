use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

pub type Id = i64;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Key {
    pub task: Id,
    pub revision: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum Target {
    New,
    Existing(String),
    Continue(Id),
    Resume(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Input {
    pub source: Id,
    pub output: String,
}

/// `[Image #1]` in the instruction is the place of image number 1.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Image {
    pub number: u32,
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Task {
    pub title: String,
    pub instruction: String,
    /// Images that go to the agent with the instruction.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<Image>,
    pub project: String,
    pub cwd: String,
    pub provider: String,
    /// The model and the effort of the agent, in the agent's own words. Empty
    /// for what the person set in the agent.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub model: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub effort: String,
    pub target: Target,
    pub dependencies: Vec<Id>,
    pub inputs: BTreeMap<String, Input>,
    /// What the last message of the agent must hold for the tasks after it.
    /// Empty for the usual summary.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub pass_on: String,
    /// The tasks before this one that only set its turn. It does not get what
    /// they answered. An ID that it does not wait for changes nothing.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ignores: Vec<Id>,
    pub workspace: Option<Id>,
    pub checks: Vec<String>,
    pub retries: u8,
    pub timeout_ms: u64,
}
impl Task {
    pub fn new(title: &str, instruction: &str) -> Self {
        Self {
            title: title.into(),
            instruction: instruction.into(),
            images: vec![],
            project: String::new(),
            cwd: String::new(),
            provider: "shell".into(),
            model: String::new(),
            effort: String::new(),
            target: Target::New,
            dependencies: vec![],
            inputs: BTreeMap::new(),
            pass_on: String::new(),
            ignores: vec![],
            workspace: None,
            checks: vec![],
            retries: 0,
            timeout_ms: 300_000,
        }
    }
    pub fn prerequisites(&self) -> BTreeSet<Id> {
        self.dependencies
            .iter()
            .copied()
            .chain(self.inputs.values().map(|i| i.source))
            .chain(self.workspace)
            .chain(match self.target {
                Target::Continue(id) => Some(id),
                _ => None,
            })
            .collect()
    }
    /// A command gets no text from the tasks before it.
    pub fn takes_result_of(&self, source: Id) -> bool {
        self.provider != "shell"
            && (self.inputs.values().any(|input| input.source == source)
                || (self.dependencies.contains(&source) && !self.ignores.contains(&source)))
    }
    pub fn validate(&self) -> Result<()> {
        ensure!(
            !self.title.trim().is_empty()
                && !self.instruction.trim().is_empty()
                && !self.provider.trim().is_empty(),
            "Incomplete task"
        );
        ensure!(
            self.timeout_ms > 0 && self.timeout_ms <= i64::MAX as u64,
            "Invalid task limits"
        );
        ensure!(
            self.prerequisites().iter().all(|id| *id > 0),
            "Invalid prerequisite"
        );
        ensure!(
            self.inputs
                .iter()
                .all(|(k, v)| !k.trim().is_empty() && !v.output.trim().is_empty()),
            "Invalid input binding"
        );
        ensure!(
            self.checks.iter().all(|c| !c.trim().is_empty()),
            "Empty check"
        );
        if let Target::Existing(s) | Target::Resume(s) = &self.target {
            ensure!(!s.trim().is_empty(), "Missing target");
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    pub ordered: Vec<Key>,
    pub concurrency: u16,
    /// Prerequisite task to explicitly pinned prior attempt.
    pub reuse: BTreeMap<Id, Id>,
}
impl Selection {
    pub fn new(ordered: Vec<Key>) -> Self {
        Self {
            ordered,
            concurrency: 1,
            reuse: BTreeMap::new(),
        }
    }
    pub fn validate(&self) -> Result<()> {
        ensure!(
            !self.ordered.is_empty() && self.concurrency > 0,
            "Empty selection or zero capacity"
        );
        let mut seen = BTreeSet::new();
        ensure!(
            self.ordered
                .iter()
                .all(|k| k.task > 0 && k.revision > 0 && seen.insert(k.task)),
            "Invalid or duplicate selection"
        );
        ensure!(
            self.reuse
                .iter()
                .all(|(task, attempt)| *task > 0 && *attempt > 0 && !seen.contains(task)),
            "Invalid reuse"
        );
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Attempt {
    pub run: Id,
    pub key: Key,
    pub started_ms: i64,
    pub resolved_inputs: BTreeMap<String, Id>,
    pub session: Option<String>,
}
impl Attempt {
    pub fn new(run: Id, key: Key, started_ms: i64) -> Self {
        Self {
            run,
            key,
            started_ms,
            resolved_inputs: BTreeMap::new(),
            session: None,
        }
    }
    pub fn validate(&self) -> Result<()> {
        ensure!(
            self.started_ms >= 0 && self.run > 0 && self.key.task > 0 && self.key.revision > 0,
            "Invalid attempt"
        );
        ensure!(
            self.resolved_inputs
                .iter()
                .all(|(k, id)| !k.trim().is_empty() && *id > 0),
            "Invalid resolved input"
        );
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum Status {
    Succeeded,
    Failed,
    Cancelled,
    Interrupted,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Outcome {
    pub finished_ms: i64,
    pub status: Status,
    pub outputs: BTreeMap<String, String>,
    pub checks: BTreeMap<String, bool>,
    pub artifacts: Vec<String>,
    pub evidence: Vec<String>,
    pub provider_turn: Option<String>,
}
impl Outcome {
    pub fn success(finished_ms: i64, output: &str) -> Self {
        Self {
            finished_ms,
            status: Status::Succeeded,
            outputs: BTreeMap::from([("output".to_owned(), output.to_owned())]),
            checks: BTreeMap::new(),
            artifacts: vec![],
            evidence: vec![],
            provider_turn: None,
        }
    }
    pub fn validate(&self) -> Result<()> {
        ensure!(
            self.finished_ms >= 0
                && self
                    .outputs
                    .keys()
                    .chain(self.checks.keys())
                    .all(|k| !k.trim().is_empty()),
            "Invalid result"
        );
        ensure!(
            self.status != Status::Succeeded || self.checks.values().all(|v| *v),
            "Failed check on successful result"
        );
        Ok(())
    }
}
