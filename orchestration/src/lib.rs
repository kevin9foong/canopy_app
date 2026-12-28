//! Trusted runtime boundary. Never expose adapter transports or receipts to webviews.
mod managed;
mod transfer;
mod worktree;
pub use transfer::{passed_on, preview, validate_inline, validate_template, Transfer};
pub use worktree::identity as workspace_identity;
#[cfg(unix)]
mod agent;
#[cfg(unix)]
mod prompt;
mod shell;
#[cfg(unix)]
pub use agent::{AgentReport, End};
use anyhow::{ensure, Context, Result};
use canopy_scheduler::{Dispatch, Id, RunState, Store, Target};
pub use managed::{Command, Mode};
#[cfg(unix)]
pub use prompt::Prompt;
pub use shell::ShellReport;
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
    sync::{atomic::AtomicBool, Arc, Mutex},
};

/// Runs a command where a person can see it. Nothing when it could not start.
pub type Place<'a> = &'a dyn Fn(&canopy_scheduler::Task) -> Option<ShellReport>;

#[derive(Debug, Clone, Copy, Default)]
pub struct Capabilities {
    pub send: bool,
    pub observe: bool,
    pub correlate: bool,
    pub capture: bool,
    pub resume: bool,
    pub goal: bool,
}

struct Binding {
    project: String,
    cwd: String,
    provider: String,
    remote: String,
    capabilities: Capabilities,
}

#[derive(Default)]
struct Gate {
    held: BTreeSet<String>,
    issuing: BTreeMap<String, Id>,
}
#[derive(Clone, Default)]
pub struct Takeover(Arc<Mutex<Gate>>);
struct Permit(Takeover, Id);
impl Drop for Permit {
    fn drop(&mut self) {
        self.0
             .0
            .lock()
            .unwrap()
            .issuing
            .retain(|_, id| *id != self.1);
    }
}
impl Takeover {
    /// Linearizes handoff against the dispatch permit. Never type into a PTY.
    /// Already issued sends are held for observation and reconciliation.
    pub fn suspend(&self, session: &str) -> Option<Id> {
        let mut gate = self.0.lock().unwrap();
        gate.held.insert(session.to_owned());
        gate.issuing.get(session).copied()
    }
    pub fn is_suspended(&self, session: &str) -> bool {
        self.0.lock().unwrap().held.contains(session)
    }
    pub fn release(&self, session: &str) {
        self.0.lock().unwrap().held.remove(session);
    }
}

#[derive(Default)]
pub struct Dispatcher {
    clock: Option<fn() -> i64>,
    path: Option<std::ffi::OsString>,
    bindings: BTreeMap<String, Binding>,
    manual: Takeover,
}
impl Dispatcher {
    pub fn with_clock(clock: fn() -> i64) -> Self {
        Self {
            clock: Some(clock),
            ..Self::default()
        }
    }
    /// Commands get the environment of this process with this PATH, as in the
    /// person's terminal. Without it they get almost none.
    pub fn with_path(mut self, path: std::ffi::OsString) -> Self {
        self.path = Some(path);
        self
    }
    fn timestamp(&self, fallback: i64) -> i64 {
        self.clock.map_or(fallback, |clock| clock())
    }
    pub fn takeover(&self) -> Takeover {
        self.manual.clone()
    }
    /// Bind a negotiated managed conversation. Keep remote aliases one-to-one
    /// so a second logical target cannot bypass the scheduler's exclusive lease.
    pub fn bind(
        &mut self,
        provider: &str,
        session: &str,
        remote: &str,
        capabilities: Capabilities,
    ) -> Result<()> {
        self.bind_workspace(provider, session, remote, capabilities, "", "")
    }
    pub fn bind_workspace(
        &mut self,
        provider: &str,
        session: &str,
        remote: &str,
        capabilities: Capabilities,
        project: &str,
        cwd: &str,
    ) -> Result<()> {
        if !cwd.is_empty() {
            worktree::identity(cwd)?;
        }
        ensure!(
            matches!(provider, "codex" | "claude")
                && !session.trim().is_empty()
                && !remote.trim().is_empty(),
            "Unsupported managed target"
        );
        ensure!(
            session.starts_with("new/") || session == remote,
            "Existing session identity mismatch"
        );
        ensure!(
            !self.bindings.contains_key(session)
                && !self
                    .bindings
                    .values()
                    .any(|b| b.provider == provider && b.remote == remote),
            "Session already bound"
        );
        self.bindings.insert(
            session.to_owned(),
            Binding {
                provider: provider.into(),
                project: project.into(),
                cwd: cwd.into(),
                remote: remote.into(),
                capabilities,
            },
        );
        Ok(())
    }
    /// Suspend first. A transport receipt alone does not make a session idle.
    pub fn request_manual(&self, store: &mut Store, session: &str, now: i64) -> Result<Vec<Id>> {
        self.manual.suspend(session);
        let mut active = vec![];
        for (id, attempt, state) in store.pending()? {
            let Some(logical) = attempt.session else {
                continue;
            };
            if logical != session
                && !self
                    .bindings
                    .get(&logical)
                    .is_some_and(|b| b.remote == session)
            {
                continue;
            }
            if store.run_state(attempt.run)? == RunState::Active {
                store.pause(attempt.run, now)?;
            }
            if state != Dispatch::Reserved {
                active.push(id);
            }
        }
        Ok(active)
    }
    fn before_effect(&self, store: &mut Store, id: Id, now: i64) -> Result<()> {
        let run = store.attempt(id)?.run;
        if let Some(deadline) = store.limits(run)?.and_then(|p| p.deadline) {
            let at = self.timestamp(now);
            if at >= deadline {
                store.reconcile_not_sent(id, at)?;
                anyhow::bail!("Stop-launching time reached")
            }
        }
        Ok(())
    }
    fn permit(&self, store: &mut Store, id: Id, session: &str, now: i64) -> Result<Option<Permit>> {
        let mut gates = self.manual.0.lock().unwrap();
        let remote = self
            .bindings
            .get(session)
            .map_or(session, |b| b.remote.as_str());
        if gates.held.contains(session) || gates.held.contains(remote) {
            let run = store.attempt(id)?.run;
            if store.run_state(run)? == RunState::Active {
                store.pause(run, now)?;
            }
            return Ok(None);
        }
        if !store.begin_send_at(id, || self.timestamp(now))? {
            return Ok(None);
        }
        gates.issuing.insert(session.into(), id);
        gates.issuing.insert(remote.into(), id);
        Ok(Some(Permit(self.manual.clone(), id)))
    }
    /// Only transport-level receipts belong here. Success evaluation is separate.
    pub fn send(
        &self,
        store: &mut Store,
        id: Id,
        now: i64,
        transport: impl FnOnce(Command) -> Result<String>,
    ) -> Result<bool> {
        if store.dispatch(id)? != Dispatch::Reserved {
            return Ok(false);
        }
        let attempt = store.attempt(id)?;
        let task = store.task(attempt.key)?;
        ensure!(
            task.inputs.is_empty(),
            "Preview bound inputs before dispatch"
        );
        let transfer = preview(store, id)?;
        self.send_preview(store, id, now, &transfer, transport)
    }
    pub fn send_preview(
        &self,
        store: &mut Store,
        id: Id,
        now: i64,
        transfer: &Transfer,
        transport: impl FnOnce(Command) -> Result<String>,
    ) -> Result<bool> {
        if store.dispatch(id)? != Dispatch::Reserved {
            return Ok(false);
        }
        ensure!(transfer == &preview(store, id)?, "Changed transfer");
        let attempt = store.attempt(id)?;
        let task = store.task(attempt.key)?;
        let session = attempt.session.context("Missing managed session")?;
        let binding = self.bindings.get(&session).context("Unverified session")?;
        ensure!(task.provider == binding.provider, "Wrong provider");
        ensure!(
            task.cwd == binding.cwd && task.project == binding.project,
            "Managed workspace context unavailable"
        );
        let caps = binding.capabilities;
        ensure!(
            caps.send && caps.observe && caps.capture && caps.correlate,
            "Unverified dispatch capabilities"
        );

        let mode = match task.target {
            Target::New => Mode::New,
            Target::Existing(_) => Mode::Existing,
            Target::Continue(source) => {
                let prior = store.predecessor(id, source)?;
                let parent = store.attempt(prior)?;
                let prefix = format!(
                    "{}:{}:{}:",
                    binding.provider,
                    binding.remote.len(),
                    binding.remote
                );
                ensure!(
                    store.task(parent.key)?.provider == binding.provider
                        && parent.session.as_deref() == Some(&session)
                        && matches!(store.dispatch(prior)?, Dispatch::Acknowledged(token) if token.starts_with(&prefix)),
                    "Unverified predecessor identity"
                );
                ensure!(
                    binding.provider != "claude" || caps.resume,
                    "Continuation not supported"
                );
                Mode::Continue
            }
            Target::Resume(_) => {
                ensure!(caps.resume, "Resume not supported");
                Mode::Resume
            }
        };
        let raw = task.instruction.trim_start();
        let goal = raw
            .strip_prefix("/goal")
            .is_some_and(|rest| rest.is_empty() || rest.starts_with(char::is_whitespace));
        ensure!(!goal || caps.goal, "Goal mode not verified");
        let request = managed::prepare(
            &binding.provider,
            &binding.remote,
            &transfer.instruction,
            mode,
            goal,
        )?;
        if !workspace_ready(store, id, &task)? {
            return Ok(Default::default());
        }
        let Some(_permit) = self.permit(store, id, &session, now)? else {
            return Ok(false);
        };
        // Any transport error leaves the durable intent unknown. Never replay here.
        self.before_effect(store, id, now)?;
        let token = transport(request)?;
        ensure!(!token.trim().is_empty(), "Missing provider receipt");
        store.acknowledge(
            id,
            &format!(
                "{}:{}:{}:{token}",
                binding.provider,
                binding.remote.len(),
                binding.remote
            ),
            self.timestamp(now),
        )?;
        Ok(true)
    }

    pub fn run_shell(
        &self,
        store: &mut Store,
        id: Id,
        now: i64,
        cancel: &AtomicBool,
    ) -> Result<Option<Execution>> {
        self.run_shell_in(store, id, now, cancel, None)
    }

    /// Runs the command in `place`, or in the background when there is no
    /// place for it.
    pub fn run_shell_in(
        &self,
        store: &mut Store,
        id: Id,
        now: i64,
        cancel: &AtomicBool,
        place: Option<Place>,
    ) -> Result<Option<Execution>> {
        if store.dispatch(id)? != Dispatch::Reserved {
            return Ok(None);
        }
        let attempt = store.attempt(id)?;
        let task = store.task(attempt.key)?;
        let session = attempt.session.context("Missing shell session")?;
        ensure!(
            task.provider == "shell" && task.target == Target::New,
            "Only isolated shell commands are supported"
        );
        ensure!(task.inputs.is_empty(), "Unresolved shell bindings");
        let path = Path::new(&task.cwd);
        ensure!(
            path.is_absolute() && path.is_dir(),
            "Invalid working directory"
        );
        if cancel.load(std::sync::atomic::Ordering::Acquire) {
            return Ok(None);
        }
        if !workspace_ready(store, id, &task)? {
            return Ok(Default::default());
        }
        let Some(_permit) = self.permit(store, id, &session, now)? else {
            return Ok(None);
        };
        let mut checked = false;
        let placed = match place {
            Some(place) => {
                self.before_effect(store, id, now)?;
                checked = true;
                place(&task)
            }
            None => None,
        };
        let report = match placed {
            Some(report) => report,
            None => shell::run_checked(
                path,
                &task.instruction,
                self.path.as_deref(),
                task.timeout_ms,
                cancel,
                || match checked {
                    true => Ok(()),
                    false => self.before_effect(store, id, now),
                },
            )?,
        };
        let receipt = format!("shell/{id}/{}", uuid::Uuid::new_v4());
        store.acknowledge(id, &receipt, self.timestamp(now))?;
        Ok(Some(Execution {
            id,
            receipt,
            report,
        }))
    }
}

#[cfg(unix)]
impl Dispatcher {
    /// Hand the prompt of a task to `work`, which gives it to an agent and
    /// waits for the end. Work that goes on already has its
    /// prompt, and does not claim its folder.
    pub fn run_agent(
        &self,
        store: &mut Store,
        id: Id,
        now: i64,
        cancel: &AtomicBool,
        goes_on: bool,
        work: impl FnOnce(&Prompt) -> AgentReport,
    ) -> Result<Option<AgentExecution>> {
        if store.dispatch(id)? != Dispatch::Reserved {
            return Ok(None);
        }
        let attempt = store.attempt(id)?;
        let task = store.task(attempt.key)?;
        let session = attempt.session.context("Missing agent session")?;
        if cancel.load(std::sync::atomic::Ordering::Acquire)
            || !goes_on && !workspace_ready(store, id, &task)?
        {
            return Ok(None);
        }
        let prompt = if goes_on {
            Ok(task.instruction.clone())
        } else {
            transfer::render(store, id, true).and_then(|transfer| {
                Ok(transfer.instruction + &transfer::earlier_results(store, id)?)
            })
        };
        let Some(_permit) = self.permit(store, id, &session, now)? else {
            return Ok(None);
        };
        self.before_effect(store, id, now)?;
        let report = match prompt {
            Ok(prompt) => {
                // Canopy only adds text after the words of the person.
                let (instruction, results) = prompt.split_at(task.instruction.len());
                work(&Prompt {
                    instruction,
                    results,
                    images: &task.images,
                })
            }
            // Nothing ran, and the result says why.
            Err(error) => AgentReport::failed(format!("Could not pass on an answer: {error}")),
        };
        let turn = uuid::Uuid::new_v4();
        let receipt = format!(
            "{}:{}:{}:{turn}",
            task.provider,
            report.session.len(),
            report.session
        );
        store.acknowledge(id, &receipt, self.timestamp(now))?;
        Ok(Some(AgentExecution {
            id,
            receipt,
            report,
        }))
    }
}
mod proof;
#[cfg(test)]
mod proof_tests;
mod shell_result;
mod validation;
#[cfg(unix)]
pub use validation::{complete_agent, AgentExecution};
pub use validation::{complete_managed, complete_shell, Check, Completion, Execution, Stream};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Verdict {
    Pending,
    Approval,
    Input,
    Throttled,
    Review,
    Failed,
    Interrupted,
    Answer(String),
}

fn workspace_ready(store: &mut Store, id: Id, task: &canopy_scheduler::Task) -> Result<bool> {
    let result = verify_workspace(store, id, task);
    if result.is_err() {
        store.withdraw_unsent(id)?;
    }
    result
}

fn verify_workspace(store: &mut Store, id: Id, task: &canopy_scheduler::Task) -> Result<bool> {
    if task.cwd.is_empty() {
        ensure!(task.workspace.is_none(), "Missing workspace directory");
        return Ok(true);
    }
    let key = worktree::identity(&task.cwd)?;
    if !store.reserve_workspace(id, &key)? {
        return Ok(false);
    }
    if let Some(source) = task.workspace {
        let earlier = store.predecessor(id, source)?;
        let prior = store
            .outcome(earlier)?
            .context("Missing workspace result")?;
        let revision = worktree::revision(&task.cwd)?;
        ensure!(
            prior.artifacts.contains(&revision),
            "Missing or changed workspace"
        );
    }
    Ok(true)
}
