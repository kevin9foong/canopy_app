#[cfg(unix)]
use std::time::Duration;
use std::time::Instant;

/// What the programs in a terminal say about their work. A tab shows three
/// things from it: that work goes on, that work is done, and that a program
/// waits for a person.
///
/// Programs report with OSC 7501, the Program Status Protocol:
/// https://www.superlogical.com/rex/docs/build/program-status
/// A shell says that a command started and ended with the marks OSC 133 C and
/// A.
#[derive(Default)]
pub(super) struct Status {
    // One record for each id, the least recently updated first. The root
    // record has an empty id.
    records: Vec<(String, State)>,
    // When the command that the shell runs started, and whether a command
    // ended that no view has shown.
    running: Option<Instant>,
    ended: bool,
}

#[derive(Clone, Copy, PartialEq)]
enum State {
    Working,
    Blocked,
    Done,
    /// The work stopped with an error, such as a limit or a lost network.
    Failed,
}

impl State {
    fn is_over(self) -> bool {
        matches!(self, State::Done | State::Failed)
    }
}

const RECORDS: usize = 256;

impl Status {
    /// A program says that it works. A command that runs does not count here,
    /// because the shell runs one also while an agent in it is idle.
    pub(super) fn working(&self) -> bool {
        self.any(State::Working)
    }

    /// How long the shell has run its command.
    #[cfg(unix)]
    pub(super) fn command(&self) -> Option<Duration> {
        self.running.map(|start| start.elapsed())
    }

    /// Work ended since the last look at the terminal, and none goes on.
    pub(super) fn done(&self) -> bool {
        (self.ended || self.any(State::Done)) && !self.working()
    }

    /// A program cannot go on until a person acts.
    pub(super) fn blocked(&self) -> bool {
        self.any(State::Blocked)
    }

    /// Work stopped with an error since the last look at the terminal, and
    /// none goes on. A person has to start it again.
    pub(super) fn failed(&self) -> bool {
        self.any(State::Failed) && !self.any(State::Working)
    }

    fn any(&self, state: State) -> bool {
        self.records.iter().any(|(_, one)| *one == state)
    }

    /// A view showed the terminal. A program that waits for an answer still
    /// waits after a look.
    pub(super) fn seen(&mut self) {
        self.ended = false;
        self.records.retain(|(_, state)| !state.is_over());
    }

    /// A full reset of the terminal.
    pub(super) fn reset(&mut self) {
        self.records.clear();
    }

    /// The text of OSC 133 after its number.
    pub(super) fn mark(&mut self, text: &[u8]) {
        match text.split(|b| *b == b';').next() {
            Some(b"C") => {
                self.running = Some(Instant::now());
                self.ended = false;
            }
            // A prompt: the program that made these records is gone.
            Some(b"A") => {
                self.ended |= self.running.take().is_some();
                self.records.retain(|(_, state)| state.is_over());
            }
            _ => {}
        }
    }

    /// The text of OSC 7501 after its number.
    pub(super) fn report(&mut self, text: &[u8]) {
        let Ok(text) = std::str::from_utf8(text) else {
            return;
        };
        let (mut state, mut id) = (None, None);
        for (key, value) in text.split(':').filter_map(|pair| pair.split_once('=')) {
            match key.trim() {
                "state" => state = Some(value.trim()),
                "id" => id = Some(value.trim()),
                _ => {}
            }
        }
        if !id.is_none_or(is_id) {
            return;
        }
        let state = match state {
            Some("working") => Some(State::Working),
            Some("blocked") => Some(State::Blocked),
            Some("done") => Some(State::Done),
            Some("error") => Some(State::Failed),
            Some("idle") => None,
            Some("clear") => {
                self.records.retain(|(one, _)| !is_under(one, id));
                return;
            }
            // A state of a later revision says nothing here.
            _ => return,
        };
        let id = id.unwrap_or_default();
        self.records.retain(|(one, _)| one != id);
        if let Some(state) = state {
            if self.records.len() == RECORDS {
                self.records.remove(0);
            }
            self.records.push((id.to_owned(), state));
        }
    }
}

fn is_id(id: &str) -> bool {
    let segment = |part: &str| {
        (1..=32).contains(&part.len())
            && part
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_.+-".contains(&b))
    };
    id.len() <= 128 && id.split('/').count() <= 8 && id.split('/').all(segment)
}

// Every record is under the root.
fn is_under(id: &str, parent: Option<&str>) -> bool {
    parent.is_none_or(|parent| {
        id.strip_prefix(parent)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn after(reports: &[&str]) -> (bool, bool) {
        let mut status = Status::default();
        for report in reports {
            status.report(report.as_bytes());
        }
        (status.done(), status.blocked())
    }

    #[test]
    fn a_turn_of_an_agent_shows_when_it_works_and_waits_and_ends() {
        // As Claude Code 2.1.354 sends them.
        let mut status = Status::default();
        for (report, working, done, blocked) in [
            ("?", false, false, false),
            ("state=idle:app=claude-code", false, false, false),
            ("state=working:app=claude-code", true, false, false),
            (
                "state=blocked:app=claude-code:kind=permission:msg=YXBwcm92ZQ==",
                false,
                false,
                true,
            ),
            ("state=working:app=claude-code", true, false, false),
            ("state=done:app=claude-code", false, true, false),
        ] {
            status.report(report.as_bytes());
            assert_eq!(
                (status.working(), status.done(), status.blocked()),
                (working, done, blocked),
                "{report}"
            );
        }
        status.seen();
        assert!(!status.done());
    }

    #[test]
    fn a_look_does_not_answer_a_program_that_waits() {
        let mut status = Status::default();
        status.report(b"state=blocked:kind=question");
        status.seen();
        assert!(status.blocked());
    }

    #[test]
    fn a_turn_that_fails_needs_a_person_until_a_look() {
        // As Claude Code 2.1.354 and Codex 0.180.0 send a request that the
        // server refuses.
        for report in [
            "state=error:app=claude-code:msg=QVBJ",
            "state=error:app=codex",
        ] {
            let mut status = Status::default();
            status.report(b"state=working");
            status.report(report.as_bytes());
            assert!(status.failed() && !status.done(), "{report}");
            // The agent can leave after it. The shell then shows its prompt.
            status.mark(b"A");
            assert!(status.failed(), "{report}");
            status.seen();
            assert!(!status.failed() && !status.done(), "{report}");
        }
        // The rest of the work goes on, or the agent tries again.
        let mut status = Status::default();
        status.report(b"state=error:id=a");
        status.report(b"state=working");
        assert!(!status.failed());
    }

    #[test]
    fn a_task_that_ends_waits_for_the_rest_of_the_work() {
        assert_eq!(after(&["state=working", "state=done:id=a"]), (false, false));
        assert_eq!(
            after(&["state=working", "state=done:id=a", "state=idle"]),
            (true, false)
        );
    }

    #[test]
    fn clear_takes_a_record_and_the_records_under_it() {
        let blocked = ["state=blocked:id=start/trust", "state=blocked:id=starter"];
        let with = |last| after(&[blocked[0], blocked[1], last]).1;
        assert!(with("state=clear:id=start"));
        assert!(!with("state=clear"));
        assert!(!after(&[blocked[0], "state=clear:id=start"]).1);
        assert!(after(&[blocked[1], "state=clear:id=start"]).1);
    }

    #[test]
    fn a_report_that_is_not_understood_changes_nothing() {
        for report in [
            "",
            "id=a",
            "state=paused",
            "state=working:id=",
            "state=working:id=a//b",
            "state=working:id=a b",
        ] {
            assert_eq!(after(&["state=done", report]), (true, false), "{report}");
        }
        assert_eq!(after(&["new=1:junk:state=done"]), (true, false));
    }

    #[test]
    fn the_oldest_record_goes_when_there_are_too_many() {
        let mut status = Status::default();
        status.report(b"state=blocked:id=first");
        for i in 0..RECORDS {
            status.report(format!("state=working:id=n{i}").as_bytes());
        }
        assert_eq!(status.records.len(), RECORDS);
        assert!(!status.blocked());
    }

    #[test]
    fn a_prompt_after_a_command_is_done_and_ends_what_it_reported() {
        let mut status = Status::default();
        // The first prompt of a shell is not news.
        status.mark(b"A");
        assert!(!status.done());
        status.mark(b"C");
        assert!(!status.working());
        status.report(b"state=blocked");
        status.report(b"state=working:id=a");
        assert!(status.working() && !status.done());
        status.mark(b"A;cl=m");
        assert!(status.done() && !status.blocked() && !status.working());
        // The next command starts before anyone looks.
        status.mark(b"C");
        assert!(!status.done());
    }
}
