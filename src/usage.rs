//! How much of each agent's usage limit is left, and what each agent wrote
//! last.
//!
//! Canopy holds no account credentials and makes no network request for
//! this. It reads what the agent tools write on this machine, and
//! `model_limits` asks the agents for what they do not write:
//!
//! - Codex and Claude Code record every reply in a session log.
//! - Codex records its rate limits in every session log.
//! - Claude Code passes its rate limits to a status line command. When the
//!   person connects it, Canopy installs a command that saves them.
use anyhow::{ensure, Context, Result};
use serde::Serialize;
use serde_json::Value;
use std::{
    fs,
    io::{BufRead, BufReader, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};
use ts_rs::TS;

/// The names of the profile folders, which are beside each other: that of the
/// installed app, and that of the app of `node dev.ts dev`.
pub const PROFILES: [&str; 2] = ["Canopy", "Canopy Dev"];

/// One limit window, such as five hours or a week.
#[derive(Clone, Debug, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct LimitV1 {
    /// The model that the limit is for, by the name that the agent gives it.
    /// A limit without one is for all models.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// Length of the window in minutes, when the agent gives one that Canopy
    /// knows.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub minutes: Option<u32>,
    /// Percentage of the window already used, from 0 to 100.
    pub used: f32,
    /// Unix seconds when the window starts again.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AgentUsageV1 {
    /// "codex" or "claude".
    pub agent: String,
    /// Unix seconds when the agent last reported these limits.
    pub updated: u32,
    pub limits: Vec<LimitV1>,
}

#[derive(Clone, Debug, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct UsageV1 {
    pub agents: Vec<AgentUsageV1>,
    /// Whether Claude Code reports to Canopy: "connected", "available" when
    /// it can be connected, "custom" when another status line is set, or
    /// "missing" when Claude Code has no settings folder.
    pub claude: String,
}

/// What an agent wrote last in one of its sessions.
#[derive(Clone, Debug, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AgentReplyV1 {
    /// "codex" or "claude".
    pub agent: String,
    /// The Markdown of the reply, as the agent wrote it.
    pub text: String,
}

#[test]
fn usage_bindings_match() {
    let source = format!(
        "// Generated from src/usage.rs\nexport {}\nexport {}\nexport {}\nexport {}\n",
        LimitV1::decl(),
        AgentUsageV1::decl(),
        UsageV1::decl(),
        AgentReplyV1::decl()
    );
    if std::env::var_os("UPDATE_BINDINGS").is_some() {
        fs::write("src/usage.ts", &source).unwrap();
    }
    assert_eq!(
        fs::read_to_string("src/usage.ts")
            .unwrap()
            .replace("\r\n", "\n"),
        source
    );
}

/// The folders this module reads and writes.
pub struct Sources {
    /// Codex's folder, usually `~/.codex`.
    pub codex: PathBuf,
    /// Claude Code's folder, usually `~/.claude`.
    pub claude: PathBuf,
    /// Canopy's profile folder.
    pub profile: PathBuf,
}

impl Sources {
    pub fn from_env(profile: &Path) -> Option<Self> {
        let home = PathBuf::from(std::env::var_os(if cfg!(windows) {
            "USERPROFILE"
        } else {
            "HOME"
        })?);
        let folder = |var: &str, name: &str| {
            std::env::var_os(var)
                .map(PathBuf::from)
                .filter(|path| path.is_absolute())
                .unwrap_or_else(|| home.join(name))
        };
        Some(Self {
            codex: folder("CODEX_HOME", ".codex"),
            claude: folder("CLAUDE_CONFIG_DIR", ".claude"),
            profile: profile.into(),
        })
    }

    pub fn read(&self) -> UsageV1 {
        UsageV1 {
            agents: [self.codex_usage(), self.claude_usage()]
                .into_iter()
                .flatten()
                .collect(),
            claude: self.claude_state().into(),
        }
    }

    /// What each agent wrote last in its newest sessions in a folder, or
    /// in a folder inside it, newest first. An agent draws a reply on the
    /// terminal without its Markdown. Its session log has the reply as
    /// written.
    pub fn replies(&self, folder: &Path) -> Vec<AgentReplyV1> {
        // Every session of the folder that is among the newest counts. A
        // person can have many at work, and the one on the screen can be
        // the one that has waited longest.
        let folder = real(folder);
        let reply = |agent: &str, pick: Pick, (at, path): (u32, PathBuf)| {
            let (place, text) = last_reply(&path, pick)?;
            let agent = agent.into();
            (real(&place).starts_with(&folder)).then_some((at, AgentReplyV1 { agent, text }))
        };
        let newest = |agent: &str, pick: Pick, logs: Vec<(u32, PathBuf)>| -> Vec<_> {
            (logs.into_iter().rev().take(LOGS))
                .filter_map(|log| reply(agent, pick, log))
                .collect()
        };
        let mut found = newest("claude", claude_reply, self.claude_logs());
        found.extend(newest("codex", codex_reply, self.codex_logs()));
        found.sort_by_key(|(at, _)| std::cmp::Reverse(*at));
        found.into_iter().map(|(_, reply)| reply).collect()
    }

    /// What the agent of a terminal wrote last, with the ID of its session,
    /// and whether the screen of the terminal ends with it. Another terminal
    /// can run the same agent in the same folder. `since` is in seconds.
    #[cfg(target_os = "macos")]
    pub fn answer(
        &self,
        agent: &str,
        session: &str,
        folder: &Path,
        since: u32,
        screen: &str,
    ) -> Option<(String, String, bool)> {
        let (pick, logs): (Pick, _) = match agent {
            "claude" => (claude_reply, self.claude_logs()),
            _ => (codex_reply, self.codex_logs()),
        };
        // The ID ends the name of each log.
        let session_of = |path: &Path| {
            let name = path.file_stem()?.to_str()?;
            Some(name.get(name.len().checked_sub(36)?..)?.to_owned())
        };
        // A log may arrive late. Never replace a known session with another
        // one, even if its reply appears in the prompt of this task. Only a
        // log that this turn left alone says that the person started another
        // session here, as /clear does.
        if !session.is_empty() {
            let mine = |path: &Path| session_of(path).as_deref() == Some(session);
            let (at, path) = logs.iter().rfind(|(_, path)| mine(path))?;
            if *at >= since {
                let (_, text) = last_reply(path, pick)?;
                let shown = shown_at(screen, &text).is_some();
                return Some((session.to_owned(), text, shown));
            }
        }

        // Without an ID, use the lowest reply on screen. Two sessions can
        // end with exactly the same words, so a tie identifies neither.
        let folder = real(folder);
        let mut matches: Vec<_> = logs
            .into_iter()
            .rev()
            .filter(|(at, _)| *at >= since)
            .take(LOGS)
            .filter_map(|(_, path)| {
                let id = session_of(&path)?;
                let (place, text) = last_reply(&path, pick)?;
                let shown = shown_at(screen, &text)?;
                real(&place)
                    .starts_with(&folder)
                    .then_some((shown, id, text))
            })
            .collect();
        matches.sort_unstable_by_key(|entry| entry.0);
        let (shown, id, text) = matches.pop()?;
        if matches.last().is_some_and(|entry| entry.0 == shown) {
            return None;
        }
        Some((id, text, true))
    }

    /// The replies with a Mermaid diagram that the agents wrote in a folder,
    /// or in a folder inside it, newest session first. The terminal shows
    /// such a diagram as text, and an agent cuts its long lines there.
    pub fn diagram_replies(&self, folder: &Path) -> Vec<String> {
        // A session can go on for long after it wrote a diagram.
        const DEEP: u64 = 4 * 1024 * 1024;
        const REPLIES: usize = 64;
        let folder = real(folder);
        let mut logs: Vec<(u32, PathBuf, Pick)> = Vec::new();
        for (found, pick) in [
            (self.claude_logs(), claude_reply as Pick),
            (self.codex_logs(), codex_reply as Pick),
        ] {
            let newest = found.into_iter().rev().take(LOGS);
            logs.extend(newest.map(|(at, path)| (at, path, pick)));
        }
        logs.sort_by_key(|(at, ..)| std::cmp::Reverse(*at));
        let written = |(_, path, pick): (u32, PathBuf, Pick)| {
            let log = tail(&path, DEEP);
            let lines = || log.lines().rev().filter(|line| line.starts_with('{'));
            let mut session = None;
            lines()
                .filter(|line| line.contains("```mermaid") && line.contains("\"assistant\""))
                .filter_map(|line| pick(&serde_json::from_str(line).ok()?))
                .filter_map(|(place, text)| {
                    let place = place.or_else(|| {
                        session
                            .get_or_insert_with(|| {
                                lines()
                                    .find_map(codex_folder)
                                    .or_else(|| codex_folder(&first_line(&path)))
                            })
                            .clone()
                    })?;
                    real(&place).starts_with(&folder).then_some(text)
                })
                .collect::<Vec<_>>()
        };
        logs.into_iter().flat_map(written).take(REPLIES).collect()
    }

    /// Claude Code's session logs, oldest first:
    /// projects/<folder>/<session>.jsonl.
    fn claude_logs(&self) -> Vec<(u32, PathBuf)> {
        let mut logs: Vec<_> = newest(&self.claude.join("projects"), usize::MAX)
            .iter()
            .flat_map(|project| newest(project, usize::MAX))
            .filter(|path| path.extension().is_some_and(|e| e == "jsonl"))
            .filter_map(|path| Some((modified(&path)?, path)))
            .collect();
        logs.sort();
        logs
    }

    /// Codex's newest session logs, oldest first.
    fn codex_logs(&self) -> Vec<(u32, PathBuf)> {
        // sessions/<year>/<month>/<day>/rollout-<time>-<id>.jsonl. A session
        // can run past midnight, so look at the last few days.
        let mut days = vec![self.codex.join("sessions")];
        for _ in 0..3 {
            days = days.iter().flat_map(|dir| newest(dir, 3)).collect();
        }
        let mut logs: Vec<_> = days
            .iter()
            .flat_map(|day| newest(day, usize::MAX))
            .filter(|path| path.extension().is_some_and(|e| e == "jsonl"))
            .filter_map(|path| Some((modified(&path)?, path)))
            .collect();
        logs.sort();
        logs
    }

    fn codex_usage(&self) -> Option<AgentUsageV1> {
        let logs = self.codex_logs();
        logs.iter().rev().take(8).find_map(|(updated, path)| {
            let limits = tail(path, TAIL)
                .lines()
                .rev()
                .filter(|line| line.starts_with('{') && line.contains("\"rate_limits\""))
                .find_map(|line| {
                    let report: Value = serde_json::from_str(line).ok()?;
                    let limits = &report["payload"]["rate_limits"];
                    // A limit with a name is for one model, which this
                    // session used. It says nothing about the others.
                    if !limits["limit_name"].is_null() {
                        return None;
                    }
                    let limits: Vec<_> = ["primary", "secondary"]
                        .iter()
                        .filter_map(|name| {
                            let window = &limits[name];
                            Some(LimitV1 {
                                model: None,
                                minutes: whole(&window["window_minutes"]),
                                used: percent(&window["used_percent"])?,
                                resets_at: whole(&window["resets_at"]),
                            })
                        })
                        .collect();
                    (!limits.is_empty()).then_some(limits)
                })?;
            Some(AgentUsageV1 {
                agent: "codex".into(),
                updated: *updated,
                limits,
            })
        })
    }

    /// The profile folder that Claude Code reports to. The settings have room
    /// for one status line, so the installed app and the development app share
    /// the one that either of them added.
    fn reporter(&self) -> PathBuf {
        let line = self
            .settings_text()
            .ok()
            .and_then(|text| serde_json::from_str::<Value>(&text).ok())
            .map(|settings| settings["statusLine"]["command"].clone());
        PROFILES
            .iter()
            .map(|name| self.profile.with_file_name(name))
            .find(|profile| line == Some(quote(&profile.join(SCRIPT)).into()))
            .unwrap_or_else(|| self.profile.clone())
    }

    fn claude_report(&self) -> PathBuf {
        self.reporter().join("claude-usage.json")
    }

    fn claude_usage(&self) -> Option<AgentUsageV1> {
        let path = self.claude_report();
        let report: Value = serde_json::from_str(&fs::read_to_string(&path).ok()?).ok()?;
        let limits: Vec<_> = [("five_hour", 300), ("seven_day", 10080)]
            .iter()
            .filter_map(|(name, minutes)| {
                let window = &report["rate_limits"][name];
                Some(LimitV1 {
                    model: None,
                    minutes: Some(*minutes),
                    used: percent(&window["used_percentage"])?,
                    resets_at: whole(&window["resets_at"]),
                })
            })
            .collect();
        (!limits.is_empty()).then(|| AgentUsageV1 {
            agent: "claude".into(),
            updated: modified(&path).unwrap_or_default(),
            limits,
        })
    }

    fn script(&self) -> PathBuf {
        self.reporter().join(SCRIPT)
    }

    /// The status line command as Claude Code's shell runs it.
    fn command(&self) -> String {
        quote(&self.script())
    }

    fn settings(&self) -> PathBuf {
        self.claude.join("settings.json")
    }

    /// The text of the settings file. A file that is not there reads as
    /// empty, and one can be made. A file that is there and cannot be read,
    /// such as one that is not text, one that belongs to another user, or a
    /// link that leads nowhere, is an error: it must never be taken for
    /// empty and written over.
    fn settings_text(&self) -> std::io::Result<String> {
        let path = self.settings();
        let absent = |path: &Path| matches!(fs::symlink_metadata(path), Err(e) if e.kind() == std::io::ErrorKind::NotFound);
        match fs::read_to_string(&path) {
            Err(_) if absent(&path) => Ok(String::new()),
            other => other,
        }
    }

    fn write_script(&self) -> Result<()> {
        fs::create_dir_all(&self.profile)?;
        fs::write(self.script(), script(&self.claude_report()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(self.script(), fs::Permissions::from_mode(0o755))?;
        }
        Ok(())
    }

    fn claude_state(&self) -> &'static str {
        if cfg!(windows) || !self.claude.is_dir() {
            return "missing";
        }
        let Ok(settings) = self.settings_text() else {
            return "unreadable";
        };
        match serde_json::from_str::<Value>(&settings) {
            Ok(value) => match value.get("statusLine") {
                Some(line) if line["command"] == self.command() => "connected",
                Some(_) => "custom",
                None => "available",
            },
            // A missing file can be created. A broken one is left alone.
            Err(_) if settings.trim().is_empty() => "available",
            Err(_) => "custom",
        }
    }

    /// Make Claude Code report its limits to Canopy, or stop it. Only a
    /// settings file with no status line of its own is changed.
    pub fn connect_claude(&self, connect: bool) -> Result<()> {
        let path = self.settings();
        let state = self.claude_state();
        // Found before the settings stop naming them.
        let (script, report) = (self.script(), self.claude_report());
        let settings = if state == "missing" {
            String::new()
        } else {
            self.settings_text()
                .with_context(|| format!("Could not read {}", path.display()))?
        };
        let entry = format!(
            "\n  \"statusLine\": {{ \"type\": \"command\", \"command\": {} }}",
            Value::String(self.command())
        );
        let next = match (state, connect) {
            ("available", true) => {
                self.write_script()?;
                insert(&settings, &entry)
            }
            ("connected", false) => remove(&settings, &entry)?,
            // The settings name the command, so the command must be there.
            ("connected", true) => return self.write_script(),
            ("available", false) => return Ok(()),
            (state, _) => anyhow::bail!("Claude Code settings are {state}"),
        };
        // Nothing but the status line may differ from what was there.
        let rest = |text: &str| {
            let mut value: Value = serde_json::from_str(text).ok()?;
            value.as_object_mut()?.remove("statusLine");
            Some(value)
        };
        let before = if settings.trim().is_empty() {
            "{}"
        } else {
            &settings
        };
        ensure!(
            rest(&next).is_some() && rest(&next) == rest(before),
            "Could not edit {}",
            path.display()
        );
        // Keep a settings file that is a link to another place as a link,
        // and keep who may read it.
        let path = fs::canonicalize(&path).unwrap_or(path);
        let draft = path.with_extension("json.canopy-tmp");
        fs::write(&draft, next)?;
        if let Ok(meta) = fs::metadata(&path) {
            fs::set_permissions(&draft, meta.permissions())?;
        }
        fs::rename(&draft, &path).with_context(|| format!("Could not save {}", path.display()))?;
        // The command goes only after the settings stop naming it. Claude
        // Code would run a command that is not there at each update.
        if !connect {
            let _ = fs::remove_file(script);
            let _ = fs::remove_file(report);
        }
        Ok(())
    }
}

const SCRIPT: &str = "claude-statusline.sh";

/// Add one member at the start of a JSON object, and change nothing else.
fn insert(object: &str, entry: &str) -> String {
    let Some(open) = object.find('{') else {
        return format!("{{{entry}\n}}\n");
    };
    let rest = &object[open + 1..];
    let empty = rest.trim_start().starts_with('}');
    let (comma, rest) = if empty {
        ("\n", rest.trim_start())
    } else {
        (",", rest)
    };
    format!("{}{{{entry}{comma}{rest}", &object[..open])
}

/// Take the member back out. If the file was reformatted since, drop the key
/// and write the object again.
fn remove(object: &str, entry: &str) -> Result<String> {
    for written in [format!("{entry},"), format!("{entry}\n"), entry.to_owned()] {
        if object.contains(&written) {
            return Ok(object.replacen(&written, "", 1));
        }
    }
    let mut value: Value = serde_json::from_str(object)?;
    value
        .as_object_mut()
        .context("settings are not an object")?
        .remove("statusLine");
    Ok(serde_json::to_string_pretty(&value)? + "\n")
}

/// The status line command. It prints nothing, so Claude Code shows no
/// status line. A session reports limits only after its first reply, so a
/// report without them must not replace one that has them. Several Claude
/// Code sessions run it at once, so each run writes a file of its own and
/// then puts it in place whole.
fn script(report: &Path) -> String {
    let report = quote(report);
    format!(
        "#!/bin/sh\n\
         # Written by Canopy. Claude Code runs this as its status line command.\n\
         # It saves the usage limits that Claude Code reports, so that Canopy\n\
         # can show them. To stop it, turn off Claude usage in Canopy.\n\
         input=$(cat)\n\
         case $input in\n\
         *'\"rate_limits\"'*)\n\
         \x20 umask 077\n\
         \x20 printf '%s' \"$input\" > {report}.$$.tmp && mv -f {report}.$$.tmp {report}\n\
         \x20 ;;\n\
         esac\n"
    )
}

fn quote(path: &Path) -> String {
    format!("'{}'", path.to_string_lossy().replace('\'', "'\\''"))
}

pub fn percent(value: &Value) -> Option<f32> {
    let used = value.as_f64()?;
    used.is_finite().then(|| used.clamp(0.0, 100.0) as f32)
}

pub fn whole(value: &Value) -> Option<u32> {
    value.as_u64()?.try_into().ok()
}

/// Reads a reply from a line of a session log: the folder of the session,
/// when the line names it, and the text.
type Pick = fn(&Value) -> Option<(Option<PathBuf>, String)>;

/// A reply in a line of a Claude Code session log. A subagent's words are
/// not what the person reads on the screen.
fn claude_reply(entry: &Value) -> Option<(Option<PathBuf>, String)> {
    let text = (entry["type"] == "assistant" && entry["isSidechain"] != true)
        .then(|| written(&entry["message"]["content"], "text"))??;
    Some((Some(entry["cwd"].as_str()?.into()), text))
}

/// A reply in a line of a Codex session log.
fn codex_reply(entry: &Value) -> Option<(Option<PathBuf>, String)> {
    let item = &entry["payload"];
    let text = (entry["type"] == "response_item"
        && item["type"] == "message"
        && item["role"] == "assistant")
        .then(|| written(&item["content"], "output_text"))??;
    Some((None, text))
}

/// The folder that a line of a Codex session log names for its session.
fn codex_folder(line: &str) -> Option<PathBuf> {
    if !line.contains("\"turn_context\"") && !line.contains("\"session_meta\"") {
        return None;
    }
    let entry: Value = serde_json::from_str(line).ok()?;
    matches!(entry["type"].as_str()?, "turn_context" | "session_meta")
        .then(|| entry["payload"]["cwd"].as_str().map(PathBuf::from))?
}

/// The last reply in a session log, and the folder of the session.
fn last_reply(path: &Path, pick: Pick) -> Option<(PathBuf, String)> {
    let log = tail(path, TAIL);
    let lines = || log.lines().rev().filter(|line| line.starts_with('{'));
    let (place, text) = lines()
        .filter(|line| line.contains("\"assistant\""))
        .find_map(|line| pick(&serde_json::from_str(line).ok()?))?;
    // Codex names the folder once for each turn, and at the start.
    let place = place
        .or_else(|| lines().find_map(codex_folder))
        .or_else(|| codex_folder(&first_line(path)))?;
    Some((place, text))
}

/// Where the end of a reply is on the screen, and how much of it was compared.
/// Compares only letters and digits: an agent draws a reply with its own
/// marks, and breaks its lines.
#[cfg(target_os = "macos")]
fn shown_at(screen: &str, reply: &str) -> Option<(usize, usize)> {
    const END: usize = 40;
    let letters =
        |text: &str| -> Vec<char> { text.chars().filter(|c| c.is_alphanumeric()).collect() };
    let (screen, reply) = (letters(screen), letters(reply));
    let end = &reply[reply.len().saturating_sub(END)..];
    if end.is_empty() {
        return None;
    }
    let start = screen.windows(end.len()).rposition(|part| part == end)?;
    Some((start + end.len(), end.len()))
}

/// A folder by its one true path, so that two names of it are equal.
fn real(folder: &Path) -> PathBuf {
    fs::canonicalize(folder).unwrap_or_else(|_| folder.into())
}

/// The first line of a file, up to a megabyte of it.
fn first_line(path: &Path) -> String {
    let mut line = String::new();
    if let Ok(file) = fs::File::open(path) {
        let _ = BufReader::new(file.take(1024 * 1024)).read_line(&mut line);
    }
    line
}

/// The parts of one kind in the content of a message, as one text.
fn written(content: &Value, kind: &str) -> Option<String> {
    let parts: Vec<_> = content
        .as_array()?
        .iter()
        .filter(|part| part["type"] == kind)
        .filter_map(|part| part["text"].as_str())
        .collect();
    let text = parts.join("\n\n");
    (!text.trim().is_empty()).then_some(text)
}

fn modified(path: &Path) -> Option<u32> {
    let time = fs::metadata(path).ok()?.modified().ok()?;
    time.duration_since(UNIX_EPOCH)
        .ok()?
        .as_secs()
        .try_into()
        .ok()
}

/// The entries of a folder with the greatest names.
fn newest(dir: &Path, count: usize) -> Vec<PathBuf> {
    let mut entries: Vec<_> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .collect();
    entries.sort();
    entries.into_iter().rev().take(count).collect()
}

/// How much of a session log holds its newest report and its last reply.
const TAIL: u64 = 512 * 1024;

/// The most session logs of one agent to read. Those of other folders are
/// between those of a folder, and each costs a read.
const LOGS: usize = 32;

/// The end of a file as text. A session log can grow to many megabytes, and
/// the newest report is near its end.
fn tail(path: &Path, most: u64) -> String {
    let mut bytes = Vec::new();
    if let Ok(mut file) = fs::File::open(path) {
        let length = file.metadata().map_or(0, |m| m.len());
        if file
            .seek(SeekFrom::Start(length.saturating_sub(most)))
            .is_ok()
        {
            let _ = file.take(most).read_to_end(&mut bytes);
        }
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sources(name: &str) -> Sources {
        let root = std::env::temp_dir().join(format!("canopy-usage-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        Sources {
            codex: root.join("codex"),
            claude: root.join("claude"),
            profile: root.join("profile"),
        }
    }

    fn done(sources: Sources) {
        fs::remove_dir_all(sources.profile.parent().unwrap()).unwrap();
    }

    #[test]
    fn codex_limits_come_from_the_newest_session_that_reports_them() {
        let s = sources("codex");
        assert_eq!(s.read().agents, []);
        let day = s.codex.join("sessions/2026/12/24");
        fs::create_dir_all(&day).unwrap();
        let report = |used: f64| {
            format!(
                "{{\"type\":\"event_msg\",\"payload\":{{\"type\":\"token_count\",\"rate_limits\":\
                 {{\"primary\":{{\"used_percent\":{used},\"window_minutes\":300,\"resets_at\":1798427716}},\
                 \"secondary\":{{\"used_percent\":120.0,\"window_minutes\":10080}},\"plan_type\":\"plus\"}}}}}}\n"
            )
        };
        fs::write(
            day.join("rollout-a.jsonl"),
            format!(
                "{}{}{{\"type\":\"event_msg\",\"payload\":{{\"rate_limits\":null}}}}\n",
                report(9.0),
                report(12.5)
            ),
        )
        .unwrap();
        // A newer session with a model that has a limit of its own, and one
        // that has not reported limits yet, hide nothing.
        fs::create_dir_all(s.codex.join("sessions/2026/12/25")).unwrap();
        let named = report(77.0).replace(
            "\"primary\"",
            "\"limit_id\":\"codex_next\",\"limit_name\":\"GPT-Next\",\"primary\"",
        );
        fs::write(s.codex.join("sessions/2026/12/25/rollout-a.jsonl"), named).unwrap();
        fs::write(
            s.codex.join("sessions/2026/12/25/rollout-b.jsonl"),
            "{\"type\":\"session_meta\"}\n",
        )
        .unwrap();
        let usage = s.read();
        assert_eq!(usage.claude, "missing");
        assert_eq!(usage.agents.len(), 1);
        assert_eq!(usage.agents[0].agent, "codex");
        assert!(usage.agents[0].updated > 0);
        assert_eq!(
            usage.agents[0].limits,
            [
                LimitV1 {
                    model: None,
                    minutes: Some(300),
                    used: 12.5,
                    resets_at: Some(1798427716)
                },
                // More than the whole window reads as all of it.
                LimitV1 {
                    model: None,
                    minutes: Some(10080),
                    used: 100.0,
                    resets_at: None
                },
            ]
        );
        done(s);
    }

    #[cfg(unix)]
    #[test]
    fn claude_connects_through_a_status_line_and_disconnects_cleanly() {
        let s = sources("claude");
        assert_eq!(s.read().claude, "missing");
        assert!(s.connect_claude(true).is_err());
        fs::create_dir_all(&s.claude).unwrap();
        let original = "{\n  \"model\": \"opus\",\n  \"theme\": \"dark\"\n}\n";
        fs::write(s.settings(), original).unwrap();
        assert_eq!(s.read().claude, "available");

        s.connect_claude(true).unwrap();
        assert_eq!(s.read().claude, "connected");
        let settings = fs::read_to_string(s.settings()).unwrap();
        let value: Value = serde_json::from_str(&settings).unwrap();
        assert_eq!(value["model"], "opus");
        assert_eq!(value["statusLine"]["type"], "command");
        // Every other line of the file is as the person wrote it.
        assert!(settings.ends_with(&original[1..]));

        // Claude Code pipes its status to the command. Run it as a shell would.
        let run = |input: &str| {
            use std::io::Write;
            let mut child = std::process::Command::new("/bin/sh")
                .args(["-c", value["statusLine"]["command"].as_str().unwrap()])
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .spawn()
                .unwrap();
            child
                .stdin
                .take()
                .unwrap()
                .write_all(input.as_bytes())
                .unwrap();
            let output = child.wait_with_output().unwrap();
            assert!(output.status.success());
            assert_eq!(output.stdout, b"", "the status line stays empty");
        };
        run("{\"model\":{\"id\":\"x\"},\"rate_limits\":{\"five_hour\":{\"used_percentage\":23.5,\
             \"resets_at\":1738425600},\"seven_day\":{\"used_percentage\":41.2,\"resets_at\":1738857600}}}");
        // A new session has no limits yet. It must not erase the last report.
        run("{\"model\":{\"id\":\"x\"}}");
        let usage = s.read();
        assert_eq!(usage.agents.len(), 1);
        assert_eq!(usage.agents[0].agent, "claude");
        assert_eq!(
            usage.agents[0].limits,
            [
                LimitV1 {
                    model: None,
                    minutes: Some(300),
                    used: 23.5,
                    resets_at: Some(1738425600)
                },
                LimitV1 {
                    model: None,
                    minutes: Some(10080),
                    used: 41.2,
                    resets_at: Some(1738857600)
                },
            ]
        );

        s.connect_claude(false).unwrap();
        assert_eq!(fs::read_to_string(s.settings()).unwrap(), original);
        assert_eq!(s.read().claude, "available");

        // Settings kept in another folder and linked, readable by the owner only.
        use std::os::unix::fs::PermissionsExt;
        let real = s.profile.join("dotfiles-settings.json");
        fs::rename(s.settings(), &real).unwrap();
        fs::set_permissions(&real, fs::Permissions::from_mode(0o600)).unwrap();
        std::os::unix::fs::symlink(&real, s.settings()).unwrap();
        s.connect_claude(true).unwrap();
        assert!(fs::symlink_metadata(s.settings()).unwrap().is_symlink());
        assert_eq!(
            fs::metadata(&real).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert!(fs::read_to_string(&real).unwrap().contains("statusLine"));
        s.connect_claude(false).unwrap();
        assert_eq!(fs::read_to_string(&real).unwrap(), original);
        assert_eq!(s.read().agents, []);
        assert!(!s.script().exists());
        done(s);
    }

    #[cfg(unix)]
    #[test]
    fn settings_that_cannot_be_read_are_never_replaced() {
        let s = sources("unreadable");
        fs::create_dir_all(&s.claude).unwrap();
        // Not text.
        let bytes = b"{\"permissions\": \"\xff\xfe\"}";
        fs::write(s.settings(), bytes).unwrap();
        assert_eq!(s.read().claude, "unreadable");
        assert!(s.connect_claude(true).is_err());
        assert_eq!(fs::read(s.settings()).unwrap(), bytes);
        // A link to settings on a disk that is not there now.
        fs::remove_file(s.settings()).unwrap();
        std::os::unix::fs::symlink(s.profile.join("unmounted/settings.json"), s.settings())
            .unwrap();
        assert_eq!(s.read().claude, "unreadable");
        assert!(s.connect_claude(true).is_err());
        assert!(fs::symlink_metadata(s.settings()).unwrap().is_symlink());
        assert!(!s.script().exists());
        done(s);
    }

    #[cfg(unix)]
    #[test]
    fn the_command_stays_while_the_settings_name_it() {
        use std::os::unix::fs::PermissionsExt;
        let s = sources("ordered");
        fs::create_dir_all(&s.claude).unwrap();
        s.connect_claude(true).unwrap();
        // The settings cannot be saved, so Claude Code still runs the command.
        fs::set_permissions(&s.claude, fs::Permissions::from_mode(0o500)).unwrap();
        let stopped = s.connect_claude(false);
        fs::set_permissions(&s.claude, fs::Permissions::from_mode(0o700)).unwrap();
        assert!(stopped.is_err());
        assert_eq!(s.read().claude, "connected");
        assert!(s.script().exists());
        // A command that went missing comes back when the person connects.
        fs::remove_file(s.script()).unwrap();
        s.connect_claude(true).unwrap();
        assert!(s.script().exists());
        s.connect_claude(false).unwrap();
        assert!(!s.script().exists());
        done(s);
    }

    #[cfg(unix)]
    #[test]
    fn sessions_that_report_at_once_leave_one_whole_report() {
        use std::io::Write;
        let s = sources("together");
        fs::create_dir_all(&s.claude).unwrap();
        s.connect_claude(true).unwrap();
        let padding = "x".repeat(300_000);
        let children: Vec<_> = (0..12)
            .map(|n| {
                let mut child = std::process::Command::new("/bin/sh")
                    .arg(s.script())
                    .stdin(std::process::Stdio::piped())
                    .spawn()
                    .unwrap();
                let mut stdin = child.stdin.take().unwrap();
                let input = format!(
                    "{{\"pad\":\"{padding}\",\"rate_limits\":{{\"five_hour\":\
                     {{\"used_percentage\":{n},\"resets_at\":1738425600}}}}}}"
                );
                (
                    child,
                    std::thread::spawn(move || stdin.write_all(input.as_bytes())),
                )
            })
            .collect();
        for (mut child, writer) in children {
            writer.join().unwrap().unwrap();
            assert!(child.wait().unwrap().success());
        }
        let usage = s.read();
        assert_eq!(usage.agents.len(), 1, "the report is one whole document");
        let left: Vec<_> = fs::read_dir(&s.profile)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .filter(|name| name.to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(left.is_empty(), "{left:?}");
        done(s);
    }

    #[cfg(unix)]
    #[test]
    fn the_installed_app_and_the_development_app_share_one_status_line() {
        let installed = sources("shared");
        let beside = |name: &str| Sources {
            codex: installed.codex.clone(),
            claude: installed.claude.clone(),
            profile: installed.profile.with_file_name(name),
        };
        let (installed, development) = (beside("Canopy"), beside("Canopy Dev"));
        fs::create_dir_all(&installed.claude).unwrap();
        installed.connect_claude(true).unwrap();
        let report = r#"{"rate_limits":{"five_hour":{"used_percentage":30}}}"#;
        fs::write(installed.profile.join("claude-usage.json"), report).unwrap();

        let usage = development.read();
        assert_eq!(usage.claude, "connected");
        assert_eq!(usage.agents[0].limits[0].used, 30.0);

        // Either app stops it for both, and leaves no command behind.
        development.connect_claude(false).unwrap();
        assert_eq!(installed.read().claude, "available");
        assert_eq!(installed.read().agents, []);
        assert!(!installed.profile.join("claude-statusline.sh").exists());
        done(installed);
    }

    #[cfg(unix)]
    #[test]
    fn another_status_line_is_never_replaced() {
        let s = sources("custom");
        fs::create_dir_all(&s.claude).unwrap();
        let theirs = "{\"statusLine\":{\"type\":\"command\",\"command\":\"~/mine.sh\"}}";
        fs::write(s.settings(), theirs).unwrap();
        assert_eq!(s.read().claude, "custom");
        assert!(s.connect_claude(true).is_err());
        assert!(s.connect_claude(false).is_err());
        assert_eq!(fs::read_to_string(s.settings()).unwrap(), theirs);
        // Settings that do not parse are left alone too.
        fs::write(s.settings(), "{ not json").unwrap();
        assert_eq!(s.read().claude, "custom");
        assert!(s.connect_claude(true).is_err());
        // No settings file yet: one is created, and removed content is exact.
        fs::remove_file(s.settings()).unwrap();
        s.connect_claude(true).unwrap();
        assert_eq!(s.read().claude, "connected");
        fs::write(s.settings(), "{}").unwrap();
        assert_eq!(s.read().claude, "available");
        s.connect_claude(true).unwrap();
        s.connect_claude(false).unwrap();
        assert_eq!(fs::read_to_string(s.settings()).unwrap(), "{}");
        done(s);
    }
    /// Writes a session log and sets when it was last written to.
    fn log(path: PathBuf, lines: &[&str], seconds: u64) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, lines.join("\n") + "\n").unwrap();
        let at = UNIX_EPOCH + std::time::Duration::from_secs(1_800_000_000 + seconds);
        fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(at)
            .unwrap();
    }

    /// A line of a Claude Code session log with a reply.
    fn said(folder: &Path, text: &str) -> String {
        serde_json::json!({"type": "assistant", "isSidechain": false, "cwd": folder,
            "message": {"content": [{"type": "text", "text": text}]}})
        .to_string()
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_known_session_never_takes_another_agents_reply() {
        let s = sources("own-session");
        let app = s.profile.join("app");
        let mine = "11111111-1111-1111-1111-111111111111";
        let other = "22222222-2222-2222-2222-222222222222";
        let write = |id: &str, text: &str, at| {
            log(
                s.claude.join(format!("projects/app/{id}.jsonl")),
                &[&said(&app, text)],
                at,
            );
        };
        write(other, "Other task", 2);
        // The prompt itself can contain the earlier task's reply.
        assert_eq!(s.answer("claude", mine, &app, 0, "Other task"), None);
        write(mine, "My reply", 1);
        assert_eq!(
            s.answer("claude", mine, &app, 0, "Other task"),
            Some((mine.into(), "My reply".into(), false))
        );
        done(s);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_cleared_conversation_goes_on_in_its_new_session() {
        let s = sources("cleared-session");
        let app = s.profile.join("app");
        let old = "11111111-1111-1111-1111-111111111111";
        let new = "22222222-2222-2222-2222-222222222222";
        for (id, text, at) in [(old, "Old reply", 1), (new, "New reply", 9)] {
            log(
                s.claude.join(format!("projects/app/{id}.jsonl")),
                &[&said(&app, text)],
                at,
            );
        }
        let find =
            |since: u32, screen| s.answer("claude", old, &app, 1_800_000_000 + since, screen);
        assert_eq!(
            find(5, "New reply"),
            Some((new.into(), "New reply".into(), true))
        );
        // Another terminal wrote it, because this screen does not have it.
        assert_eq!(find(5, "Something else"), None);
        // This turn wrote to the known session, so that one counts.
        assert_eq!(
            find(0, "New reply"),
            Some((old.into(), "Old reply".into(), false))
        );
        done(s);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_new_codex_session_needs_a_unique_match_on_screen() {
        let s = sources("codex-session");
        let app = s.profile.join("app");
        let mine = "11111111-1111-1111-1111-111111111111";
        let other = "22222222-2222-2222-2222-222222222222";
        let write = |id: &str, text: &str| {
            let place = serde_json::json!({"type":"session_meta","payload":{"cwd":app}});
            let reply = serde_json::json!({"type":"response_item","payload":{
                "type":"message","role":"assistant","content":[{"type":"output_text","text":text}]
            }});
            log(
                s.codex
                    .join(format!("sessions/2026/12/25/rollout-{id}.jsonl")),
                &[&place.to_string(), &reply.to_string()],
                1,
            );
        };
        let find = |screen| s.answer("codex", "", &app, 0, screen);
        write(other, "Other task");
        assert_eq!(find("My reply"), None);
        write(mine, "My reply");
        assert_eq!(
            find("Other task\nMy reply"),
            Some((mine.into(), "My reply".into(), true))
        );
        write(other, "My reply");
        assert_eq!(find("My reply"), None);
        assert_eq!(
            s.answer("codex", mine, &app, 0, "My reply"),
            Some((mine.into(), "My reply".into(), true))
        );
        done(s);
    }

    #[test]
    fn many_busy_sessions_do_not_hide_the_reply_of_one_that_waits() {
        let s = sources("busy");
        let app = s.profile.join("app");
        fs::create_dir_all(&app).unwrap();
        for at in 0..12 {
            log(
                s.claude.join(format!("projects/-work-app/{at}.jsonl")),
                &[&said(&app, &format!("Reply {at}"))],
                at,
            );
        }
        let replies = s.replies(&app);
        assert_eq!(replies.len(), 12);
        assert_eq!(replies.last().unwrap().text, "Reply 0");
        done(s);
    }

    #[test]
    fn diagram_replies_are_all_those_of_a_folder_with_a_diagram() {
        let s = sources("diagrams");
        let app = s.profile.join("app");
        let other = s.profile.join("other");
        for folder in [&app, &other] {
            fs::create_dir_all(folder).unwrap();
        }
        assert!(s.diagram_replies(&app).is_empty());
        let drawing = |name: &str| format!("{name}\n\n```mermaid\ngraph TD\n  A --> B\n```");
        log(
            s.claude.join("projects/-work-app/one.jsonl"),
            &[
                &serde_json::json!({"type": "user", "cwd": app,
                    "message": {"content": "an assistant wrote ```mermaid"}})
                .to_string(),
                &said(&app, &drawing("first")),
                &said(&app, &drawing("second")),
                &said(&app, "No drawing in this one"),
                &said(&other, &drawing("from another folder")),
            ],
            10,
        );
        log(
            s.codex.join("sessions/2026/12/25/rollout-a.jsonl"),
            &[
                &serde_json::json!({"type": "session_meta", "payload": {"cwd": app}}).to_string(),
                &serde_json::json!({"type": "response_item", "payload": {"type": "message",
                    "role": "assistant",
                    "content": [{"type": "output_text", "text": drawing("codex")}]}})
                .to_string(),
            ],
            20,
        );
        assert_eq!(
            s.diagram_replies(&app),
            [drawing("codex"), drawing("second"), drawing("first")]
        );
        assert_eq!(s.diagram_replies(&other), [drawing("from another folder")]);
        done(s);
    }

    #[test]
    fn replies_are_the_last_words_of_the_newest_sessions_of_a_folder() {
        let s = sources("replies");
        let app = s.profile.join("app");
        let other = s.profile.join("other");
        let part = app.join("part");
        for folder in [&part, &other] {
            fs::create_dir_all(folder).unwrap();
        }
        assert_eq!(s.replies(&app), []);
        let plan = "## Plan  \nline\n\n```rust\nfn main() {}\n```";
        log(
            s.claude.join("projects/-work-app/one.jsonl"),
            &[
                "cut in the middle of a line\"}",
                r#"{"type":"user","message":{"content":"assistant, write the plan"}}"#,
                &said(&app, "An earlier reply"),
                &said(&app, plan),
                r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash"}]}}"#,
                r#"{"type":"assistant","isSidechain":true,"message":{"content":[{"type":"text","text":"A subagent"}]}}"#,
                r#"{"type":"assistant","message":{"content":[{"type":"text","text":"cut"#,
                r#"{"type":"system","subtype":"turn_duration"}"#,
            ],
            30,
        );
        // A session with no reply yet, and a newer one in another folder.
        log(
            s.claude.join("projects/-work-app/two.jsonl"),
            &[r#"{"type":"user","message":{"content":"hello"}}"#],
            40,
        );
        log(
            s.claude.join("projects/-work-other/three.jsonl"),
            &[&said(&other, "Written in another folder")],
            50,
        );
        // The agent went into a folder of the project and wrote from there.
        log(
            s.claude.join("projects/-work-app-part/four.jsonl"),
            &[&said(&part, "Written in a folder of the project")],
            20,
        );
        // Many newer sessions of other folders do not hide those of this one.
        for at in 0..12 {
            log(
                s.claude
                    .join(format!("projects/-work-other/more-{at}.jsonl")),
                &[r#"{"type":"user","message":{"content":"hello"}}"#],
                60 + at,
            );
        }
        let codex = |name: &str, lines: &[&str], at| {
            log(s.codex.join("sessions/2026/12/25").join(name), lines, at);
        };
        let wrote = |text: &str| {
            serde_json::json!({"type": "response_item", "payload": {"type": "message",
                "role": "assistant", "content": [{"type": "output_text", "text": text}]}})
            .to_string()
        };
        let place = |kind: &str, folder: &Path| {
            serde_json::json!({"type": kind, "payload": {"cwd": folder}}).to_string()
        };
        // Codex names the folder at the start of the log, or before a turn.
        codex(
            "rollout-a.jsonl",
            &[
                &place("session_meta", &app),
                &wrote("Codex wrote this"),
                r#"{"type":"event_msg","payload":{"type":"token_count"}}"#,
            ],
            35,
        );
        codex(
            "rollout-b.jsonl",
            &[
                &place("session_meta", &app),
                &place("turn_context", &other),
                &wrote("Codex in another folder"),
            ],
            45,
        );
        let replies = |folder: &Path| -> Vec<_> {
            (s.replies(folder).into_iter())
                .map(|reply| (reply.agent, reply.text))
                .collect()
        };
        assert_eq!(
            replies(&app),
            [
                ("codex".to_owned(), "Codex wrote this".to_owned()),
                ("claude".to_owned(), plan.to_owned()),
                (
                    "claude".to_owned(),
                    "Written in a folder of the project".to_owned()
                ),
            ]
        );
        assert_eq!(
            replies(&part),
            [(
                "claude".to_owned(),
                "Written in a folder of the project".to_owned()
            )]
        );
        assert_eq!(
            replies(&other),
            [
                ("claude".to_owned(), "Written in another folder".to_owned()),
                ("codex".to_owned(), "Codex in another folder".to_owned()),
            ]
        );
        done(s);
    }
}
