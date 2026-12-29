//! Finds the person's own Claude Code and Codex, with the PATH that they
//! have in a terminal. An app opened from Finder has almost none.
use anyhow::{Context, Result};
use serde_json::{json, Value};
use std::{
    env,
    ffi::OsString,
    io::{BufRead, BufReader, Read, Write},
    os::unix::{fs::PermissionsExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{mpsc, Mutex},
    time::{Duration, Instant},
};

/// The program and the PATH that its tools need.
#[derive(Clone, Debug)]
pub struct Agent {
    pub exe: PathBuf,
    pub path: OsString,
}

pub fn name(provider: &str) -> &'static str {
    if provider == "codex" {
        "Codex"
    } else {
        "Claude Code"
    }
}

/// The last PATH line that `env` printed. A startup file can print too.
fn path_line(output: &[u8]) -> Option<OsString> {
    let text = String::from_utf8_lossy(output);
    let path = text.lines().rev().find_map(|l| l.strip_prefix("PATH="))?;
    (!path.is_empty()).then(|| path.into())
}

/// Ask the login shell. It reads the startup files where tools add their
/// folders. A shell that waits for something is stopped after ten seconds.
fn shell_path(shell: &Path) -> Option<OsString> {
    let mut child = Command::new(shell)
        .args(["-ilc", "/usr/bin/env"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
        .ok()?;
    let group = child.id() as libc::pid_t;
    let mut pipe = child.stdout.take()?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut output = Vec::new();
        let _ = pipe.read_to_end(&mut output);
        let _ = tx.send(output);
    });
    let deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < deadline && matches!(child.try_wait(), Ok(None)) {
        std::thread::sleep(Duration::from_millis(20));
    }
    // SAFETY: the group was made for this child. A process that a startup
    // file left behind keeps the pipe open, so it goes too.
    unsafe { libc::kill(-group, libc::SIGKILL) };
    let _ = child.wait();
    path_line(&rx.recv_timeout(Duration::from_secs(2)).ok()?)
}

fn search(name: &str, path: &OsString) -> Option<PathBuf> {
    env::split_paths(path)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(name))
        .find(|file| {
            file.metadata()
                .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        })
}

static PATH: Mutex<Option<OsString>> = Mutex::new(None);

/// Use these programs in place of the person's own.
#[cfg(test)]
pub fn use_path(path: OsString) {
    *PATH.lock().unwrap() = Some(path);
}

/// The PATH of the person's terminal.
pub fn path() -> OsString {
    PATH.lock().unwrap().get_or_insert_with(ask_path).clone()
}

fn ask_path() -> OsString {
    let shell = env::var_os("SHELL").map_or_else(|| "/bin/zsh".into(), PathBuf::from);
    let mut path = shell_path(&shell)
        .or_else(|| env::var_os("PATH"))
        .unwrap_or_default();
    // Where both installers put their tools, for a shell that says nothing.
    for dir in [
        env::home_dir().map(|h| h.join(".local/bin")),
        Some("/opt/homebrew/bin".into()),
        Some("/usr/local/bin".into()),
    ]
    .into_iter()
    .flatten()
    {
        if !env::split_paths(&path).any(|known| known == dir) {
            path.push(":");
            path.push(dir);
        }
    }
    path
}

/// Looks again after a miss, so a tool installed a moment ago is found.
pub fn find(provider: &str) -> anyhow::Result<Agent> {
    let file = if provider == "codex" {
        "codex"
    } else {
        "claude"
    };
    let mut known = PATH.lock().unwrap();
    if let Some(path) = known.as_ref() {
        if let Some(exe) = search(file, path) {
            return Ok(Agent {
                exe,
                path: path.clone(),
            });
        }
    }
    let path = ask_path();
    let exe = search(file, &path);
    *known = Some(path.clone());
    let exe = exe.ok_or_else(|| {
        anyhow::anyhow!(
            "{} is not installed. Install it, sign in, then run the task again.",
            name(provider)
        )
    })?;
    Ok(Agent { exe, path })
}

/// What keeps the commands of an agent in its terminal, so that they end with
/// it. Codex can give them to a service that all its sessions share. Only a
/// Codex that has the service knows this argument.
pub fn stay(provider: &str, agent: &Agent) -> Option<&'static str> {
    const ALONE: &str = "--no-daemon";
    if provider != "codex" {
        return None;
    }
    let help = Command::new(&agent.exe)
        .arg("--help")
        .env("PATH", &agent.path)
        .stdin(Stdio::null())
        .output()
        .ok()?;
    let help = String::from_utf8_lossy(&help.stdout);
    help.split_whitespace()
        .any(|word| word == ALONE)
        .then_some(ALONE)
}

/// The arguments for the model and the effort that a task has. Without one, the
/// agent uses what the person set in it.
pub fn choice(provider: &str, model: &str, effort: &str) -> Vec<String> {
    let model = (!model.is_empty()).then(|| format!("--model={model}"));
    // Only `codex exec` has an argument of its own for the effort.
    let effort = (!effort.is_empty()).then(|| match provider {
        "codex" => format!("--config=model_reasoning_effort=\"{effort}\""),
        _ => format!("--effort={effort}"),
    });
    model.into_iter().chain(effort).collect()
}

/// Sends lines to an agent and waits for its answer.
fn ask(provider: &str, agent: &Agent, cwd: &Path, args: &[&str], input: &[Value]) -> Result<Value> {
    let mut child = Command::new(&agent.exe)
        .args(args)
        .current_dir(cwd)
        .env("PATH", &agent.path)
        .env_remove("CLAUDECODE")
        .env_remove("CLAUDE_CODE_ENTRYPOINT")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()?;
    let mut stdin = child.stdin.take().context("missing stdin")?;
    let stdout = child.stdout.take().context("missing stdout")?;
    let (send, answer) = mpsc::channel();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(|line| line.ok()) {
            let Ok(event) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if event["type"] == "control_response" || event["id"] == 1 {
                let _ = send.send(event);
                return;
            }
        }
    });
    for line in input {
        let _ = writeln!(stdin, "{line}");
    }
    let answer = answer.recv_timeout(Duration::from_secs(15));
    // SAFETY: the group was made for this child, which is not reaped yet.
    unsafe { libc::kill(-(child.id() as libc::pid_t), libc::SIGKILL) };
    let _ = child.wait();
    answer.with_context(|| format!("{} did not answer", name(provider)))
}

/// Asks Claude Code about itself. No model runs. A question must not start
/// the hooks or the MCP servers of the person.
pub fn ask_claude(agent: &Agent, cwd: &Path, more: &[String], request: Value) -> Result<Value> {
    let args = [
        "-p",
        "--verbose",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--no-session-persistence",
        "--strict-mcp-config",
        "--settings",
        r#"{"disableAllHooks":true}"#,
    ];
    let args: Vec<_> = args
        .into_iter()
        .chain(more.iter().map(|arg| &**arg))
        .collect();
    let mut answer = ask(
        "claude",
        agent,
        cwd,
        &args,
        &[json!({"type": "control_request", "request_id": "1", "request": request})],
    )?;
    Ok(answer["response"]["response"].take())
}

/// Asks Codex about itself. No model runs.
pub fn ask_codex(agent: &Agent, cwd: &Path, method: &str, params: Value) -> Result<Value> {
    let mut answer = ask(
        "codex",
        agent,
        cwd,
        &["app-server"],
        &[
            json!({"id": 0, "method": "initialize", "params": {"clientInfo":
                {"name": "canopy", "version": env!("CARGO_PKG_VERSION")}}}),
            json!({"method": "initialized"}),
            json!({"id": 1, "method": method, "params": params}),
        ],
    )?;
    Ok(answer["result"].take())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_path_comes_from_the_shell_and_not_from_what_a_startup_file_prints() {
        let printed = b"PATH=/wrong\nHello\nHOME=/x\nPATH=/a:/b\nTERM=dumb\n";
        assert_eq!(path_line(printed), Some("/a:/b".into()));
        assert_eq!(path_line(b"nothing"), None);
        assert!(shell_path(Path::new("/bin/sh")).is_some());
        assert_eq!(shell_path(Path::new("/missing")), None);
    }

    #[test]
    fn only_a_codex_that_has_a_shared_service_is_told_to_leave_it() {
        let dir = env::temp_dir().join(format!("canopy-stay-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let agent = |name: &str, help: &str| {
            let exe = dir.join(name);
            std::fs::write(&exe, format!("#!/bin/sh\necho '{help}'\n")).unwrap();
            std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
            let path = "/usr/bin:/bin".into();
            Agent { exe, path }
        };
        let new = agent("new", "  --no-daemon  Run without the shared server");
        let old = agent("old", "  --model <MODEL>");
        assert_eq!(stay("codex", &new), Some("--no-daemon"));
        assert_eq!(stay("codex", &old), None);
        assert_eq!(stay("claude", &new), None);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn each_agent_gets_its_own_words_for_the_model_and_the_effort() {
        assert!(choice("claude", "", "").is_empty());
        assert_eq!(
            choice("claude", "opus", "xhigh"),
            ["--model=opus", "--effort=xhigh"]
        );
        assert_eq!(
            choice("codex", "gpt-a", "high"),
            ["--model=gpt-a", "--config=model_reasoning_effort=\"high\""]
        );
        assert_eq!(choice("claude", "", "max"), ["--effort=max"]);
    }

    #[test]
    fn only_a_program_in_an_absolute_folder_is_found() {
        assert_eq!(search("sh", &"/bin".into()), Some("/bin/sh".into()));
        assert_eq!(search("bin", &"/:.".into()), None);
        assert_eq!(search("sh", &"bin".into()), None);
    }
}
