//! One agent task in one fresh session. The person's own command line tool
//! runs without a terminal, gets the prompt on stdin and reports as JSON lines.
use crate::shell::{capture, platform};
use anyhow::{ensure, Context, Result};
use base64::prelude::{Engine, BASE64_STANDARD};
use canopy_scheduler::{Outcome, Status};
use serde_json::{json, Value};
use std::{
    ffi::OsString,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};

/// A tool result can carry a file or a picture. A longer line is skipped.
const MAX_LINE: u64 = 16 * 1024 * 1024;
const MAX_ANSWER: usize = 64 * 1024;

/// The program and the PATH that its tools need.
#[derive(Clone, Debug)]
pub struct Agent {
    pub exe: PathBuf,
    pub path: OsString,
}

#[derive(Debug, Default)]
pub struct AgentReport {
    pub session: String,
    pub turn: Option<String>,
    pub answer: Option<String>,
    pub error: Option<String>,
    /// Actions that the agent asked for and could not take.
    pub denied: Vec<String>,
    pub code: Option<i32>,
    pub cancelled: bool,
    pub timed_out: bool,
}

fn command(
    provider: &str,
    agent: &Agent,
    cwd: &Path,
    images: &[String],
    session: &str,
) -> Result<Command> {
    let mut cmd = Command::new(&agent.exe);
    match provider {
        // Nobody is there to approve a command, so Claude Code's own check
        // decides. Where auto mode is off, the agent can still edit its folder.
        "claude" => cmd.args([
            "-p",
            "--verbose",
            "--output-format",
            "stream-json",
            "--permission-mode",
            "auto",
            "--allowedTools",
            "Edit(./**)",
            "--session-id",
            session,
        ]),
        // The person chose the folder, so it does not have to be a repository.
        "codex" => cmd.args([
            "exec",
            "--json",
            "--sandbox",
            "workspace-write",
            "--skip-git-repo-check",
        ]),
        _ => anyhow::bail!("Unsupported agent"),
    };
    if provider == "codex" {
        cmd.args(images.iter().map(|path| format!("--image={path}")))
            .arg("-");
    } else if !images.is_empty() {
        cmd.args(["--input-format", "stream-json"]);
    }
    // A Canopy that an agent started must not pass on that agent's session.
    cmd.current_dir(cwd)
        .env("PATH", &agent.path)
        .env_remove("CLAUDECODE")
        .env_remove("CLAUDE_CODE_ENTRYPOINT")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    Ok(cmd)
}

/// What the agent reads on stdin. Claude Code takes images only inside a
/// message, and Codex gets their paths as arguments.
fn input(provider: &str, prompt: &str, images: &[String]) -> Result<String> {
    let lost = |path: &str| format!("An image of this task cannot be read: {path}");
    if provider != "claude" || images.is_empty() {
        for path in images {
            std::fs::File::open(path).with_context(|| lost(path))?;
        }
        return Ok(prompt.to_owned());
    }
    let mut content = vec![json!({"type": "text", "text": prompt})];
    for path in images {
        let data = std::fs::read(path).with_context(|| lost(path))?;
        let kind = match Path::new(path).extension().and_then(|e| e.to_str()) {
            Some("jpg") => "jpeg",
            Some(other) => other,
            None => anyhow::bail!("Unknown image type: {path}"),
        };
        content.push(json!({"type": "image", "source": {
            "type": "base64",
            "media_type": format!("image/{kind}"),
            "data": BASE64_STANDARD.encode(data),
        }}));
    }
    let message = json!({"type": "user", "message": {"role": "user", "content": content}});
    Ok(format!("{message}\n"))
}

fn first_line(text: &str) -> String {
    let line = text.lines().map(str::trim).find(|l| !l.is_empty());
    let line = line.unwrap_or_default();
    match line.char_indices().nth(160) {
        Some((end, _)) => format!("{}…", &line[..end]),
        None => line.to_owned(),
    }
}

/// What a Claude Code tool call does, in a few words.
fn action(name: &str, input: &Value) -> String {
    let file = |key: &str| {
        let path = Path::new(input[key].as_str()?);
        Some(path.file_name()?.to_str()?.to_owned())
    };
    match (name, file("file_path").or_else(|| file("notebook_path"))) {
        ("Read", Some(file)) => format!("Reading {file}"),
        ("Write" | "Edit" | "MultiEdit" | "NotebookEdit", Some(file)) => format!("Editing {file}"),
        ("Bash", _) => first_line(&format!(
            "Running {}",
            input["command"].as_str().unwrap_or("a command")
        )),
        _ => format!("Using {name}"),
    }
}

impl AgentReport {
    /// Take one line of the agent's output. Returns what the agent does now.
    fn read(&mut self, provider: &str, line: &[u8]) -> Option<String> {
        let event: Value = serde_json::from_slice(line).ok()?;
        if provider == "claude" {
            self.claude(&event)
        } else {
            self.codex(&event)
        }
    }

    fn claude(&mut self, event: &Value) -> Option<String> {
        match event["type"].as_str()? {
            // A subagent's messages have a parent. Its work is not the answer.
            "assistant" if event["parent_tool_use_id"].is_null() => {
                let part = event["message"]["content"].as_array()?.last()?;
                match part["type"].as_str()? {
                    "text" => Some(first_line(part["text"].as_str()?)),
                    "tool_use" => Some(action(part["name"].as_str()?, &part["input"])),
                    _ => None,
                }
            }
            "result" if event["session_id"] == self.session.as_str() => {
                self.turn = event["uuid"].as_str().map(str::to_owned);
                let text = event["result"].as_str().unwrap_or_default().to_owned();
                if event["subtype"] == "success" && event["is_error"] == false {
                    self.answer = Some(text);
                    self.error = None;
                } else {
                    self.answer = None;
                    let reason = event["subtype"].as_str().unwrap_or("error");
                    self.error = Some(if text.trim().is_empty() {
                        format!("Claude Code stopped: {}", reason.replace('_', " "))
                    } else {
                        text
                    });
                }
                for denial in event["permission_denials"].as_array().into_iter().flatten() {
                    let name = denial["tool_name"].as_str().unwrap_or("a tool");
                    let what = action(name, &denial["tool_input"]);
                    if !self.denied.contains(&what) {
                        self.denied.push(what);
                    }
                }
                None
            }
            _ => None,
        }
    }

    fn codex(&mut self, event: &Value) -> Option<String> {
        match event["type"].as_str()? {
            "thread.started" => {
                self.session = event["thread_id"].as_str()?.to_owned();
                None
            }
            "item.started" if event["item"]["type"] == "command_execution" => {
                let command = event["item"]["command"].as_str()?;
                // Codex runs each command through a login shell.
                let inner = command
                    .split_once(" -lc ")
                    .map_or(command, |(_, inner)| inner.trim_matches(['\'', '"']));
                Some(first_line(&format!("Running {inner}")))
            }
            "item.completed" if event["item"]["type"] == "agent_message" => {
                let text = event["item"]["text"].as_str()?;
                // The last message is the answer, also from a version that
                // does not name the phase of a message.
                self.answer = Some(text.to_owned());
                Some(first_line(text))
            }
            "item.completed" if event["item"]["type"] == "file_change" => {
                Some("Editing files".into())
            }
            // A new turn or a later message starts after an error that passed.
            "turn.completed" => {
                self.error = None;
                None
            }
            "turn.failed" | "error" => {
                let text = event["error"]["message"]
                    .as_str()
                    .or_else(|| event["message"].as_str());
                self.error = Some(text.unwrap_or("Codex stopped").to_owned());
                None
            }
            _ => None,
        }
    }

    pub(crate) fn refused(session: &str, error: String) -> Self {
        Self {
            session: session.into(),
            error: Some(error),
            ..Self::default()
        }
    }

    /// The process result and the agent's own result must both be good.
    pub(crate) fn outcome(&self, provider: &str, finished_ms: i64) -> Outcome {
        let answer = self.answer.as_deref().filter(|a| !a.trim().is_empty());
        let good = self.code == Some(0) && self.error.is_none();
        let (status, note) = if self.cancelled {
            (Status::Cancelled, None)
        } else if self.timed_out {
            (Status::Failed, Some("Reached the time limit".to_owned()))
        } else if !good {
            (Status::Failed, None)
        } else if !self.denied.is_empty() {
            (Status::Interrupted, None)
        } else if answer.is_none() {
            (
                Status::Interrupted,
                Some("The agent gave no answer".to_owned()),
            )
        } else {
            (Status::Succeeded, None)
        };
        let mut outputs = std::collections::BTreeMap::new();
        for (name, text) in [("output", answer), ("error", self.error.as_deref())] {
            if let Some(text) = text {
                let mut end = text.len().min(MAX_ANSWER);
                while !text.is_char_boundary(end) {
                    end -= 1;
                }
                outputs.insert(name.to_owned(), text[..end].replace('\0', ""));
            }
        }
        let mut evidence: Vec<_> = note.into_iter().collect();
        evidence.extend(self.denied.iter().map(|d| format!("Not allowed · {d}")));
        evidence.push(format!(
            "{provider} exit={}",
            self.code.map_or("unknown".into(), |c| c.to_string())
        ));
        Outcome {
            finished_ms,
            status,
            outputs,
            evidence,
            artifacts: Vec::new(),
            provider_turn: self.turn.clone(),
            checks: Default::default(),
        }
    }
}

/// Send each line, without a limit on their number. Memory stays bounded.
fn lines(pipe: impl Read + Send + 'static) -> Result<mpsc::Receiver<Vec<u8>>> {
    let (tx, rx) = mpsc::sync_channel(64);
    thread::Builder::new().spawn(move || {
        let mut pipe = BufReader::new(pipe);
        let mut whole = true;
        loop {
            let mut line = Vec::new();
            match pipe.by_ref().take(MAX_LINE).read_until(b'\n', &mut line) {
                Ok(0) | Err(_) => return,
                Ok(_) => {
                    let ended = line.ends_with(b"\n");
                    let complete = whole && (ended || (line.len() as u64) < MAX_LINE);
                    whole = ended;
                    if complete && tx.send(line).is_err() {
                        return;
                    }
                }
            }
        }
    })?;
    Ok(rx)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn run(
    provider: &str,
    agent: &Agent,
    cwd: &Path,
    prompt: &str,
    images: &[String],
    session: &str,
    timeout_ms: u64,
    cancel: &AtomicBool,
    mut doing: impl FnMut(String),
) -> Result<AgentReport> {
    ensure!(
        cwd.is_absolute() && cwd.is_dir(),
        "expected an absolute working directory"
    );
    let mut report = AgentReport {
        session: session.into(),
        ..Default::default()
    };
    let input = match input(provider, prompt, images) {
        Ok(input) => input,
        Err(error) => return Ok(AgentReport::refused(session, format!("{error:#}"))),
    };
    let start = Instant::now();
    let timeout = Duration::from_millis(timeout_ms);
    let mut owned = match platform::launch(command(provider, agent, cwd, images, session)?) {
        Ok(owned) => owned,
        Err(error) => {
            report.error = Some(format!("Could not start {}: {error}", agent.exe.display()));
            return Ok(report);
        }
    };
    let mut stdin = owned.child.stdin.take().context("missing stdin")?;
    // An agent that stops early closes the pipe. Its own result says why.
    thread::Builder::new().spawn(move || {
        let _ = stdin.write_all(input.as_bytes());
    })?;
    let events = lines(owned.child.stdout.take().context("missing stdout")?)?;
    let stderr = capture(owned.child.stderr.take().context("missing stderr")?)?;
    let mut exited = false;
    loop {
        report.cancelled = cancel.load(Ordering::Acquire);
        report.timed_out = !report.cancelled && start.elapsed() >= timeout;
        if report.cancelled || report.timed_out {
            break;
        }
        match events.recv_timeout(Duration::from_millis(50)) {
            Ok(line) => {
                if let Some(now) = report.read(provider, &line) {
                    doing(now);
                }
            }
            // The pipe can stay open in a process that the agent left behind.
            Err(_) if exited => break,
            Err(_) => exited = owned.finished().context("check agent exit")?,
        }
    }
    owned.stop().context("stop agent process tree")?;
    let status = owned.child.wait().context("wait for agent")?;
    if !report.cancelled && !report.timed_out {
        report.code = status.code();
        if report.code != Some(0) && report.error.is_none() {
            let bytes = stderr
                .recv_timeout(Duration::from_secs(2))
                .map_or_else(|_| Vec::new(), |r| r.unwrap_or_default());
            let text = String::from_utf8_lossy(&bytes);
            let text = text.trim();
            report.error = Some(if text.is_empty() {
                format!("The agent stopped with exit code {:?}", report.code)
            } else {
                text.to_owned()
            });
        }
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    const SESSION: &str = "1b278993-d268-4ed2-8211-8996ff0db9c3";

    fn read(provider: &str, lines: &[&str]) -> (AgentReport, Vec<String>) {
        let mut report = AgentReport {
            session: SESSION.into(),
            code: Some(0),
            ..Default::default()
        };
        let steps = lines
            .iter()
            .filter_map(|line| report.read(provider, line.as_bytes()))
            .collect();
        (report, steps)
    }

    fn result(extra: &str) -> String {
        format!(
            r#"{{"type":"result","session_id":"{SESSION}","uuid":"turn-1",{extra},"stop_reason":"end_turn"}}"#
        )
    }

    // Shapes observed from Claude Code 2.1.354.
    #[test]
    fn claude_reports_steps_and_the_answer_of_its_own_session() {
        let done = result(r#""subtype":"success","is_error":false,"result":"DONE""#);
        let (report, steps) = read(
            "claude",
            &[
                r#"{"type":"system","subtype":"init"}"#,
                "not json",
                r#"{"type":"assistant","parent_tool_use_id":null,"message":{"content":[{"type":"tool_use","name":"Write","input":{"file_path":"/a/hello.txt"}}]}}"#,
                r#"{"type":"assistant","parent_tool_use_id":"x","message":{"content":[{"type":"text","text":"inner"}]}}"#,
                r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"ls | wc -l\nmore"}}]}}"#,
                r#"{"type":"result","session_id":"other","subtype":"success","is_error":false,"result":"WRONG"}"#,
                &done,
            ],
        );
        assert_eq!(steps, ["Editing hello.txt", "Running ls | wc -l"]);
        let outcome = report.outcome("claude", 5);
        assert_eq!(outcome.status, Status::Succeeded);
        assert_eq!(outcome.outputs["output"], "DONE");
        assert_eq!(outcome.provider_turn.as_deref(), Some("turn-1"));
    }

    #[test]
    fn a_refused_action_needs_the_person_and_keeps_the_answer() {
        let done = result(
            r#""subtype":"success","is_error":false,"result":"I could not run the tests.","permission_denials":[{"tool_name":"Bash","tool_input":{"command":"npm test"}},{"tool_name":"Bash","tool_input":{"command":"npm test"}}]"#,
        );
        let outcome = read("claude", &[&done]).0.outcome("claude", 5);
        assert_eq!(outcome.status, Status::Interrupted);
        assert_eq!(outcome.outputs["output"], "I could not run the tests.");
        assert_eq!(outcome.evidence[0], "Not allowed · Running npm test");
        assert_eq!(outcome.evidence.len(), 2);
    }

    #[test]
    fn an_error_a_bad_exit_or_silence_is_never_success() {
        let limit = result(r#""subtype":"error_max_turns","is_error":true"#);
        let failed = read("claude", &[&limit]).0.outcome("claude", 5);
        assert_eq!(failed.status, Status::Failed);
        assert_eq!(
            failed.outputs["error"],
            "Claude Code stopped: error max turns"
        );
        let good = result(r#""subtype":"success","is_error":false,"result":"DONE""#);
        let mut report = read("claude", &[&good]).0;
        report.code = Some(1);
        assert_eq!(report.outcome("claude", 5).status, Status::Failed);
        report.timed_out = true;
        assert_eq!(report.outcome("claude", 5).status, Status::Failed);
        report.cancelled = true;
        assert_eq!(report.outcome("claude", 5).status, Status::Cancelled);
        let silent = read("claude", &[]).0.outcome("claude", 5);
        assert_eq!(silent.status, Status::Interrupted);
    }

    // Shapes observed from codex-cli 0.180.0.
    #[test]
    fn codex_reports_its_thread_steps_and_last_message() {
        let (report, steps) = read(
            "codex",
            &[
                r#"{"type":"thread.started","thread_id":"01a2b61d"}"#,
                r#"{"type":"item.completed","item":{"type":"agent_message","text":"I will check."}}"#,
                r#"{"type":"item.started","item":{"type":"command_execution","command":"/bin/zsh -lc 'cat hello.txt'"}}"#,
                r#"{"type":"error","message":"Reconnecting"}"#,
                r#"{"type":"item.completed","item":{"type":"agent_message","text":"DONE"}}"#,
                r#"{"type":"turn.completed","usage":{}}"#,
            ],
        );
        assert_eq!(steps, ["I will check.", "Running cat hello.txt", "DONE"]);
        assert_eq!(report.session, "01a2b61d");
        let outcome = report.outcome("codex", 5);
        assert_eq!(outcome.status, Status::Succeeded);
        assert_eq!(outcome.outputs["output"], "DONE");
        let (failed, _) = read(
            "codex",
            &[r#"{"type":"turn.failed","error":{"message":"Usage limit"}}"#],
        );
        assert_eq!(failed.outcome("codex", 5).outputs["error"], "Usage limit");
    }

    struct Folder(PathBuf);
    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn stand_in(script: &str) -> (Folder, Agent) {
        let dir = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&dir).unwrap();
        let exe = dir.join("agent");
        std::fs::write(&exe, format!("#!/bin/sh\n{script}\n")).unwrap();
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
        let path = "/usr/bin:/bin".into();
        (Folder(dir), Agent { exe, path })
    }

    #[test]
    fn the_prompt_goes_to_stdin_and_a_process_left_behind_does_not_hold_the_task() {
        let (dir, agent) = stand_in(
            r#"prompt=$(cat); sleep 30 & printf '{"type":"item.completed","item":{"type":"agent_message","text":"%s"}}\n' "$prompt""#,
        );
        let started = Instant::now();
        let never = AtomicBool::new(false);
        let report = run(
            "codex",
            &agent,
            &dir.0,
            "$(id) and 'quotes'",
            &[],
            SESSION,
            20_000,
            &never,
            |_| {},
        )
        .unwrap();
        assert_eq!(report.answer.as_deref(), Some("$(id) and 'quotes'"));
        assert_eq!(report.code, Some(0));
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn each_agent_gets_the_images_in_its_own_way() {
        // The answer is the arguments and stdin that the agent got.
        let (dir, agent) = stand_in(
            r#"dir=$(dirname "$0"); printf '%s\n' "$@" > "$dir/args"; cat > "$dir/stdin""#,
        );
        let image = dir.0.join("a b.jpg").to_str().unwrap().to_owned();
        std::fs::write(&image, "pixels").unwrap();
        let never = AtomicBool::new(false);
        let go = |provider: &str, images: &[String]| {
            run(
                provider,
                &agent,
                &dir.0,
                "Look",
                images,
                SESSION,
                20_000,
                &never,
                |_| {},
            )
            .unwrap()
        };
        let got = |name: &str| std::fs::read_to_string(dir.0.join(name)).unwrap();
        let images = [image.clone()];

        go("codex", &images);
        assert!(got("args").ends_with(&format!("--image={image}\n-\n")));
        assert_eq!(got("stdin"), "Look");

        go("claude", &images);
        assert!(got("args").contains("--input-format\nstream-json\n"));
        assert_eq!(got("stdin").lines().count(), 1);
        let message: Value = serde_json::from_str(&got("stdin")).unwrap();
        assert_eq!(
            message["message"]["content"],
            json!([
                {"type": "text", "text": "Look"},
                {"type": "image", "source": {
                    "type": "base64", "media_type": "image/jpeg", "data": "cGl4ZWxz"
                }}
            ])
        );

        go("claude", &[]);
        assert!(!got("args").contains("--input-format"));
        assert_eq!(got("stdin"), "Look");

        std::fs::remove_file(&image).unwrap();
        std::fs::remove_file(dir.0.join("args")).unwrap();
        for provider in ["claude", "codex"] {
            let error = go(provider, &images).error.unwrap();
            assert!(error.starts_with("An image of this task cannot be read"));
        }
        assert!(!dir.0.join("args").exists(), "no agent started");
    }

    #[test]
    fn claude_starts_in_auto_mode_and_can_always_edit_its_folder() {
        let (dir, agent) = stand_in(
            r#"cat >/dev/null; printf '{"type":"result","session_id":"1b278993-d268-4ed2-8211-8996ff0db9c3","subtype":"success","is_error":false,"result":"%s"}\n' "$*""#,
        );
        let never = AtomicBool::new(false);
        let report = run(
            "claude",
            &agent,
            &dir.0,
            "x",
            &[],
            SESSION,
            20_000,
            &never,
            |_| {},
        )
        .unwrap();
        let args = report.answer.unwrap();
        assert!(args.contains("--permission-mode auto"), "{args}");
        assert!(args.contains("--allowedTools Edit(./**)"), "{args}");
    }

    #[test]
    fn a_missing_program_and_a_stopped_one_say_so() {
        let (dir, mut agent) = stand_in("echo Please sign in >&2; exit 3");
        let never = AtomicBool::new(false);
        let go = |agent: &Agent, cancel: &AtomicBool| {
            run(
                "claude",
                agent,
                &dir.0,
                "x",
                &[],
                SESSION,
                20_000,
                cancel,
                |_| {},
            )
            .unwrap()
        };
        let report = go(&agent, &never);
        assert_eq!(report.error.as_deref(), Some("Please sign in"));
        assert_eq!(report.outcome("claude", 1).status, Status::Failed);
        assert!(go(&agent, &AtomicBool::new(true)).cancelled);
        agent.exe = dir.0.join("missing");
        assert!(go(&agent, &never)
            .error
            .unwrap()
            .starts_with("Could not start"));
    }
}
