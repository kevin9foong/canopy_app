//! What the prompt of a task can complete, and the models that can run it.
//! Claude Code and Codex list their own skills and models, and zsh completes a
//! command as it does in a terminal.
use crate::{
    agents::{self, Agent},
    board::{ModelV1, SuggestionV1, SuggestionsV1},
    files::{folder_problem, typed_folder},
};
use anyhow::{bail, ensure, Result};
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    env, fs,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicU32, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

const LIMIT: usize = 50;
const PATIENCE: Duration = Duration::from_secs(15);

/// The folder where an agent or a shell answers. The form does not wait for a
/// folder. Without one, a command and the person's own skills still complete,
/// and no file does.
fn place(profile: &Path, cwd: &str) -> Result<PathBuf> {
    let cwd = typed_folder(cwd, env::home_dir().as_deref());
    if folder_problem(&cwd).is_empty() {
        return Ok(cwd);
    }
    let nowhere = profile.join("shell/nowhere");
    fs::create_dir_all(&nowhere)?;
    Ok(nowhere)
}

/// `text` is the prompt up to the cursor.
pub fn suggest(profile: &Path, provider: &str, cwd: &str, text: &str) -> Result<SuggestionsV1> {
    let cwd = &place(profile, cwd)?;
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

/// What an agent can list about itself.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum About {
    Skills,
    Models,
}

/// Asks the agent. No model runs.
fn ask(provider: &str, agent: &Agent, cwd: &Path, about: About) -> Result<Value> {
    match (provider, about) {
        ("claude", _) => agents::ask_claude(agent, cwd, json!({"subtype": "initialize"})),
        (_, About::Skills) => agents::ask_codex(agent, cwd, "skills/list", json!({"cwds": [cwd]})),
        (_, About::Models) => agents::ask_codex(agent, cwd, "model/list", json!({})),
    }
}

/// The last answer in a folder. It is asked again after a minute, for a new
/// skill.
fn told(provider: &str, cwd: &Path, about: About) -> Result<Arc<Value>> {
    type Answer = Arc<Mutex<Option<(Instant, Arc<Value>)>>>;
    type Known = HashMap<(String, About, PathBuf), Answer>;
    static KNOWN: Mutex<Option<Known>> = Mutex::new(None);
    // Claude Code tells all of it at once.
    let about = match provider {
        "claude" => About::Skills,
        _ => about,
    };
    let key = (provider.to_owned(), about, cwd.to_owned());
    let answer = {
        let mut known = KNOWN.lock().unwrap_or_else(|e| e.into_inner());
        known
            .get_or_insert_default()
            .entry(key)
            .or_default()
            .clone()
    };
    // Held while the agent answers, so that fast typing asks once. Another
    // question does not wait for it.
    let mut answer = answer.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((at, told)) = &*answer {
        if at.elapsed() < Duration::from_secs(60) {
            return Ok(told.clone());
        }
    }
    let told = Arc::new(ask(provider, &agents::find(provider)?, cwd, about)?);
    *answer = Some((Instant::now(), told.clone()));
    Ok(told)
}

fn list(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().into_iter().flatten()
}

fn skills(provider: &str, cwd: &Path) -> Result<Vec<(String, String)>> {
    skills_in(provider, &*told(provider, cwd, About::Skills)?)
}

fn skills_in(provider: &str, answer: &Value) -> Result<Vec<(String, String)>> {
    let found: Vec<&Value> = if provider == "claude" {
        list(&answer["commands"]).collect()
    } else {
        list(&answer["data"])
            .flat_map(|folder| list(&folder["skills"]))
            .filter(|skill| skill["enabled"] != false)
            .collect()
    };
    ensure!(
        !found.is_empty(),
        "{} has no skills",
        agents::name(provider)
    );
    Ok(found
        .into_iter()
        .filter_map(|item| {
            let detail = item["description"].as_str().unwrap_or_default();
            Some((item["name"].as_str()?.to_owned(), detail.to_owned()))
        })
        .collect())
}

/// The models that an agent has for this person, in its own order. The first
/// one stands for the settings of the agent.
pub fn models(profile: &Path, provider: &str, cwd: &str) -> Result<Vec<ModelV1>> {
    let cwd = place(profile, cwd)?;
    models_in(provider, &*told(provider, &cwd, About::Models)?)
}

fn models_in(provider: &str, answer: &Value) -> Result<Vec<ModelV1>> {
    let word = |value: &Value| value.as_str().map(str::to_owned);
    let mut models: Vec<_> = if provider == "claude" {
        list(&answer["models"])
            .filter_map(|model| {
                Some(ModelV1 {
                    id: word(&model["value"])?,
                    name: word(&model["displayName"])?,
                    other: model["overflow"] == true,
                    efforts: list(&model["supportedEffortLevels"])
                        .filter_map(word)
                        .collect(),
                    effort: None,
                })
            })
            .collect()
    } else {
        list(&answer["data"])
            .filter(|model| model["hidden"] != true)
            .filter_map(|model| {
                Some(ModelV1 {
                    id: word(&model["model"])?,
                    name: word(&model["displayName"])?,
                    other: false,
                    efforts: list(&model["supportedReasoningEfforts"])
                        .filter_map(|effort| word(&effort["reasoningEffort"]))
                        .collect(),
                    effort: word(&model["defaultReasoningEffort"]),
                })
            })
            .collect()
    };
    ensure!(
        !models.is_empty(),
        "{} did not list its models",
        agents::name(provider)
    );
    // Claude Code lowers an effort that the model does not have. Codex can
    // refuse it, and the person can have any model there, so only the efforts
    // of all its models are safe.
    let own = models.iter().position(|model| model.id == "default");
    let efforts = match own {
        Some(at) => models.remove(at).efforts,
        None => {
            let mut common = models[0].efforts.clone();
            common.retain(|effort| models.iter().all(|m| m.efforts.contains(effort)));
            common
        }
    };
    let default = ModelV1 {
        id: String::new(),
        name: "Default".into(),
        other: false,
        efforts,
        effort: None,
    };
    models.insert(0, default);
    Ok(models)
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
    Ok(SuggestionsV1 { word, items })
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
    fn each_agent_lists_its_own_models_after_the_one_in_its_settings() {
        let model = |id: &str, name: &str, other: bool, efforts: &[&str]| ModelV1 {
            id: id.into(),
            name: name.into(),
            other,
            efforts: efforts.iter().map(|e| (*e).to_owned()).collect(),
            effort: None,
        };
        let claude = json!({"models": [
            {"value": "default", "displayName": "Default (recommended)",
                "supportedEffortLevels": ["low", "xhigh"]},
            {"value": "opus", "displayName": "Opus 9", "supportedEffortLevels": ["low", "xhigh"]},
            {"value": "claude-haiku-1", "displayName": "Haiku 1", "overflow": true},
        ]});
        assert_eq!(
            models_in("claude", &claude).unwrap(),
            [
                model("", "Default", false, &["low", "xhigh"]),
                model("opus", "Opus 9", false, &["low", "xhigh"]),
                model("claude-haiku-1", "Haiku 1", true, &[]),
            ]
        );
        let levels =
            |all: &[&str]| -> Value { all.iter().map(|e| json!({"reasoningEffort": e})).collect() };
        let codex = json!({"data": [
            {"model": "gpt-a", "displayName": "GPT-A", "hidden": false,
                "supportedReasoningEfforts": levels(&["low", "high", "ultra"])},
            {"model": "gpt-b", "displayName": "GPT-B", "hidden": false,
                "defaultReasoningEffort": "high",
                "supportedReasoningEfforts": levels(&["low", "high"])},
            {"model": "gpt-c", "displayName": "GPT-C", "hidden": true,
                "supportedReasoningEfforts": []},
        ]});
        // The settings of Codex can have any model, so its default has only
        // the efforts of all of them.
        assert_eq!(
            models_in("codex", &codex).unwrap(),
            [
                model("", "Default", false, &["low", "high"]),
                model("gpt-a", "GPT-A", false, &["low", "high", "ultra"]),
                ModelV1 {
                    effort: Some("high".into()),
                    ..model("gpt-b", "GPT-B", false, &["low", "high"])
                },
            ]
        );
        assert!(models_in("codex", &json!({"data": []})).is_err());
    }

    #[test]
    #[ignore]
    fn installed_agents_list_their_models() {
        let dir = folder("installed");
        for provider in ["claude", "codex"] {
            let found = models(&dir, provider, dir.to_str().unwrap()).unwrap();
            assert!(found.len() > 1 && found[0].id.is_empty(), "{found:?}");
            assert!(found[0].efforts.contains(&"high".to_owned()), "{found:?}");
        }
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
            skills_in(
                "claude",
                &ask("claude", &agent, &dir, About::Skills).unwrap()
            )
            .unwrap(),
            [("fix".to_owned(), "Fixes.".to_owned())]
        );
        let agent = answer(
            r#"{"id":1,"result":{"data":[{"skills":[{"name":"a","enabled":false},{"name":"b","description":"B"}]}]}}"#,
        );
        assert_eq!(
            skills_in("codex", &ask("codex", &agent, &dir, About::Skills).unwrap()).unwrap(),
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
    fn a_prompt_completes_without_a_folder() {
        let dir = folder("nowhere");
        for cwd in ["", "sub folder", "/no/such"] {
            let ask = |provider: &str, text: &str| suggest(&dir, provider, cwd, text).unwrap();
            let file = format!("cat {}/oth", dir.display());
            assert_eq!(ask("claude", "@oth").items, []);
            if env::var_os("SHELL").is_some_and(|shell| shell == "/bin/zsh") {
                assert_eq!(ask("shell", "cat oth").items, []);
                assert_eq!(ask("shell", &file).items.len(), 1);
            }
        }
        fs::remove_dir_all(dir).unwrap();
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
