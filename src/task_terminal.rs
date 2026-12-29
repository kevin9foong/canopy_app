//! Runs a task in a terminal of the workspace, as a person would, and waits for
//! the end of the command or of the turn of the agent. A person can type in
//! that terminal at any time. A terminal that is already open can be a task in
//! the same way.
use crate::{
    agents,
    launch::Program,
    queue::Doing,
    registry::Registry,
    session::{End as Last, Now, Session, Work},
    usage::Sources,
};
use canopy_orchestration::{AgentReport, End, Prompt, ShellReport};
use canopy_scheduler::{Id, Task};
use std::{
    collections::BTreeMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, MutexGuard,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const LOOK: Duration = Duration::from_millis(150);
/// An agent can start its next turn by itself, such as for a message that
/// waited.
const SETTLE: Duration = Duration::from_secs(1);
/// How long a program gets to end its work before its terminal ends.
const PATIENCE: Duration = Duration::from_secs(3);
/// A command that reads the keys itself after this time waits for a person.
const ASKS: Duration = Duration::from_secs(2);
/// How long a session log can stay behind the screen.
const LOG_WAIT: Duration = Duration::from_secs(3);

/// The terminal of a task.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bound {
    pub pane: u32,
    /// The turns that ended there before the work that the task waits for.
    pub turns: u32,
    /// The agent that does the work. Other work there is not of this task.
    pub agent: Option<&'static str>,
    /// Canopy opened it for the task, so it also ends it.
    pub own: bool,
    /// The task takes the work that goes on there. It does not start a new
    /// agent.
    pub follow: bool,
}

impl Bound {
    pub fn resumed(pane: u32, provider: &str) -> Self {
        Self {
            pane,
            turns: 0,
            agent: agent_of(provider),
            own: true,
            follow: false,
        }
    }

    /// Canopy runs the command of the task here. What a person types after it
    /// is not of the task.
    pub fn command(&self) -> bool {
        self.own && self.agent.is_none()
    }
}

/// The agent that a task waits for, or none when any command will do.
pub fn agent_of(provider: &str) -> Option<&'static str> {
    ["claude", "codex"]
        .into_iter()
        .find(|name| *name == provider)
}

pub struct Terminals {
    pub registry: Arc<Registry>,
    pub sources: Option<Sources>,
    bound: Mutex<BTreeMap<Id, Bound>>,
    doing: Mutex<BTreeMap<Id, Doing>>,
    pub closing: AtomicBool,
}

impl Terminals {
    pub fn new(registry: Arc<Registry>, sources: Option<Sources>) -> Self {
        Self {
            registry,
            sources,
            bound: Mutex::default(),
            doing: Mutex::default(),
            closing: AtomicBool::new(false),
        }
    }

    pub fn bound(&self) -> MutexGuard<'_, BTreeMap<Id, Bound>> {
        self.bound.lock().unwrap()
    }

    /// What the agent of each attempt does now.
    pub fn doing(&self) -> BTreeMap<Id, Doing> {
        self.doing.lock().unwrap().clone()
    }

    /// Whether there is work in the terminal of a task that is not a part of
    /// its result. Nothing when that terminal is not of the task anymore.
    pub fn news(&self, bound: Bound) -> Option<bool> {
        let work = self.registry.work(bound.pane)?;
        let (rests, same) = (work.now == Now::Rest, work.turns == bound.turns);
        if bound.agent.is_some() && work.agent.as_deref() != bound.agent {
            let starts = bound.turns == 0;
            return (same && (rests || starts)).then_some(false);
        }
        Some(!rests || !same)
    }

    /// Only a terminal still waiting for its turn can let the Mac sleep.
    /// Once the turn ends, watch waits for SETTLE and run collects the result.
    /// Keep the request through both, until the queue removes the live task.
    pub fn waiting_for_turn(&self, id: Id) -> bool {
        let bound = self.bound().get(&id).copied();
        bound.is_some_and(|bound| {
            bound.follow
                && self
                    .registry
                    .work(bound.pane)
                    .is_some_and(|work| work.now == Now::Rest && work.turns == bound.turns)
        })
    }

    /// Nothing goes on in the terminal of this task.
    pub fn rests(&self, id: Id) -> bool {
        let bound = self.bound().get(&id).copied();
        let work = bound.and_then(|bound| self.registry.work(bound.pane));
        work.is_none_or(|work| work.now == Now::Rest)
    }

    fn open(&self, task: &Task, window: Option<u32>, args: Vec<String>) -> anyhow::Result<u32> {
        self.start(task, window, &Self::program(&task.provider, args)?)
    }

    fn program(provider: &str, args: Vec<String>) -> anyhow::Result<Program> {
        let agent = agents::find(provider)?;
        let stay = agents::stay(provider, &agent);
        Ok(Program {
            args: std::iter::once(agent.exe.into())
                .chain(stay.map(Into::into))
                .chain(args.into_iter().map(Into::into))
                .collect(),
            path: agent.path,
        })
    }

    pub fn resume(task: &Task, session: &str) -> anyhow::Result<Program> {
        let provider = task.provider.as_str();
        let flag = match provider {
            "claude" => "--resume",
            "codex" => "resume",
            _ => anyhow::bail!("Unknown agent"),
        };
        let mut args = vec![flag.into(), session.into()];
        args.extend(agents::choice(provider, &task.model, &task.effort));
        Self::program(provider, args)
    }

    fn start(&self, task: &Task, window: Option<u32>, program: &Program) -> anyhow::Result<u32> {
        self.registry.open_program(
            window,
            &task.project,
            task.cwd.as_ref(),
            &task.title,
            program,
        )
    }

    /// Runs the command of a task in a terminal and waits for its end. Nothing
    /// when no terminal can open, such as when there are too many.
    pub fn command(
        &self,
        id: Id,
        attempt: Id,
        task: &Task,
        cancel: &AtomicBool,
    ) -> Option<ShellReport> {
        let in_view = self.replace(id);
        // A pager would wait for a key at the end of a page.
        let args = [
            "/usr/bin/env",
            "PAGER=cat",
            "GIT_PAGER=cat",
            "/bin/sh",
            "-c",
            &task.instruction,
        ];
        let program = Program {
            args: args.map(Into::into).to_vec(),
            path: agents::path(),
        };
        let start = Instant::now();
        let pane = self.start(task, None, &program).ok()?;
        if in_view {
            self.registry.show(pane);
        }
        let bound = Bound {
            pane,
            turns: 0,
            agent: None,
            own: true,
            follow: false,
        };
        self.bound().insert(id, bound);
        let limit = Duration::from_millis(task.timeout_ms);
        let mut report = ShellReport::default();
        loop {
            let live = self.registry.work(pane);
            let code = self.registry.of_task(pane, Session::code);
            if matches!(code, Some(Some(_))) {
                break;
            }
            let Some(work) = live else {
                report.cancelled = cancel.load(Ordering::Acquire);
                report.closed = !report.cancelled;
                break;
            };
            report.cancelled = cancel.load(Ordering::Acquire);
            report.timed_out = !report.cancelled && start.elapsed() >= limit;
            if report.cancelled || report.timed_out {
                self.end_command(pane);
                break;
            }
            let asks = work.now == Now::Blocked
                || start.elapsed() > ASKS && self.registry.takes_keys(pane);
            let doing = match asks {
                true => ("waiting", "May wait for your answer".into()),
                false => ("running", String::new()),
            };
            self.doing.lock().unwrap().insert(attempt, doing);
            thread::sleep(LOOK);
        }
        let mut ended = false;
        if let Some(printed) = self.registry.of_task(pane, Session::printed) {
            ended = printed.code.is_some();
            let stopped = report.cancelled || report.timed_out || report.closed;
            report.code = printed.code.filter(|_| !stopped);
            report.stdout = printed.text.into_bytes();
            // The exit code is enough, but a check has to read all of it.
            report.truncated = printed.cut && !task.checks.is_empty();
        }
        // After its time, a command that listens to Ctrl+C leaves its shell to
        // the person. Any other one ends with the terminal.
        if report.cancelled || report.timed_out && !ended {
            self.bound().remove(&id);
            self.registry.end(pane);
        }
        self.doing.lock().unwrap().remove(&attempt);
        Some(report)
    }

    /// Asks a command to end, as a person does with Ctrl+C, and waits for it.
    fn end_command(&self, pane: u32) {
        if self.closing.load(Ordering::Acquire) {
            return;
        }
        self.registry.press(pane, "\x03");
        let start = Instant::now();
        let runs = || self.registry.of_task(pane, Session::code) == Some(None);
        while start.elapsed() < PATIENCE && runs() {
            thread::sleep(LOOK);
        }
    }

    /// The command is done and its result is saved, so nobody needs its
    /// terminal. The person keeps the one that they look at.
    pub fn finished(&self, id: Id) {
        let bound = self.bound().get(&id).copied();
        let Some(bound) = bound.filter(|b| b.command() && !self.registry.in_use(b.pane)) else {
            return;
        };
        self.bound().remove(&id);
        self.close(bound.pane);
    }

    /// Goes on with the session of a task in a new terminal.
    pub fn reopen(&self, id: Id, task: &Task, window: u32, session: &str) -> anyhow::Result<u32> {
        // Two windows can both still show Continue in terminal. Keep the
        // check and the new binding together so only one resumes the session.
        let mut all = self.bound();
        if let Some(bound) = all.get(&id) {
            if self.registry.work(bound.pane).is_some() {
                anyhow::ensure!(
                    self.registry.owns(window, bound.pane),
                    "Its terminal is in another window."
                );
                return Ok(bound.pane);
            }
        }
        let program = Self::resume(task, session)?;
        let pane = self.start(task, Some(window), &program)?;
        all.insert(id, Bound::resumed(pane, &task.provider));
        Ok(pane)
    }

    /// Does the work of one attempt and waits for its end. `earlier` is the
    /// session of the attempt before it.
    pub fn run(
        &self,
        id: Id,
        attempt: Id,
        task: &Task,
        prompt: &Prompt,
        earlier: String,
        cancel: &AtomicBool,
    ) -> AgentReport {
        let old = self.bound().get(&id).copied();
        let (bound, session) = match old {
            Some(bound) if bound.follow => (bound, earlier),
            _ => {
                let in_view = self.replace(id);
                // Only Claude Code takes an ID from Canopy.
                let session = match task.provider.as_str() {
                    "claude" => uuid::Uuid::new_v4().to_string(),
                    _ => String::new(),
                };
                let opened =
                    args(task, &session, prompt).and_then(|args| self.open(task, None, args));
                let pane = match opened {
                    Ok(pane) => pane,
                    Err(error) => return AgentReport::failed(format!("{error:#}")),
                };
                if in_view {
                    self.registry.show(pane);
                }
                let bound = Bound {
                    pane,
                    turns: 0,
                    agent: agent_of(&task.provider),
                    own: true,
                    follow: true,
                };
                self.bound().insert(id, bound);
                (bound, session)
            }
        };
        let start = SystemTime::now();
        let followed = old == Some(bound);
        let (end, last) = self.watch(bound, followed, cancel, |doing| {
            self.doing.lock().unwrap().insert(attempt, doing);
        });
        let mut report = AgentReport {
            session,
            answer: None,
            end,
        };
        let done = report.end == End::Done;
        let stopped = report.end == End::Cancelled;
        // Work that was stopped has a session to go on from.
        let looks = done || bound.own && !self.closing.load(Ordering::Acquire);
        if let Some(last) = last.filter(|_| looks) {
            let agent = last.agent.as_deref().unwrap_or(&task.provider);
            let since = match followed {
                // A turn can end just before the task looks, or long before a
                // person makes a task of it.
                true if report.session.is_empty() => UNIX_EPOCH,
                true => start - Duration::from_secs(5),
                false => start,
            };
            let found = self.answer(bound.pane, agent, &report.session, since);
            if let Some((session, text)) = found {
                report.session = session;
                report.answer = done.then_some(text);
            } else if !done {
                // It said nothing yet.
            } else if let Some((screen, _)) = self.registry.screen(bound.pane) {
                report.answer = Some(screen.trim().to_owned());
            }
        }
        // A terminal that Canopy opened ends with all that its agent started.
        // One that a person works in stays.
        if stopped && bound.own {
            self.bound().remove(&id);
            self.registry.end(bound.pane);
        }
        if let Some(bound) = self.bound().get_mut(&id) {
            bound.follow = false;
            bound.turns = self.registry.work(bound.pane).map_or(0, |work| work.turns);
        }
        self.doing.lock().unwrap().remove(&attempt);
        report
    }

    /// A new run has a new terminal, and the old one goes when it is free. The
    /// session of an agent stays in its history. True when the person looked at the one that went, so
    /// that they get the new one and not the tab beside it.
    fn replace(&self, id: Id) -> bool {
        let Some(old) = self.bound().remove(&id) else {
            return false;
        };
        let goes = self.free(old);
        let in_view = goes && self.registry.in_use(old.pane);
        if goes {
            self.close(old.pane);
        }
        in_view
    }

    fn close(&self, pane: u32) {
        self.registry.end(pane);
        let _ = self.registry.close(pane);
    }

    /// The task has nothing left to do in its terminal, and the person started
    /// nothing else there.
    fn free(&self, bound: Bound) -> bool {
        self.registry.work(bound.pane).is_some_and(|work| {
            let own = !bound.command() && work.agent.is_some();
            work.now == Now::Rest && (own || !self.registry.runs(bound.pane))
        })
    }

    /// The task is removed. Its terminal goes too when nothing runs there. One
    /// that the person opened stays.
    pub fn forget(&self, id: Id) {
        let bound = self.bound().remove(&id);
        if let Some(bound) = bound.filter(|bound| bound.own && self.free(*bound)) {
            self.close(bound.pane);
        }
    }

    fn watch(
        &self,
        bound: Bound,
        followed: bool,
        cancel: &AtomicBool,
        mut tell: impl FnMut(Doing),
    ) -> (End, Option<Work>) {
        let (mut began, mut met) = (false, false);
        let mut rests: Option<Instant> = None;
        loop {
            let Some(work) = self.registry.work(bound.pane) else {
                let end = if cancel.load(Ordering::Acquire) {
                    End::Cancelled
                } else {
                    End::Failed("Its terminal was closed".into())
                };
                return (end, None);
            };
            if cancel.load(Ordering::Acquire) {
                self.interrupt(bound.pane, &work);
                return (End::Cancelled, Some(work));
            }
            let here = bound.agent.is_none() || work.agent.as_deref() == bound.agent;
            met |= here;
            // The terminal is at work before the agent is.
            let starts = !followed && !met;
            began |= work.now != Now::Rest && !starts;
            let ended = work.now == Now::Rest && work.turns != bound.turns || met && !here;
            rests = if ended {
                rests.or_else(|| Some(Instant::now()))
            } else {
                None
            };
            if rests.is_some_and(|since| since.elapsed() >= SETTLE) {
                return (end_of(&work, bound, met), Some(work));
            }
            tell(match work.now {
                Now::Working if starts => ("running", "Starting".into()),
                Now::Working => ("running", work.doing.unwrap_or_default()),
                Now::Blocked => (
                    "waiting",
                    work.doing.unwrap_or_else(|| "Waits for your answer".into()),
                ),
                Now::Rest if ended => ("running", String::new()),
                Now::Rest if began => ("waiting", "Stopped before it was done".into()),
                Now::Rest if followed => ("open", String::new()),
                Now::Rest => ("running", "Starting".into()),
            });
            thread::sleep(LOOK);
        }
    }

    /// Asks the program to end its work, as a person does with a key.
    fn interrupt(&self, pane: u32, work: &Work) {
        // At the end of Canopy there is no time to ask.
        if work.now == Now::Rest || self.closing.load(Ordering::Acquire) {
            return;
        }
        let key = if work.agent.is_some() { "\x1b" } else { "\x03" };
        self.registry.press(pane, key);
        let start = Instant::now();
        let works = || {
            let work = self.registry.work(pane);
            work.is_some_and(|work| work.now != Now::Rest)
        };
        while start.elapsed() < PATIENCE && works() {
            thread::sleep(LOOK);
        }
    }

    /// The last reply of the agent in a terminal, from its session log.
    fn answer(
        &self,
        pane: u32,
        agent: &str,
        session: &str,
        since: SystemTime,
    ) -> Option<(String, String)> {
        let known = matches!(agent, "claude" | "codex");
        let sources = self.sources.as_ref().filter(|_| known)?;
        let since = since
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs() as u32;
        let start = Instant::now();
        loop {
            let (screen, cwd) = self.registry.screen(pane)?;
            let folder: PathBuf = cwd.unwrap_or_default();
            let found = sources.answer(agent, session, &folder, since, &screen);
            match found {
                Some((session, text, true)) => return Some((session, text)),
                Some((session, text, false)) if start.elapsed() > LOG_WAIT => {
                    return Some((session, text))
                }
                None if start.elapsed() > LOG_WAIT => return None,
                _ => thread::sleep(LOOK),
            }
        }
    }
}

fn args(task: &Task, session: &str, prompt: &Prompt) -> anyhow::Result<Vec<String>> {
    let mut args: Vec<String> = match task.provider.as_str() {
        // Claude Code decides on most commands itself, so the person is asked
        // less. Where auto mode is off, the agent can still edit its folder.
        "claude" => [
            "--permission-mode",
            "auto",
            "--allowedTools",
            "Edit(./**)",
            "--session-id",
            session,
        ]
        .map(str::to_owned)
        .to_vec(),
        // Codex reads all of this from the settings of the person.
        "codex" => Vec::new(),
        _ => anyhow::bail!("Its terminal was closed"),
    };
    args.extend(agents::choice(&task.provider, &task.model, &task.effort));
    args.extend(prompt.args(&task.provider)?);
    Ok(args)
}

/// `met` says that the agent of the task was there.
fn end_of(work: &Work, bound: Bound, met: bool) -> End {
    let agent = bound.agent.is_some();
    match work.last.filter(|_| work.turns != bound.turns) {
        Some(Last::Command(Some(code))) if code != 0 && !(agent && met) => {
            End::Failed(format!("It ended with exit code {code}"))
        }
        Some(Last::Error) => {
            let name = agents::name(work.agent.as_deref().unwrap_or_default());
            End::Failed(format!("{name} stopped with an error"))
        }
        Some(Last::Done) => End::Done,
        Some(Last::Command(_)) if !agent => End::Done,
        _ => End::Failed("The agent closed before it was done".into()),
    }
}
