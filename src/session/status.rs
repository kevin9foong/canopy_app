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
    // The program that reports, until the shell shows its prompt again.
    agent: Option<String>,
    doing: Option<String>,
    // A look does not change these two.
    turns: u32,
    last: Option<End>,
    // The agent that is there now ended a turn.
    tried: bool,
}

/// How a piece of work ended.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum End {
    Done,
    /// The program reported an error.
    Error,
    /// The program left before its work was done.
    Left,
    /// A command of the shell ended, with its exit code when the shell told.
    Command(Option<i32>),
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Now {
    Rest,
    Working,
    Blocked,
}

/// What a terminal does. A turn is a piece of work that ended: a turn of an
/// agent, or a command of the shell.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Clone, Debug, PartialEq)]
pub struct Work {
    pub now: Now,
    /// "claude", "codex", or the name that another program gave.
    pub agent: Option<String>,
    /// The words of the program about what it does now.
    pub doing: Option<String>,
    pub turns: u32,
    pub last: Option<End>,
    /// The last turn is of the agent that is there now, or of a command that
    /// ended and that no view has shown since.
    pub fresh: bool,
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

    #[cfg(target_os = "macos")]
    pub(super) fn has_agent(&self) -> bool {
        self.agent.is_some()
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

    pub(super) fn work(&self) -> Work {
        let shell = self.running.is_some() && self.agent.is_none();
        let now = if self.blocked() {
            Now::Blocked
        } else if shell || self.any(State::Working) {
            Now::Working
        } else {
            Now::Rest
        };
        Work {
            now,
            agent: self.agent.clone(),
            doing: self.doing.clone().filter(|_| now != Now::Rest),
            turns: self.turns,
            last: self.last,
            fresh: match self.agent {
                Some(_) => self.tried,
                None => self.turns > 0 && (self.done() || self.failed()),
            },
        }
    }

    fn end(&mut self, end: End) {
        self.turns = self.turns.wrapping_add(1);
        self.last = Some(end);
        self.tried = true;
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
        let mut parts = text.split(|b| *b == b';');
        match parts.next() {
            Some(b"C") => {
                self.running = Some(Instant::now());
                self.ended = false;
            }
            // A prompt, or the end of a command: the program that made these
            // records is gone.
            Some(b"A" | b"D") => {
                let busy = self.work().now != Now::Rest;
                if self.running.take().is_some() {
                    self.ended = true;
                    if self.agent.is_none() {
                        let code = parts.next().and_then(|code| std::str::from_utf8(code).ok());
                        self.end(End::Command(code.and_then(|code| code.parse().ok())));
                    } else if busy {
                        self.end(End::Left);
                    }
                }
                self.agent = None;
                self.doing = None;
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
        let (mut state, mut id, mut app, mut msg) = (None, None, None, None);
        for (key, value) in text.split(':').filter_map(|pair| pair.split_once('=')) {
            match key.trim() {
                "state" => state = Some(value.trim()),
                "id" => id = Some(value.trim()),
                "app" => app = Some(value.trim()),
                "msg" => msg = words(value.trim()),
                _ => {}
            }
        }
        if !id.is_none_or(is_id) {
            return;
        }
        let busy = self.work().now != Now::Rest;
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
        let app = match app {
            Some("claude-code") => Some("claude"),
            Some(other) if is_id(other) => Some(other),
            _ => None,
        };
        if self.agent.is_none() {
            self.tried = false;
        }
        // A report without a name is of the program that gave one before.
        if app.is_some() || self.agent.is_none() {
            self.agent = Some(app.unwrap_or("shell").to_owned());
        }
        if id.is_empty() {
            self.doing = msg;
        }
        if state.is_some_and(State::is_over) && busy && self.work().now == Now::Rest {
            self.end(match state {
                Some(State::Failed) => End::Error,
                _ => End::Done,
            });
        }
    }
}

/// The text of `msg`, which is Base64.
fn words(value: &str) -> Option<String> {
    use base64::prelude::{Engine, BASE64_STANDARD};
    super::control::label(&BASE64_STANDARD.decode(value).ok()?)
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
    fn each_piece_of_work_ends_once_and_says_how() {
        let mut status = Status::default();
        let mut check = |report: &str, now: Now, turns: u32, last: Option<End>| {
            match report.split_once(' ') {
                Some((_, mark)) => status.mark(mark.as_bytes()),
                None => status.report(report.as_bytes()),
            }
            status.seen();
            let work = status.work();
            assert_eq!(
                (work.now, work.turns, work.last),
                (now, turns, last),
                "{report}"
            );
            work
        };
        let (rest, working, blocked) = (Now::Rest, Now::Working, Now::Blocked);
        check("mark A", rest, 0, None);
        // A command of the shell, and Enter on an empty line.
        check("mark C", working, 0, None);
        let failed = Some(End::Command(Some(2)));
        check("mark D;2", rest, 1, failed);
        check("mark A", rest, 1, failed);
        check("mark D;0", rest, 1, failed);
        // An agent at its prompt does no work, although it runs.
        check("mark C", working, 1, failed);
        check("state=idle:app=claude-code", rest, 1, failed);
        let work = check(
            "state=working:app=claude-code:msg=V2FpdGluZw==",
            working,
            1,
            failed,
        );
        assert_eq!(
            (work.agent.as_deref(), work.doing.as_deref()),
            (Some("claude"), Some("Waiting"))
        );
        check(
            "state=blocked:app=claude-code:kind=permission",
            blocked,
            1,
            failed,
        );
        check("state=working:id=child", blocked, 1, failed);
        // The work of a child goes on after the turn.
        check("state=done", working, 1, failed);
        check("state=done:id=child", rest, 2, Some(End::Done));
        check("state=done", rest, 2, Some(End::Done));
        check("state=working", working, 2, Some(End::Done));
        check("state=error", rest, 3, Some(End::Error));
        // A person stopped it, and then closed it at rest and at work.
        check("state=working", working, 3, Some(End::Error));
        check("state=idle", rest, 3, Some(End::Error));
        check("mark D;0", rest, 3, Some(End::Error));
        check("mark C", working, 3, Some(End::Error));
        check("state=working:app=codex", working, 3, Some(End::Error));
        let work = check("mark A", rest, 4, Some(End::Left));
        assert_eq!(work.agent, None);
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
