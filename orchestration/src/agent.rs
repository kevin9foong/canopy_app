//! What an agent did for a task, and the result that it makes.
use canopy_scheduler::{Outcome, Status};

const MAX_ANSWER: usize = 64 * 1024;

#[derive(Debug, Clone, PartialEq)]
pub enum End {
    Done,
    Failed(String),
    /// A person stopped the task.
    Cancelled,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AgentReport {
    /// The session that can go on later. Empty when it is not known.
    pub session: String,
    /// What the agent wrote last.
    pub answer: Option<String>,
    pub end: End,
}

impl AgentReport {
    pub fn failed(why: impl Into<String>) -> Self {
        Self {
            session: String::new(),
            answer: None,
            end: End::Failed(why.into()),
        }
    }

    pub(crate) fn outcome(&self, finished_ms: i64) -> Outcome {
        let (status, error) = match &self.end {
            End::Done => (Status::Succeeded, None),
            End::Failed(why) => (Status::Failed, Some(why.as_str())),
            End::Cancelled => (Status::Cancelled, None),
        };
        let answer = self.answer.as_deref().filter(|a| !a.trim().is_empty());
        let outputs = [("output", answer), ("error", error)]
            .into_iter()
            .filter_map(|(name, text)| {
                let text = text?;
                let end = text.floor_char_boundary(MAX_ANSWER);
                Some((name.to_owned(), text[..end].replace('\0', "")))
            })
            .collect();
        Outcome {
            finished_ms,
            status,
            outputs,
            evidence: Vec::new(),
            artifacts: Vec::new(),
            provider_turn: None,
            checks: Default::default(),
        }
    }
}
