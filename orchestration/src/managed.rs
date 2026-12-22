//! Build one managed submission after capability negotiation and session binding.
//! No process launch, terminal injection, authorization or completion inference.
use anyhow::{bail, ensure, Result};
use serde_json::{json, Value};

#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Mode {
    New,
    Existing,
    Continue,
    Resume,
}

#[derive(Debug, PartialEq, Clone)]
pub enum Command {
    Codex { method: String, params: Value },
    Claude { args: Vec<String>, stdin: String },
}

// Claude also accepts names and transcript paths for --resume. Allow only IDs.
fn uuid_shape(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, byte)| match i {
            8 | 13 | 18 | 23 => byte == b'-',
            _ => matches!(byte, b'0'..=b'9' | b'a'..=b'f'),
        })
}

pub fn prepare(
    provider: &str,
    session: &str,
    instruction: &str,
    mode: Mode,
    goal: bool,
) -> Result<Command> {
    ensure!(
        !session.is_empty() && !session.chars().any(|c| c.is_whitespace() || c.is_control()),
        "invalid managed session"
    );
    ensure!(!instruction.trim().is_empty(), "missing instruction");
    let slash_goal = instruction.split_whitespace().next() == Some("/goal");
    ensure!(!slash_goal || goal, "goal capability required");
    match provider {
        // tests/provider-server.mjs observes an automatic turn on activation.
        // Never follow this request with a second turn/start.
        "codex" if goal => {
            let objective = if slash_goal {
                instruction.trim_start()["/goal".len()..]
                    .strip_prefix(char::is_whitespace)
                    .unwrap_or_default()
            } else {
                instruction
            };
            ensure!(!objective.trim().is_empty(), "missing goal objective");
            Ok(Command::Codex {
                method: "thread/goal/set".into(),
                params: json!({
                    "threadId": session, "objective": objective,
                    "status": "active", "origin": "user"
                }),
            })
        }
        "codex" => Ok(Command::Codex {
            method: "turn/start".into(),
            params: json!({
                "threadId": session,
                "input": [{"type": "text", "text": instruction, "text_elements": []}]
            }),
        }),
        "claude" => {
            ensure!(!goal, "Claude goal verdict unavailable");
            ensure!(
                uuid_shape(session),
                "lowercase Claude session UUID required"
            );
            let selector = match mode {
                Mode::New => "--session-id",
                Mode::Continue | Mode::Resume => "--resume",
                Mode::Existing => bail!("Claude live attachment unavailable"),
            };
            let args = [
                "-p",
                "--verbose",
                "--input-format",
                "stream-json",
                "--output-format",
                "stream-json",
                selector,
                session,
            ]
            .map(String::from)
            .into();
            let message = json!({
                "type": "user", "session_id": session, "parent_tool_use_id": null,
                "message": {"role": "user", "content": instruction}
            });
            Ok(Command::Claude {
                args,
                stdin: format!("{message}\n"),
            })
        }
        _ => bail!("unsupported managed provider"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "550e8400-e29b-41d4-a716-446655440000";
    const TEXT: &str = "/status\r\n東京 🌿 $skill \"quoted\"\n--resume other && echo x  ";

    #[test]
    fn codex_uses_the_bound_thread_for_every_target() {
        for mode in [Mode::New, Mode::Existing, Mode::Continue, Mode::Resume] {
            assert_eq!(
                prepare("codex", ID, TEXT, mode, false).unwrap(),
                Command::Codex {
                    method: "turn/start".into(),
                    params: json!({"threadId": ID, "input": [
                        {"type":"text", "text":TEXT, "text_elements":[]}
                    ]}),
                }
            );
        }
    }

    #[test]
    fn codex_goal_activates_once_and_preserves_the_objective() {
        for input in [TEXT.to_owned(), format!("/goal {TEXT}")] {
            assert_eq!(
                prepare("codex", ID, &input, Mode::Continue, true).unwrap(),
                Command::Codex {
                    method: "thread/goal/set".into(),
                    params: json!({"threadId":ID, "objective":TEXT,
                                   "status":"active", "origin":"user"}),
                }
            );
        }
    }

    #[test]
    fn claude_binds_one_stdin_record_to_an_explicit_session() {
        for (mode, flag) in [
            (Mode::New, "--session-id"),
            (Mode::Continue, "--resume"),
            (Mode::Resume, "--resume"),
        ] {
            let Command::Claude { args, stdin } = prepare("claude", ID, TEXT, mode, false).unwrap()
            else {
                panic!("expected Claude");
            };
            assert_eq!(
                args,
                [
                    "-p",
                    "--verbose",
                    "--input-format",
                    "stream-json",
                    "--output-format",
                    "stream-json",
                    flag,
                    ID
                ]
            );
            assert_eq!(stdin.lines().count(), 1);
            assert!(stdin.ends_with('\n'));
            assert_eq!(
                serde_json::from_str::<Value>(&stdin).unwrap(),
                json!({"type":"user","session_id":ID,"parent_tool_use_id":null,
                       "message":{"role":"user","content":TEXT}})
            );
        }
    }

    #[test]
    fn unsupported_requests_never_fall_back_to_prompt_or_latest_session() {
        for (provider, session, input, mode, goal) in [
            ("other", ID, TEXT, Mode::New, false),
            ("codex", "", TEXT, Mode::Existing, false),
            ("codex", ID, "/goal  ", Mode::Continue, true),
            ("codex", ID, "/goal x", Mode::New, false),
            ("claude", ID, TEXT, Mode::Existing, false),
            ("claude", ID, TEXT, Mode::New, true),
            ("claude", ID, "  /goal x", Mode::Resume, false),
            ("claude", "--continue", TEXT, Mode::Resume, false),
            ("claude", "named", TEXT, Mode::Continue, false),
        ] {
            assert!(prepare(provider, session, input, mode, goal).is_err());
        }
    }
}
