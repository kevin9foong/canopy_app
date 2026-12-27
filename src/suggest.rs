//! What the prompt of a task can complete. Claude Code and Codex list their
//! own skills, and zsh completes a command as it does in a terminal.
use crate::{
    agents,
    board::{SuggestionV1, SuggestionsV1},
};
use anyhow::{bail, ensure, Context, Result};
use canopy_orchestration::Agent;
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    env, fs,
    io::{BufRead, BufReader, Read, Write},
    os::unix::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicU32, Ordering},
        mpsc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

const LIMIT: usize = 50;
const PATIENCE: Duration = Duration::from_secs(15);

/// `text` is the prompt up to the cursor.
pub fn suggest(profile: &Path, provider: &str, cwd: &str, text: &str) -> Result<SuggestionsV1> {
    let cwd = &crate::files::typed_folder(cwd, env::home_dir().as_deref());
    let refused = if cwd.as_os_str().is_empty() {
        "Choose a folder."
    } else if !cwd.is_absolute() {
        "Use the full path, such as ~/code/app."
    } else if !cwd.is_dir() {
        "This folder does not exist. Choose another one."
    } else {
        ""
    };
    if !refused.is_empty() {
        return Ok(SuggestionsV1 {
            folder: refused.into(),
            ..Default::default()
        });
    }
    ensure!(!text.contains('\0'), "Invalid text");
    if provider == "shell" {
        let shell = env::var_os("SHELL").map_or_else(|| "/bin/zsh".into(), PathBuf::from);
        return command(&shell, profile, cwd, text);
    }
    let start = text.rfind(char::is_whitespace);
    let word = &text[start.map_or(0, |at| at + text[at..].chars().next().unwrap().len_utf8())..];
    let items = match (provider, word.chars().next()) {
        // Claude Code runs a skill only when the prompt starts with it.
        ("claude", Some('/')) if text.trim_start() == word => {
            rank(&skills(provider, cwd)?, &word[1..], |name| {
                format!("/{name} ")
            })
        }
        ("codex", Some('$')) => rank(&skills(provider, cwd)?, &word[1..], |name| {
            format!("${name} ")
        }),
        (_, Some('@')) => rank(&files(cwd), &word[1..], |path| {
            let quoted = path.contains(char::is_whitespace);
            match (provider, quoted) {
                ("claude", true) => format!("@\"{path}\" "),
                ("claude", false) => format!("@{path} "),
                // Codex puts the path itself in the prompt.
                (_, true) => format!("\"{path}\" "),
                (_, false) => format!("{path} "),
            }
        }),
        _ => return Ok(SuggestionsV1::default()),
    };
    Ok(SuggestionsV1 {
        word: word.into(),
        items,
        folder: String::new(),
    })
}

/// The best first: a name that starts with the typed text, then a part of a
/// name that does, then any other place.
fn rank(all: &[(String, String)], typed: &str, text: impl Fn(&str) -> String) -> Vec<SuggestionV1> {
    let typed = typed.to_lowercase();
    let mut found: Vec<_> = all
        .iter()
        .filter_map(|(name, detail)| {
            let lower = name.to_lowercase();
            let at = lower.find(&typed)?;
            let part = lower
                .match_indices(&typed)
                .any(|(at, _)| at > 0 && b":/-_.".contains(&lower.as_bytes()[at - 1]));
            let place = if at == 0 { 0 } else { 2 - u8::from(part) };
            Some((place, name, detail))
        })
        .collect();
    found.sort_by_key(|(place, name, _)| (*place, name.len()));
    found
        .into_iter()
        .take(LIMIT)
        .map(|(_, name, detail)| SuggestionV1 {
            text: text(name),
            detail: detail.lines().next().unwrap_or_default().into(),
        })
        .collect()
}

type Skills = std::sync::Arc<Vec<(String, String)>>;

/// The list of a folder is asked again after a minute, for a new skill.
fn skills(provider: &str, cwd: &Path) -> Result<Skills> {
    type Known = HashMap<(String, PathBuf), (Instant, Skills)>;
    static KNOWN: Mutex<Option<Known>> = Mutex::new(None);
    // Held while the agent answers, so that fast typing asks once.
    let mut known = KNOWN.lock().unwrap_or_else(|e| e.into_inner());
    let known = known.get_or_insert_default();
    let key = (provider.to_owned(), cwd.to_owned());
    if let Some((at, skills)) = known.get(&key) {
        if at.elapsed() < Duration::from_secs(60) {
            return Ok(skills.clone());
        }
    }
    let skills = Skills::new(ask(provider, &agents::find(provider)?, cwd)?);
    known.insert(key, (Instant::now(), skills.clone()));
    Ok(skills)
}

/// Asks the agent for its list. No model runs. A look at the list must not
/// start the hooks or the MCP servers of the person.
fn ask(provider: &str, agent: &Agent, cwd: &Path) -> Result<Vec<(String, String)>> {
    let mut cmd = Command::new(&agent.exe);
    let (args, input): (&[&str], _) = if provider == "claude" {
        (
            &[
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
            ],
            vec![json!({"type": "control_request", "request_id": "1",
                "request": {"subtype": "initialize"}})],
        )
    } else {
        (
            &["app-server"],
            vec![
                json!({"id": 0, "method": "initialize", "params": {"clientInfo":
                    {"name": "canopy", "version": env!("CARGO_PKG_VERSION")}}}),
                json!({"method": "initialized"}),
                json!({"id": 1, "method": "skills/list", "params": {"cwds": [cwd]}}),
            ],
        )
    };
    let mut child = cmd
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
    thread::spawn(move || {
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
    let answer = answer.recv_timeout(PATIENCE);
    // SAFETY: the group was made for this child, which is not reaped yet.
    unsafe { libc::kill(-(child.id() as libc::pid_t), libc::SIGKILL) };
    let _ = child.wait();
    let answer = answer.with_context(|| format!("{} did not answer", agents::name(provider)))?;
    let list: Vec<&Value> = if provider == "claude" {
        let list = answer["response"]["response"]["commands"].as_array();
        list.into_iter().flatten().collect()
    } else {
        let folders = answer["result"]["data"].as_array();
        folders
            .into_iter()
            .flatten()
            .flat_map(|folder| folder["skills"].as_array().into_iter().flatten())
            .filter(|skill| skill["enabled"] != false)
            .collect()
    };
    ensure!(!list.is_empty(), "{} has no skills", agents::name(provider));
    Ok(list
        .into_iter()
        .filter_map(|item| {
            let detail = item["description"].as_str().unwrap_or_default();
            Some((item["name"].as_str()?.to_owned(), detail.to_owned()))
        })
        .collect())
}

/// The files of a repository that Git does not ignore. In another folder,
/// the files that are not hidden, nearest first.
fn files(cwd: &Path) -> Vec<(String, String)> {
    const MOST: usize = 50_000;
    let entry = |path: String| (path, String::new());
    let listed = Command::new("/usr/bin/git")
        .args([
            "ls-files",
            "-z",
            "-co",
            "--exclude-standard",
            "--deduplicate",
        ])
        .current_dir(cwd)
        .stderr(Stdio::null())
        .output();
    if let Some(listed) = listed.ok().filter(|listed| listed.status.success()) {
        return String::from_utf8_lossy(&listed.stdout)
            .split_terminator('\0')
            .take(MOST)
            .map(|path| entry(path.into()))
            .collect();
    }
    let end = Instant::now() + Duration::from_millis(500);
    let mut found = vec![];
    let mut folders = std::collections::VecDeque::from([cwd.to_owned()]);
    while let Some(folder) = folders.pop_front() {
        for file in fs::read_dir(folder).into_iter().flatten().flatten() {
            if found.len() == MOST || Instant::now() > end {
                return found;
            }
            let hidden = file.file_name().as_encoded_bytes().starts_with(b".");
            let Ok(kind) = file.file_type() else { continue };
            if hidden {
                continue;
            } else if kind.is_dir() {
                folders.push_back(file.path());
            } else if let Some(path) = file.path().strip_prefix(cwd).unwrap().to_str() {
                found.push(entry(path.into()));
            }
        }
    }
    found
}

/// Asks the person's own zsh what Tab would show. zsh never runs the text.
fn command(shell: &Path, profile: &Path, cwd: &Path, text: &str) -> Result<SuggestionsV1> {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    if shell.file_name() != Some("zsh".as_ref()) || text.trim().is_empty() {
        return Ok(SuggestionsV1::default());
    }
    let dir = profile.join("shell/complete");
    fs::create_dir_all(&dir)?;
    for (name, text) in [
        (".zshenv", include_str!("shell/complete/zshenv")),
        ("complete.zsh", include_str!("shell/complete/complete.zsh")),
    ] {
        let file = dir.join(name);
        if !fs::read_to_string(&file).is_ok_and(|old| old == text) {
            fs::write(file, text)?;
        }
    }
    let number = NEXT.fetch_add(1, Ordering::Relaxed);
    let out = dir.join(format!("{}-{number}.out", std::process::id()));
    fs::File::create(&out)?;
    let mut cmd = CommandBuilder::new(shell);
    cmd.args(["-i", "-l"]);
    cmd.cwd(cwd);
    crate::launch::zsh_reads(&mut cmd, &dir);
    cmd.env("TERM", "xterm-256color");
    // A command goes over more than one line. zsh completes the last one.
    let line = text.rsplit('\n').next().unwrap_or_default();
    cmd.env("CANOPY_COMPLETE_TEXT", line);
    cmd.env("CANOPY_COMPLETE_OUT", &out);
    let result = finish(cmd).and_then(|()| Ok(fs::read_to_string(&out)?));
    let _ = fs::remove_file(&out);
    let result = result?;
    let mut lines = result.lines();
    let word = lines.next().unwrap_or_default().to_owned();
    ensure!(text.ends_with(&word), "zsh completed another word");
    let mut items: Vec<SuggestionV1> = vec![];
    for (text, detail) in lines.filter_map(|line| line.split_once('\t')) {
        if items.len() < LIMIT && !items.iter().any(|item| item.text == text) {
            items.push(SuggestionV1 {
                text: text.into(),
                detail: detail.into(),
            });
        }
    }
    Ok(SuggestionsV1 {
        word,
        items,
        folder: String::new(),
    })
}

/// Runs a shell that needs a terminal until it exits.
fn finish(cmd: CommandBuilder) -> Result<()> {
    let pair = native_pty_system().openpty(PtySize::default())?;
    let mut shell = pair.slave.spawn_command(cmd)?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader()?;
    thread::spawn(move || {
        // A full terminal would stop the shell.
        let mut bytes = [0; 4096];
        while reader.read(&mut bytes).is_ok_and(|n| n > 0) {}
    });
    let end = Instant::now() + PATIENCE;
    while shell.try_wait()?.is_none() {
        if Instant::now() > end {
            let _ = shell.kill();
            let _ = shell.wait();
            bail!("zsh did not answer");
        }
        thread::sleep(Duration::from_millis(5));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn folder(name: &str) -> PathBuf {
        let dir = env::temp_dir().join(format!("canopy-suggest-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("sub folder/inner")).unwrap();
        fs::write(dir.join("sub folder/my notes.txt"), "").unwrap();
        fs::write(dir.join("other.txt"), "").unwrap();
        dir
    }

    fn texts(found: &SuggestionsV1) -> Vec<&str> {
        found.items.iter().map(|item| item.text.as_str()).collect()
    }

    #[test]
    fn zsh_completes_a_command_and_does_not_run_it() {
        let dir = folder("zsh");
        let ask = |text: &str| command(Path::new("/bin/zsh"), &dir.join("p"), &dir, text).unwrap();
        let found = ask("touch ran; $(touch ran) cat sub\\ folder/my");
        assert_eq!(found.word, "sub\\ folder/my");
        assert_eq!(texts(&found), ["sub\\ folder/my\\ notes.txt "]);
        assert_eq!(texts(&ask("echo a\ncd sub")), ["sub\\ folder/"]);
        assert!(!dir.join("ran").exists());
        let other = command(Path::new("/bin/bash"), &dir, &dir, "cat o").unwrap();
        assert_eq!(other, SuggestionsV1::default());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn each_agent_lists_its_own_skills() {
        let dir = folder("agents");
        let exe = dir.join("agent");
        let answer = |reply: &str| {
            fs::write(
                &exe,
                format!("#!/bin/sh\nread line; echo note; echo '{reply}'; sleep 60\n"),
            )
            .unwrap();
            fs::set_permissions(&exe, fs::Permissions::from_mode(0o755)).unwrap();
            Agent {
                exe: exe.clone(),
                path: "/usr/bin:/bin".into(),
            }
        };
        let agent = answer(
            r#"{"type":"control_response","response":{"response":{"commands":[{"name":"fix","description":"Fixes."}]}}}"#,
        );
        assert_eq!(
            ask("claude", &agent, &dir).unwrap(),
            [("fix".to_owned(), "Fixes.".to_owned())]
        );
        let agent = answer(
            r#"{"id":1,"result":{"data":[{"skills":[{"name":"a","enabled":false},{"name":"b","description":"B"}]}]}}"#,
        );
        assert_eq!(
            ask("codex", &agent, &dir).unwrap(),
            [("b".to_owned(), "B".to_owned())]
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_file_is_named_as_the_agent_names_it() {
        let dir = folder("files");
        let ask = |provider: &str, text: &str| {
            suggest(&dir, provider, dir.to_str().unwrap(), text).unwrap()
        };
        let found = ask("claude", "Read @notes");
        assert_eq!(found.word, "@notes");
        assert_eq!(texts(&found), ["@\"sub folder/my notes.txt\" "]);
        assert_eq!(texts(&ask("claude", "@oth")), ["@other.txt "]);
        assert_eq!(texts(&ask("codex", "雪\u{3000}@oth")), ["other.txt "]);
        // Only the start of the prompt can name a skill of Claude Code.
        for text in ["see /usr", "plain", ""] {
            assert_eq!(ask("claude", text), SuggestionsV1::default());
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_folder_that_cannot_be_used_is_explained() {
        let refused = |cwd: &str| {
            suggest(Path::new("/"), "claude", cwd, "plain")
                .unwrap()
                .folder
        };
        assert_eq!(refused("~"), "");
        assert_eq!(refused(""), "Choose a folder.");
        assert_eq!(
            refused("code/app"),
            "Use the full path, such as ~/code/app."
        );
        assert_eq!(
            refused("/no/such"),
            "This folder does not exist. Choose another one."
        );
    }

    #[test]
    fn a_name_that_starts_with_the_text_comes_first() {
        let all = ["remake", "x:make-b", "make-long", "make"].map(|n| (n.into(), "a\nb".into()));
        let found = rank(&all, "MAKE", |name| name.into());
        let names: Vec<_> = found.iter().map(|item| item.text.as_str()).collect();
        assert_eq!(names, ["make", "make-long", "x:make-b", "remake"]);
        assert_eq!(found[0].detail, "a");
    }
}
