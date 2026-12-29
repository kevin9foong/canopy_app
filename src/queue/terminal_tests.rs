use super::*;
use crate::{launch::Launch, launch::Program, registry::Registry, usage::Sources};
use canopy_scheduler::{Image, Input, Task};
use serde_json::Value;
use std::{os::unix::fs::PermissionsExt, sync::OnceLock};

// Reports and writes its log as the real tools do. Each line that a person
// types is a turn.
const AGENT: &str = r#"#!/bin/sh
logs=$PWD/logs/projects/p; mkdir -p "$logs"
echo "$*" >>"$PWD/started"
session=00000000-0000-0000-0000-000000000000
for arg; do
  case $last in --session-id|--resume) session=$arg;; esac
  last=$arg
done
state() { printf '\033]7501;state=%s:app=claude-code%s\007' "$1" "$2"; }
turn() {
  state working :msg=TG9va2luZw==
  # The words of the person, without what Canopy asks for after them.
  said=${1%%??Your final message is passed on to*}
  case $said in one|two) set -- "$said";; esac
  case $1 in
  one|two)
    touch "$1"; n=0
    until [ -e one ] && [ -e two ]; do n=$((n+1)); [ $n -gt 200 ] && exit 9; sleep 0.05; done
    answer="$1 ready";;
  *'"01":"one ready"'*) answer="got it";;
  Ask*) state blocked :kind=permission; read -r answer; state working;;
  Hang*) perl -MPOSIX -e 'POSIX::setsid(); exec "sleep", "4071"' & wait;;
  Quit*) exit 3;;
  Error*) state error; return;;
  Link*) answer='See the pull request (https://example.com/a/long/address/12)'; shown='See the pull request';;
  Clear*) session=33333333-3333-3333-3333-333333333333; answer="New session";;
  Leave*) sleep 1; state idle; sleep 1; exit 0;;
  *BRAVO*) answer="after BRAVO";;
  *) answer="$said";;
  esac
  printf '{"type":"assistant","cwd":"%s","message":{"content":[{"type":"text","text":"%s"}]}}\n' "$PWD" "$answer" >>"$logs/$session.jsonl"
  printf '%s\n' "${shown:-$answer}"; shown=
  state done
}
printf '\033]7501;?\007'
stty -echo -icanon; dd bs=1 count=80 2>/dev/null | grep -q 'states=idle' || exit 8; stty icanon
[ "$1" = --resume ] && sleep 1
state idle
[ "$1" = --resume ] || turn "$last"
while read -r line; do turn "$line"; done
"#;

const CODEX: &str = r#"#!/bin/sh
[ "$1" = --help ] && exit 0
if [ "$1" = resume ] && [ "$2" = 22222222-2222-2222-2222-222222222222 ]; then
  printf '\033]7501;state=idle:app=codex\007'
  read -r more
  exit 0
fi
case $2 in *READY*) ;; *) exit 1;; esac
stty -echo
printf '\033]7501;state=blocked:app=codex:kind=permission\007'
read -r answer
printf '\033]7501;state=working:app=codex\007BRAVO\n\033]7501;state=done:app=codex\007'
read -r more
"#;

fn agent_path() -> std::ffi::OsString {
    static BIN: OnceLock<PathBuf> = OnceLock::new();
    let bin = BIN.get_or_init(|| {
        let bin = queue_workspace("bin").unwrap();
        for (name, script) in [("claude", AGENT), ("codex", CODEX)] {
            let exe = bin.join(name);
            std::fs::write(&exe, script).unwrap();
            std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        bin
    });
    format!("{}:/usr/bin:/bin", bin.display()).into()
}

fn page(name: &str) -> Result<(Page, Arc<Registry>)> {
    crate::agents::use_path(agent_path());
    let page = Page::new(name)?;
    let folder = |name: &str| page.dir.join(name);
    let sources = Sources {
        codex: folder("codex"),
        claude: folder("logs"),
        profile: folder("profile"),
    };
    let registry = with_terminals(&page, Some(sources))?;
    Ok((page, registry))
}

fn with_terminals(page: &Page, sources: Option<Sources>) -> Result<Arc<Registry>> {
    let registry = Arc::new(Registry::open(Launch {
        // Not /bin/sh, which gives its process to another shell on macOS.
        shell: "/bin/bash".into(),
        cwd: page.dir.clone(),
    })?);
    page.runner.use_terminals(
        Arc::new(Terminals::new(registry.clone(), sources)),
        &page.path,
    );
    Ok(registry)
}

impl Page {
    fn agent(&self, prompt: &str, after: &[Id]) -> Result<Id> {
        let mut task = Task::new(prompt, prompt);
        task.provider = "claude".into();
        task.cwd = self.dir.to_string_lossy().into_owned();
        task.dependencies = after.to_vec();
        Ok(self.runner.open(&self.path)?.create(task)?.task)
    }
    fn read(&self, action: crate::progress::ProgressActionV1) -> Result<Value> {
        Ok(serde_json::to_value(
            self.runner.progress(self.path.clone(), action)?,
        )?)
    }
    fn row(&self, id: Id) -> Result<Value> {
        let list = self.read(crate::progress::ProgressActionV1::List)?;
        let rows = list["activity"].as_array().unwrap();
        let row = rows.iter().find(|row| row["id"] == id);
        Ok(row.cloned().unwrap_or_default())
    }
    /// What the last run of a task got from the tasks before it.
    fn used(&self, id: Id) -> Result<Vec<String>> {
        let details = crate::progress::ProgressActionV1::Details { id: id as u32 };
        let used = self.read(details)?["history"][0]["used"].take();
        let used = used.as_array().context("No list")?.iter();
        Ok(used
            .map(|one| one["text"].as_str().unwrap().to_owned())
            .collect())
    }
    /// Whether a task before this one gave other words since.
    fn newer(&self, id: Id) -> Result<bool> {
        let details = crate::progress::ProgressActionV1::Details { id: id as u32 };
        Ok(self.read(details)?["history"][0]["used"][0]["newer"].is_string())
    }
    /// The row of a task, once it has this status and words.
    fn shows(&self, id: Id, status: &str, summary: &str) -> Result<Value> {
        let mut row = Value::Null;
        // An installed agent has to wait for its model.
        let looks = std::env::var_os("CANOPY_TRUSTED").map_or(400, |_| 1600);
        for _ in 0..looks {
            row = self.row(id)?;
            if row["status"] == status && row["summary"] == summary {
                return Ok(row);
            }
            thread::sleep(std::time::Duration::from_millis(50));
        }
        let terminals = self.runner.shared.terminals.get();
        let screen = row["terminal"]
            .as_u64()
            .and_then(|pane| terminals?.registry.screen(pane as u32));
        let screen = screen.unwrap_or_default().0;
        anyhow::bail!("Expected {status} “{summary}”. It stayed at {row:#}\n{screen}")
    }
    /// Waits for a status when the words do not matter.
    fn becomes(&self, id: Id, status: &str) -> Result<Value> {
        for _ in 0..400 {
            let row = self.row(id)?;
            if row["status"] == status {
                return Ok(row);
            }
            thread::sleep(std::time::Duration::from_millis(50));
        }
        anyhow::bail!("Expected {status}. It stayed at {:#}", self.row(id)?)
    }
    fn ask(&self, action: QueueActionV1) -> Result<u32> {
        let made = self.runner.request(self.path.clone(), 1, action)?;
        made.context("Nothing made")
    }
    fn stop(&self, id: Id) -> Result<()> {
        let ids = vec![id as u32];
        self.runner
            .request(self.path.clone(), 1, QueueActionV1::Stop { ids })?;
        Ok(())
    }
    fn join(&self, terminal: u32) -> Result<Id> {
        let (title, project) = ("Mine".into(), String::new());
        let id = self.ask(QueueActionV1::Join {
            terminal,
            title,
            project,
        })?;
        Ok(id.into())
    }
    /// A terminal that a person started, outside of any task.
    fn terminal(&self, registry: &Registry, args: &[&str]) -> Result<u32> {
        let program = Program {
            args: args.iter().map(Into::into).collect(),
            path: agent_path(),
        };
        registry.open_program(None, "", &self.dir, "Mine", &program)
    }
    fn end(self, registry: &Registry) -> Result<()> {
        self.runner.shutdown();
        registry.shutdown();
        let folder = self.path.parent().unwrap();
        if folder != self.dir {
            std::fs::remove_dir_all(folder)?;
        }
        Ok(())
    }
}

fn pane(row: &Value) -> u32 {
    row["terminal"].as_u64().expect("no terminal") as u32
}

// Two agents wait for each other's file, so they pass only side by side. The
// shell command after them has the folder to itself and gets both files.
#[test]
fn agents_share_a_folder_and_pass_their_answers_on() -> Result<()> {
    let (page, registry) = page("agents")?;
    let one = page.agent("one", &[])?;
    let two = page.agent("two", &[])?;
    let check = page.add("ls -1 one two", &[one, two])?;
    let mut last = Task::new("last", "Review {{01}}");
    last.provider = "claude".into();
    last.cwd = page.dir.to_string_lossy().into_owned();
    last.dependencies = vec![one, check];
    let output = "output".into();
    last.inputs.insert(
        "01".into(),
        Input {
            source: one,
            output,
        },
    );
    let last = page.runner.open(&page.path)?.create(last)?.task;
    let before = registry.list(1)?;
    page.run(&[last, check, two, one], None)?;
    page.shows(last, "done", "got it")?;
    page.shows(one, "done", "one ready")?;
    page.shows(check, "done", "one")?;
    // Each agent has a tab, and the person still has theirs.
    until("the tab of the command stayed", || {
        registry
            .list(1)
            .is_ok_and(|after| after.groups.len() == before.groups.len() + 3)
    })?;
    let after = registry.list(1)?;
    assert_eq!(after.active, before.active);
    page.end(&registry)
}

#[test]
fn a_person_steers_a_task_in_its_terminal_until_another_task_has_the_result() -> Result<()> {
    let (page, registry) = page("steer")?;
    let first = page.agent("Ask me", &[])?;
    page.run(&[first], None)?;
    let row = page.shows(first, "waiting", "Waits for your answer")?;
    registry.press(pane(&row), "ALPHA\r");
    page.shows(first, "done", "ALPHA")?;
    // Nobody has this result, so the task takes what comes next.
    registry.press(pane(&row), "BRAVO CHARLIE\r");
    let row = page.shows(first, "done", "after BRAVO")?;
    let next = page.agent("Go on", &[first])?;
    page.run(&[next], None)?;
    page.shows(next, "done", "after BRAVO")?;
    // The later task keeps what it got, and the terminal and its newest reply
    // stay with the first one.
    let terminal = pane(&row);
    registry.press(terminal, "CHARLIE\r");
    let row = page.shows(first, "done", "CHARLIE")?;
    assert_eq!(pane(&row), terminal);
    let row = page.row(next)?;
    assert_eq!(
        (&row["status"], &row["summary"]),
        (&"done".into(), &"after BRAVO".into())
    );
    assert_eq!(page.used(next)?, ["after BRAVO"]);
    page.end(&registry)
}

#[test]
fn a_later_task_that_runs_again_gets_the_newest_reply() -> Result<()> {
    let (page, registry) = page("newest")?;
    let first = page.agent("one ready", &[])?;
    let mut task = Task::new("next", "Review {{01}}");
    task.provider = "claude".into();
    task.cwd = page.dir.to_string_lossy().into_owned();
    task.dependencies = vec![first];
    let output = "output".into();
    let input = Input {
        source: first,
        output,
    };
    task.inputs.insert("01".into(), input);
    let next = page.runner.open(&page.path)?.create(task)?.task;
    page.run(&[first, next], None)?;
    page.shows(next, "done", "got it")?;
    let terminal = pane(&page.row(first)?);

    assert_eq!(page.used(next)?, ["one ready"]);
    // The same words again are nothing new.
    let runs = || -> Result<usize> { Ok(Store::open(&page.path)?.attempt_ids(first)?.len()) };
    registry.press(terminal, "one ready\r");
    while runs()? < 2 {
        thread::sleep(std::time::Duration::from_millis(50));
    }
    page.shows(first, "done", "one ready")?;
    assert!(!page.newer(next)?);
    registry.press(terminal, "BRAVO\r");
    page.shows(first, "done", "after BRAVO")?;
    assert!(page.newer(next)?);
    stays(&page, next, |row| {
        row["status"] == "done" && row["summary"] == "got it"
    })?;

    // More words in the later task go on from what it got at its start.
    registry.press(pane(&page.row(next)?), "More\r");
    page.shows(next, "done", "More")?;
    assert_eq!(page.used(next)?, ["one ready"]);
    page.run(&[next], None)?;
    page.shows(next, "done", "after BRAVO")?;
    assert_eq!(page.used(next)?, ["after BRAVO"]);
    assert!(!page.newer(next)?);

    // The agent still works, so the later task waits.
    registry.press(terminal, "Ask me\r");
    page.shows(first, "waiting", "Waits for your answer")?;
    page.run(&[next], None)?;
    assert_eq!(page.row(next)?["status"], "queued");
    registry.press(terminal, "one ready\r");
    page.shows(next, "done", "got it")?;
    assert_eq!(page.used(next)?, ["one ready"]);
    page.end(&registry)
}

#[test]
fn the_task_before_can_change_between_a_command_and_an_agent() -> Result<()> {
    let (page, registry) = page("switch-provider")?;
    let first = page.agent("Original", &[])?;
    let next = page.agent("Review", &[first])?;
    page.run(&[first, next], None)?;
    page.becomes(next, "done")?;
    assert_eq!(page.used(next)?, ["Original"]);

    let change = |provider: &str, instruction: &str| -> Result<()> {
        let mut db = Store::open(&page.path)?;
        let key = head(&db, first)?;
        let mut task = db.task(key)?;
        task.provider = provider.into();
        task.instruction = instruction.into();
        db.edit(key, task)?;
        page.run(&[first], None)
    };
    let used = || -> Result<Value> {
        let details = crate::progress::ProgressActionV1::Details { id: next as u32 };
        Ok(page.read(details)?["history"][0]["used"][0].take())
    };
    change("shell", "printf Changed")?;
    page.shows(first, "done", "Changed")?;
    assert_eq!(page.row(next)?["status"], "done");
    assert_eq!(page.used(next)?, ["Original"]);
    assert!(page.newer(next)?);
    assert_eq!(used()?["newerOutput"], "stdout");

    page.run(&[next], None)?;
    page.becomes(next, "done")?;
    assert_eq!(page.used(next)?, ["Changed"]);
    assert!(!page.newer(next)?);

    change("claude", "Final")?;
    page.shows(first, "done", "Final")?;
    assert_eq!(page.used(next)?, ["Changed"]);
    assert!(page.newer(next)?);
    assert_eq!(used()?["newerOutput"], "output");
    page.end(&registry)
}

#[test]
fn a_newer_reply_does_not_hold_back_the_queue() -> Result<()> {
    let (page, registry) = page("queue")?;
    let first = page.agent("Hello", &[])?;
    let slow = page.agent("Ask", &[first])?;
    let last = page.agent("Ask last", &[slow])?;
    page.run(&[first, slow, last], None)?;
    let asks = pane(&page.shows(slow, "waiting", "Waits for your answer")?);
    let terminal = pane(&page.row(first)?);
    registry.press(terminal, "BRAVO\r");
    page.shows(first, "done", "after BRAVO")?;
    // Another task after the first one starts while the queue goes on.
    let beside = page.agent("Ask beside", &[first])?;
    page.run(&[beside], None)?;
    let row = page.shows(beside, "waiting", "Waits for your answer")?;
    registry.press(pane(&row), "Beside\r");
    page.shows(beside, "done", "Beside")?;
    assert_eq!(page.used(beside)?, ["after BRAVO"]);
    registry.press(asks, "ok\r");
    let row = page.shows(last, "waiting", "Waits for your answer")?;
    registry.press(pane(&row), "Last\r");
    page.shows(last, "done", "Last")?;
    page.shows(slow, "done", "ok")?;
    assert_eq!(page.used(slow)?, ["Hello"]);
    page.end(&registry)
}

#[test]
fn a_task_starts_after_the_work_in_an_open_terminal() -> Result<()> {
    let (page, registry) = page("join")?;
    // It works now.
    let mine = page.terminal(&registry, &["claude", "Ask me"])?;
    let work = page.join(mine)?;
    assert_eq!(page.join(mine)?, work, "one task for one piece of work");
    let next = page.agent("Go on", &[work])?;
    page.run(&[next], None)?;
    page.shows(work, "waiting", "Waits for your answer")?;
    assert_eq!(page.row(next)?["status"], "queued");
    registry.press(mine, "BRAVO\r");
    page.shows(work, "done", "BRAVO")?;
    page.shows(next, "done", "after BRAVO")?;

    // It is done already.
    let mine = page.terminal(&registry, &["claude", "Ready"])?;
    while registry.work(mine).is_none_or(|work| work.turns == 0) {
        thread::sleep(std::time::Duration::from_millis(20));
    }
    let work = page.join(mine)?;
    page.shows(work, "done", "Ready")?;
    Store::open(&page.path)?.remove(work)?;
    let again = page.join(mine)?;
    assert_ne!(again, work, "a removed task does not come back");
    page.shows(again, "done", "Ready")?;

    // Commands, and a shell that has nothing to do.
    let good = page.join(page.terminal(&registry, &["sleep", "1"])?)?;
    let bad = page.join(page.terminal(&registry, &["sh", "-c", "sleep 1; exit 3"])?)?;
    let shell = registry.list(1)?.sessions[0].id;
    let idle = page.join(shell)?;
    page.shows(idle, "open", "")?;
    page.shows(bad, "failed", "It ended with exit code 3")?;
    page.becomes(good, "done")?;
    page.end(&registry)
}

#[test]
fn a_task_ends_when_its_agent_or_its_terminal_does() -> Result<()> {
    let (page, registry) = page("ends")?;
    let quits = page.agent("Quit", &[])?;
    let hangs = page.agent("Hang", &[])?;
    let closed = page.agent("Hang too", &[])?;
    page.run(&[quits, hangs, closed], None)?;
    page.shows(quits, "failed", "The agent closed before it was done")?;
    page.shows(hangs, "running", "Looking")?;
    let row = page.shows(closed, "running", "Looking")?;
    registry.close(pane(&row))?;
    page.shows(closed, "failed", "Its terminal was closed")?;
    page.stop(hangs)?;
    page.shows(hangs, "cancelled", "")?;
    for _ in 0..100 {
        let left = std::process::Command::new("pgrep")
            .args(["-xf", "sleep 4071"])
            .output()?;
        if !left.status.success() {
            return page.end(&registry);
        }
        thread::sleep(std::time::Duration::from_millis(50));
    }
    anyhow::bail!("A command goes on after its task")
}

#[test]
fn a_task_opens_again_and_a_new_run_puts_the_old_terminal_away() -> Result<()> {
    let (page, registry) = page("again")?;
    let id = page.agent("Hello", &[])?;
    page.run(&[id], None)?;
    let first = pane(&page.shows(id, "done", "Hello")?);
    // The person looks at it, and does not end up in another tab.
    registry.show(first);
    page.run(&[id], None)?;
    for _ in 0..200 {
        if registry.work(first).is_none() {
            break;
        }
        thread::sleep(std::time::Duration::from_millis(50));
    }
    assert!(registry.work(first).is_none());
    let row = page.shows(id, "done", "Hello")?;
    assert_eq!(registry.list(1)?.active, pane(&row));
    registry.close(pane(&row))?;
    assert!(page.row(id)?["terminal"].is_null());

    let opened = page.ask(QueueActionV1::Open { id: id as u32 })?;
    let details = crate::progress::ProgressActionV1::Details { id: id as u32 };
    let session = page.read(details)?["history"][0]["session"].clone();
    let log = format!("logs/projects/p/{}.jsonl", session.as_str().unwrap());
    let said = std::fs::read_to_string(page.dir.join(&log))?;
    assert_eq!(pane(&page.row(id)?), opened);
    thread::sleep(std::time::Duration::from_millis(500));
    registry.press(opened, "More\r");
    for _ in 0..100 {
        if std::fs::read_to_string(page.dir.join(&log))?.len() > said.len() {
            return page.end(&registry);
        }
        thread::sleep(std::time::Duration::from_millis(50));
    }
    anyhow::bail!("The session did not go on")
}

/// Checks for a while that nothing changes a task.
fn stays(page: &Page, id: Id, is: impl Fn(&Value) -> bool) -> Result<()> {
    for _ in 0..40 {
        let row = page.row(id)?;
        ensure!(is(&row), "It changed: {row:#}");
        thread::sleep(std::time::Duration::from_millis(50));
    }
    Ok(())
}

#[test]
fn a_terminal_with_no_work_holds_nothing_back() -> Result<()> {
    let (page, registry) = page("idle")?;
    let idle = page.join(registry.list(1)?.sessions[0].id)?;
    page.shows(idle, "open", "")?;
    let shell = page.add("echo free", &[])?;
    page.run(&[shell], None)?;
    page.shows(shell, "done", "free")?;
    for _ in 0..200 {
        if !page.runner.active() {
            break;
        }
        thread::sleep(std::time::Duration::from_millis(50));
    }
    assert!(!page.runner.active());
    page.remove(idle)?;

    // The shell ran a command before the agent, which did nothing yet.
    let marks =
        "printf '\\033]133;C\\007\\033]133;D;0\\007\\033]133;C\\007'; exec claude --resume 11111111-1111-1111-1111-111111111111";
    let mine = page.terminal(&registry, &["sh", "-c", marks])?;
    while registry.work(mine).is_none_or(|w| w.agent.is_none()) {
        thread::sleep(std::time::Duration::from_millis(20));
    }
    assert_eq!(registry.work(mine).unwrap().turns, 1);
    assert!(!registry.has_work());
    let work = page.join(mine)?;
    page.shows(work, "open", "")?;
    stays(&page, work, |row| row["status"] == "open")?;
    registry.press(mine, "Now\r");
    page.shows(work, "done", "Now")?;
    page.end(&registry)
}

#[test]
fn a_task_is_not_done_when_its_agent_leaves_early() -> Result<()> {
    let (page, registry) = page("leaves")?;
    let id = page.agent("Leave", &[])?;
    page.run(&[id], None)?;
    let row = page.shows(id, "waiting", "Stopped before it was done")?;
    page.shows(id, "failed", "The agent closed before it was done")?;
    // What the person runs there next is not of the task.
    let words = "printf '\\033]133;C\\007\\033]133;D;0\\007'\r";
    registry.press(pane(&row), words);
    stays(&page, id, |row| row["status"] == "failed")?;
    page.end(&registry)
}

// A command passes its output to Codex. Only another session has written
// its log, so the reply for Claude Code must come from this screen.
#[test]
fn codex_passes_its_own_reply_on_when_its_log_is_late() -> Result<()> {
    let (page, registry) = page("codex-late")?;
    let first = page.add("printf READY", &[])?;
    let mut task = Task::new("Review", "Review");
    task.provider = "codex".into();
    task.cwd = page.dir.to_string_lossy().into_owned();
    task.dependencies = vec![first];
    let review = page.runner.open(&page.path)?.create(task)?.task;
    let last = page.agent("Go on", &[review])?;
    page.run(&[first, review, last], None)?;
    let asks = page.shows(review, "waiting", "Waits for your answer")?;
    assert_eq!(page.used(review)?, ["READY"]);
    assert_eq!(page.row(last)?["status"], "queued");
    let logs = page.dir.join("codex/sessions/2026/12/25");
    std::fs::create_dir_all(&logs)?;
    let other = logs.join("rollout-22222222-2222-2222-2222-222222222222.jsonl");
    let place = serde_json::json!({"type":"session_meta","payload":{"cwd":page.dir}});
    let reply = serde_json::json!({"type":"response_item","payload":{
        "type":"message","role":"assistant","content":[{"type":"output_text","text":"Other task"}]
    }});
    std::fs::write(other, format!("{place}\n{reply}\n"))?;
    registry.press(pane(&asks), "yes\r");
    page.becomes(last, "done")?;
    assert_eq!(page.used(last)?, ["BRAVO"]);
    page.end(&registry)
}

#[test]
fn a_task_has_the_reply_of_its_own_agent() -> Result<()> {
    let (page, registry) = page("own")?;
    let id = page.agent("Ask", &[])?;
    page.run(&[id], None)?;
    let row = page.shows(id, "waiting", "Waits for your answer")?;
    let logs = page.dir.join("logs/projects/p");
    let other = logs.join("22222222-2222-2222-2222-222222222222.jsonl");
    let text = serde_json::json!([{"type": "text", "text": "Done"}]);
    let line = serde_json::json!({
        "type": "assistant", "cwd": page.dir, "message": {"content": text}
    });
    let answer = "The migration is Done and 3 tests fail";
    registry.press(pane(&row), &format!("{answer}\r"));
    // The log of the other agent is always the newest.
    for _ in 0..40 {
        std::fs::write(&other, format!("{line}\n"))?;
        thread::sleep(std::time::Duration::from_millis(50));
    }
    page.shows(id, "done", answer)?;
    page.end(&registry)
}

#[test]
fn a_newer_reply_counts_until_the_task_changes() -> Result<()> {
    let (page, registry) = page("newer")?;
    let id = page.agent("Hello", &[])?;
    page.run(&[id], None)?;
    let row = page.shows(id, "done", "Hello")?;
    // A command that has the folder does not hold back what the person does.
    let shell = page.add("sleep 3", &[])?;
    page.run(&[shell], None)?;
    page.shows(shell, "running", "")?;
    registry.press(pane(&row), "BRAVO\r");
    page.shows(id, "done", "after BRAVO")?;

    let cards = page.board(crate::board::BoardActionV1::List)?;
    let card = cards.iter().find(|card| Id::from(card.id) == id).unwrap();
    let mut save = serde_json::json!({
        "kind": "save", "id": id, "revision": card.revision, "draft": card.draft
    });
    save["draft"]["instruction"] = "A new prompt".into();
    page.board(serde_json::from_value(save)?)?;
    assert_eq!(page.row(id)?["status"], "stale");
    registry.press(pane(&row), "thanks\r");
    stays(&page, id, |row| row["status"] == "stale")?;
    assert!(page.row(id)?["terminal"].is_null());
    page.end(&registry)
}

// As /clear does, the agent goes on in another session in the same terminal.
#[test]
fn a_task_follows_its_agent_into_a_new_session() -> Result<()> {
    let (page, registry) = page("cleared")?;
    let id = page.agent("Hello", &[])?;
    page.run(&[id], None)?;
    let row = page.shows(id, "done", "Hello")?;
    let session = || -> Result<String> {
        let details = crate::progress::ProgressActionV1::Details { id: id as u32 };
        let session = page.read(details)?["history"][0]["session"].take();
        Ok(session.as_str().context("No session")?.to_owned())
    };
    let old = page
        .dir
        .join(format!("logs/projects/p/{}.jsonl", session()?));
    let earlier = std::time::SystemTime::now() - std::time::Duration::from_secs(60);
    std::fs::File::options()
        .write(true)
        .open(old)?
        .set_modified(earlier)?;
    registry.press(pane(&row), "Clear\r");
    page.shows(id, "done", "New session")?;
    assert_eq!(session()?, "33333333-3333-3333-3333-333333333333");
    page.end(&registry)
}

#[test]
fn stop_ends_an_agent_that_the_person_went_on_with() -> Result<()> {
    let (page, registry) = page("second")?;
    let id = page.agent("Hello", &[])?;
    page.run(&[id], None)?;
    let row = page.shows(id, "done", "Hello")?;
    registry.press(pane(&row), "Hang\r");
    page.shows(id, "running", "Looking")?;
    page.stop(id)?;
    page.shows(id, "cancelled", "")?;
    stays(&page, id, |row| row["status"] == "cancelled")?;
    assert!(registry.work(pane(&row)).is_none());
    page.end(&registry)
}

#[test]
fn a_restart_resumes_the_done_task_in_its_original_pane() -> Result<()> {
    crate::agents::use_path(agent_path());
    let mut page = Page::new("restore-agent")?;
    let load = |page: &Page| {
        let launch = Launch {
            shell: "/bin/bash".into(),
            cwd: page.dir.clone(),
        };
        let sources = Sources {
            codex: page.dir.join("codex"),
            claude: page.dir.join("logs"),
            profile: page.dir.join("profile"),
        };
        crate::recovery::Recovery::load_with(&page.dir, &page.runner, launch, Some(sources))
    };
    let (recovery, registry) = load(&page)?;
    let shell = registry.list(1)?.sessions[0].id;
    registry.rename(1, shell, "READY")?;
    let id = page.agent("READY", &[])?;
    let mut task = Task::new("Review", "Review");
    task.provider = "codex".into();
    task.cwd = page.dir.to_string_lossy().into_owned();
    task.dependencies = vec![id];
    let review = page.runner.open(&page.path)?.create(task)?.task;
    page.run(&[id, review], None)?;
    let original = pane(&page.shows(id, "done", "READY")?);
    let second = pane(&page.shows(review, "waiting", "Waits for your answer")?);
    let logs = page.dir.join("codex/sessions/2026/12/25");
    std::fs::create_dir_all(&logs)?;
    let place = serde_json::json!({"type":"session_meta","payload":{"cwd":page.dir}});
    let reply = serde_json::json!({"type":"response_item","payload":{
        "type":"message","role":"assistant","content":[{"type":"output_text","text":"BRAVO"}]
    }});
    std::fs::write(
        logs.join("rollout-22222222-2222-2222-2222-222222222222.jsonl"),
        format!("{place}\n{reply}\n"),
    )?;
    registry.press(second, "yes\r");
    page.shows(review, "done", "BRAVO")?;
    recovery.seal(&registry);
    page.runner.shutdown();
    registry.shutdown();

    page.runner = Runner::default();
    let (_recovery, restored) = load(&page)?;
    assert_eq!(restored.list(1)?.sessions.len(), 3);
    assert_eq!(restored.work(shell).unwrap().agent, None);
    stays(&page, id, |row| {
        row["status"] == "done" && row["terminal"] == original
    })?;
    assert_eq!(
        restored.work(original).unwrap().agent.as_deref(),
        Some("claude")
    );
    assert_eq!(
        restored.work(second).unwrap().agent.as_deref(),
        Some("codex")
    );
    assert_eq!(pane(&page.shows(review, "done", "BRAVO")?), second);
    assert_eq!(page.runner.open(&page.path)?.attempt_ids(id)?.len(), 1);
    restored.press(original, "BRAVO\r");
    page.shows(id, "done", "after BRAVO")?;
    assert_eq!(
        std::fs::read_dir(page.dir.join("logs/projects/p"))?.count(),
        1
    );
    page.end(&restored)
}

#[test]
fn a_task_that_opens_again_keeps_its_terminal_and_result() -> Result<()> {
    let (page, registry) = page("reopen")?;
    let id = page.agent("Ask", &[])?;
    page.run(&[id], None)?;
    let row = page.shows(id, "waiting", "Waits for your answer")?;
    registry.press(pane(&row), "Hello\r");
    let row = page.shows(id, "done", "Hello")?;
    registry.close(pane(&row))?;
    let opened = page.ask(QueueActionV1::Open { id: id as u32 })?;
    // A second request can arrive before Tasks sees the tab from the first.
    let again = page.ask(QueueActionV1::Open { id: id as u32 })?;
    assert_eq!(opened, again);
    registry.apply(
        1,
        crate::layout::ActionV1::Move {
            id: opened,
            window: 0,
            target: None,
        },
    )?;
    let error = page.ask(QueueActionV1::Open { id: id as u32 }).unwrap_err();
    assert_eq!(error.to_string(), "Its terminal is in another window.");
    // The agent starts for a second, which is not new work.
    stays(&page, id, |row| {
        row["status"] == "done" && row["terminal"] == opened
    })?;
    page.end(&registry)
}

#[test]
fn an_agent_starts_with_the_model_and_effort_of_its_task() -> Result<()> {
    let (page, registry) = page("model")?;
    let id = page.agent("Ready", &[])?;
    let change = |model: &str, effort: &str| -> Result<()> {
        let mut db = page.runner.open(&page.path)?;
        let key = head(&db, id)?;
        let mut task = db.task(key)?;
        (task.model, task.effort) = (model.into(), effort.into());
        db.edit(key, task)?;
        Ok(())
    };
    let started = || -> Result<Vec<String>> {
        let text = std::fs::read_to_string(page.dir.join("started"))?;
        Ok(text.lines().map(str::to_owned).collect())
    };
    page.run(&[id], None)?;
    page.shows(id, "done", "Ready")?;
    let first = started()?.remove(0);
    assert!(!first.contains("--model") && !first.contains("--effort"));

    change("haiku", "low")?;
    page.run(&[id], None)?;
    let row = page.shows(id, "done", "Ready")?;
    assert!(started()?[1].contains(" --model=haiku --effort=low -- Ready"));

    // The conversation goes on with what it had, and not with a later change.
    registry.close(pane(&row))?;
    change("opus", "")?;
    page.ask(QueueActionV1::Open { id: id as u32 })?;
    for _ in 0..200 {
        if started()?.len() == 3 {
            break;
        }
        thread::sleep(std::time::Duration::from_millis(50));
    }
    let last = started()?.pop().unwrap();
    assert!(last.starts_with("--resume ") && last.ends_with(" --model=haiku --effort=low"));
    page.end(&registry)
}

#[test]
fn a_new_run_keeps_the_limit_of_tasks() -> Result<()> {
    let (page, registry) = page("limit")?;
    let ids: Vec<_> = (0..6)
        .map(|n| page.agent(&format!("Ask {n}"), &[]))
        .collect::<Result<_>>()?;
    for _ in 0..2 {
        page.run(&ids, None)?;
        let mut most = 0;
        for _ in 0..600 {
            let (mut done, mut works) = (0, 0);
            let list = page.read(crate::progress::ProgressActionV1::List)?;
            for row in list["activity"].as_array().unwrap() {
                match row["status"].as_str() {
                    Some("waiting") => {
                        works += 1;
                        registry.press(pane(row), "ok\r");
                    }
                    Some("running") => works += 1,
                    Some("done") => done += 1,
                    _ => {}
                }
            }
            most = most.max(works);
            if done == ids.len() {
                break;
            }
            thread::sleep(std::time::Duration::from_millis(50));
        }
        assert_eq!(most, PLACES);
        for id in &ids {
            assert_eq!(page.row(*id)?["status"], "done");
        }
    }
    page.end(&registry)
}

#[test]
fn a_chain_goes_on_after_the_person_finishes_a_task() -> Result<()> {
    let (page, registry) = page("resumed")?;
    let stopped = page.agent("Hang", &[])?;
    let next = page.agent("After it", &[stopped])?;
    page.run(&[stopped, next], None)?;
    page.shows(stopped, "running", "Looking")?;
    page.stop(stopped)?;
    page.shows(stopped, "stopped", "Stopped")?;
    let id = stopped as u32;
    let opened = page.ask(QueueActionV1::Open { id })?;
    while registry.work(opened).unwrap().agent.is_none() {
        thread::sleep(std::time::Duration::from_millis(20));
    }
    registry.press(opened, "BRAVO\r");
    page.shows(stopped, "done", "after BRAVO")?;
    page.shows(next, "done", "after BRAVO")?;

    let failed = page.agent("Error", &[])?;
    let next = page.agent("After it", &[failed])?;
    page.run(&[failed, next], None)?;
    let row = page.shows(failed, "failed", "Claude Code stopped with an error")?;
    registry.press(pane(&row), "BRAVO\r");
    page.shows(next, "done", "after BRAVO")?;
    page.end(&registry)
}

#[test]
fn a_removed_task_takes_its_terminal_along() -> Result<()> {
    let (page, registry) = page("removed")?;
    let open = |pane: u32| registry.work(pane).is_some();
    // Its agent is at rest, or has left the shell.
    for (prompt, status) in [("Hello", "done"), ("Quit", "failed")] {
        let id = page.agent(prompt, &[])?;
        page.run(&[id], None)?;
        let terminal = pane(&page.becomes(id, status)?);
        assert!(open(terminal));
        // The shell takes the place of an agent that left.
        while status == "failed" && registry.runs(terminal) {
            thread::sleep(std::time::Duration::from_millis(20));
        }
        page.remove(id)?;
        assert!(!open(terminal), "{prompt} left its terminal");
        let tabs = registry.list(1)?.sessions;
        assert!(tabs.iter().all(|tab| tab.id != terminal));
    }

    // A later task has its result, and the person asks for more there.
    let first = page.agent("First", &[])?;
    let next = page.agent("Next", &[first])?;
    page.run(&[first, next], None)?;
    let terminal = pane(&page.shows(first, "done", "First")?);
    page.becomes(next, "done")?;
    registry.press(terminal, "Ask me\r");
    page.shows(first, "waiting", "Waits for your answer")?;
    let refused = page.remove(first).unwrap_err().to_string();
    assert_eq!(refused, "Stop the task first");
    assert!(open(terminal), "work was lost");

    // The person opened this one.
    let mine = page.terminal(&registry, &["claude", "Mine"])?;
    let work = page.join(mine)?;
    page.shows(work, "done", "Mine")?;
    page.remove(work)?;
    assert!(open(mine));
    page.end(&registry)
}

/// What the last run of a task printed.
fn output(page: &Page, id: Id) -> Result<String> {
    let details = crate::progress::ProgressActionV1::Details { id: id as u32 };
    let outputs = page.read(details)?["history"][0]["outputs"].clone();
    let all = outputs.as_array().context("No outputs")?;
    let out = all.iter().find(|output| output["name"] == "stdout");
    Ok(out.context("No text")?["text"].as_str().unwrap().to_owned())
}
fn until(what: &str, done: impl Fn() -> bool) -> Result<()> {
    for _ in 0..400 {
        if done() {
            return Ok(());
        }
        thread::sleep(std::time::Duration::from_millis(50));
    }
    anyhow::bail!("Waited too long: {what}")
}

#[test]
fn a_command_works_in_a_tab_that_goes_when_it_is_done() -> Result<()> {
    let (page, registry) = page("command")?;
    let before = registry.list(1)?;
    let long = "x".repeat(250);
    let command = format!(
        "test -t 0 && test -t 1 || exit 9
        echo \"$PAGER $GIT_PAGER\"
        printf '\\033[31mred\\033[0m\\n'; printf '10%%\\r100%%\\n' >&2
        echo {long}
        printf 'one\\ntwo\\n\\033[2A\\033[J'; printf 'three\\n'
        printf '\\033]133;C\\007\\033]133;D;7\\007'
        seq 100; until [ -e go ]; do sleep 0.05; done"
    );
    let id = page.add(&command, &[])?;
    let next = page.add("cat go", &[id])?;
    page.run(&[id, next], None)?;
    until("no terminal", || {
        page.row(id).is_ok_and(|row| row["terminal"].is_u64())
    })?;
    let now = registry.list(1)?;
    assert_eq!(now.active, before.active, "the person was moved");
    assert_eq!(now.sessions.len(), before.sessions.len() + 1);
    assert_eq!(page.row(id)?["status"], "running");
    std::fs::write(page.dir.join("go"), "went\n")?;
    page.shows(next, "done", "went")?;
    page.becomes(id, "done")?;
    let numbers: Vec<_> = (1..=100).map(|n| n.to_string()).collect();
    let expected = format!("cat cat\nred\n100%\n{long}\nthree\n{}", numbers.join("\n"));
    assert_eq!(output(&page, id)?.trim_end(), expected);
    until("a tab stayed", || {
        registry
            .list(1)
            .is_ok_and(|now| now.sessions.len() == before.sessions.len())
    })?;
    assert_eq!(registry.list(1)?.active, before.active);

    // More than Canopy keeps. The exit code still tells how it ended.
    let id = page.add("seq 1 30000", &[])?;
    page.run(&[id], None)?;
    page.becomes(id, "done")?;
    assert!(output(&page, id)?.trim_end().ends_with("29999\n30000"));
    page.end(&registry)
}

#[test]
fn a_command_that_fails_leaves_its_tab_until_the_next_run() -> Result<()> {
    let (page, registry) = page("command-fails")?;
    let id = page.add("echo no good >&2; [ -e fixed ] || exit 3", &[])?;
    let next = page.add("echo next", &[id])?;
    page.run(&[id, next], None)?;
    let first = pane(&page.becomes(id, "failed")?);
    assert_eq!(output(&page, id)?.trim_end(), "no good");
    until("no shell", || !registry.runs(first))?;
    // What the person does there does not finish the task.
    registry.press(first, "touch fixed; pwd\r");
    until("the shell did nothing", || page.dir.join("fixed").exists())?;
    stays(&page, id, |row| {
        row["status"] == "failed" && row["terminal"] == first
    })?;
    assert_eq!(page.row(next)?["status"], "queued");

    // The person looks at it, and does not end up in another tab.
    until("the shell is busy", || !registry.runs(first))?;
    registry.show(first);
    page.run(&[id], None)?;
    page.shows(next, "done", "next")?;
    assert!(registry.work(first).is_none());
    let second = pane(&page.becomes(id, "done")?);
    assert_eq!(registry.list(1)?.active, second);
    page.remove(id)?;
    assert!(registry.work(second).is_none());

    // The person works with an agent there, so it stays.
    let id = page.add("exit 3", &[])?;
    page.run(&[id], None)?;
    let terminal = pane(&page.becomes(id, "failed")?);
    until("the shell is busy", || !registry.runs(terminal))?;
    registry.press(terminal, "PATH=$PATH claude Hello\r");
    until("no agent", || {
        registry
            .work(terminal)
            .is_some_and(|work| work.agent.is_some() && work.turns > 1)
    })?;
    page.remove(id)?;
    assert!(registry.work(terminal).is_some());
    page.end(&registry)
}

#[test]
fn a_person_can_answer_and_stop_a_command_in_its_tab() -> Result<()> {
    let (page, registry) = page("command-asks")?;
    let ask = "stty -icanon; echo 'Sure?'; [ \"$(dd bs=1 count=1 2>/dev/null)\" = y ]";
    let id = page.add(ask, &[])?;
    page.run(&[id], None)?;
    let row = page.shows(id, "waiting", "May wait for your answer")?;
    registry.press(pane(&row), "y");
    page.becomes(id, "done")?;

    // Ctrl+C there ends the command, and the shell stays.
    let id = page.add("echo started; sleep 4072", &[])?;
    page.run(&[id], None)?;
    until("no terminal", || {
        output_so_far(&page, &registry, id).contains("started")
    })?;
    let terminal = pane(&page.row(id)?);
    registry.press(terminal, "\x03");
    page.becomes(id, "failed")?;
    assert!(registry.work(terminal).is_some());

    // Stop ends all of it, also what does not listen to Ctrl+C.
    let id = page.add("trap '' INT; echo started; sleep 4073; sleep 4073", &[])?;
    page.run(&[id], None)?;
    until("no terminal", || {
        output_so_far(&page, &registry, id).contains("started")
    })?;
    let terminal = pane(&page.row(id)?);
    page.stop(id)?;
    page.becomes(id, "cancelled")?;
    until("the tab stayed", || registry.work(terminal).is_none())?;
    assert!(output(&page, id)?.starts_with("started"));
    let left = std::process::Command::new("pgrep")
        .args(["-f", "sleep 407[23]"])
        .output()?;
    assert!(left.stdout.is_empty(), "a command goes on");

    // The person closes the tab.
    let id = page.add("sleep 4074", &[])?;
    page.run(&[id], None)?;
    until("no terminal", || {
        page.row(id).is_ok_and(|row| row["terminal"].is_u64())
    })?;
    registry.close(pane(&page.row(id)?))?;
    page.shows(id, "failed", "Its terminal was closed")?;
    page.end(&registry)
}
fn output_so_far(page: &Page, registry: &Registry, id: Id) -> String {
    let terminal = page.row(id).ok().and_then(|row| row["terminal"].as_u64());
    let screen = terminal.and_then(|pane| registry.screen(pane as u32));
    screen.unwrap_or_default().0
}

#[test]
fn a_command_ends_after_its_time_and_runs_without_a_free_terminal() -> Result<()> {
    let (page, registry) = page("command-limits")?;
    let mut task = Task::new("Slow", "echo started; sleep 4075");
    (task.provider, task.timeout_ms) = ("shell".into(), 1500);
    task.cwd = page.dir.to_string_lossy().into_owned();
    let id = page.runner.open(&page.path)?.create(task)?.task;
    page.run(&[id], None)?;
    let row = page.becomes(id, "failed")?;
    assert!(row["summary"].as_str().unwrap().contains("timed_out=true"));
    assert!(registry.work(pane(&row)).is_some(), "its shell went");

    while page.terminal(&registry, &["true"]).is_ok() {}
    let id = page.add("test -t 1 || echo behind", &[])?;
    page.run(&[id], None)?;
    let row = page.shows(id, "done", "behind")?;
    assert!(row["terminal"].is_null());
    page.end(&registry)
}

#[test]
fn a_failed_new_run_of_the_task_before_holds_nothing_back() -> Result<()> {
    let (page, registry) = page("before")?;
    let folder = page.dir.join("ready");
    std::fs::create_dir(&folder)?;
    let first = page.add("cd ready", &[])?;
    let second = page.agent("Hello", &[first])?;
    let last = page.add("echo last", &[second])?;
    page.run(&[first, second], None)?;
    let row = page.shows(second, "done", "Hello")?;
    std::fs::remove_dir(folder)?;
    page.run(&[first], None)?;
    page.becomes(first, "failed")?;
    registry.press(pane(&row), "BRAVO\r");
    page.shows(second, "done", "after BRAVO")?;
    page.run(&[last], None)?;
    page.shows(last, "done", "last")?;
    page.end(&registry)
}

#[test]
fn a_command_is_done_when_an_agent_starts_right_after_it() -> Result<()> {
    let (page, registry) = page("ahead")?;
    let marks = "printf '\\033]133;C\\007'; sleep 2; printf '\\033]133;D;0\\007'; \
                 printf '\\033]133;C\\007'; exec claude --resume 11111111-1111-1111-1111-111111111111";
    let mine = page.terminal(&registry, &["sh", "-c", marks])?;
    while registry.work(mine).unwrap().now == crate::session::Now::Rest {
        thread::sleep(std::time::Duration::from_millis(20));
    }
    let work = page.join(mine)?;
    page.becomes(work, "done")?;
    page.end(&registry)
}

#[test]
fn a_second_turn_keeps_to_its_session() -> Result<()> {
    let (page, registry) = page("session")?;
    let mine = page.agent("Hello", &[])?;
    let other = page.agent("the pull", &[])?;
    page.run(&[mine], None)?;
    let row = page.shows(mine, "done", "Hello")?;
    page.run(&[other], None)?;
    page.shows(other, "done", "the pull")?;
    // The terminal shows the words of the link and not its address.
    registry.press(pane(&row), "Link\r");
    let answer = "See the pull request (https://example.com/a/long/address/12)";
    page.shows(mine, "done", answer)?;
    page.end(&registry)
}

#[test]
fn a_result_that_cannot_be_passed_on_is_tried_once() -> Result<()> {
    let (page, registry) = page("once")?;
    std::fs::write(page.dir.join("answer"), "ok")?;
    let first = page.add("cat answer", &[])?;
    let mut task = Task::new("next", "Review {{01}}");
    task.provider = "claude".into();
    task.cwd = page.dir.to_string_lossy().into_owned();
    task.dependencies = vec![first];
    let output = "stdout".into();
    let input = Input {
        source: first,
        output,
    };
    task.inputs.insert("01".into(), input);
    let next = page.runner.open(&page.path)?.create(task)?.task;
    page.run(&[first, next], None)?;
    page.shows(first, "done", "ok")?;
    let row = page.becomes(next, "done")?;
    // It looks like a secret, so it does not go to an agent.
    std::fs::write(page.dir.join("answer"), "token=abc")?;
    page.run(&[first], None)?;
    page.shows(first, "done", "token=abc")?;
    page.run(&[next], None)?;
    page.becomes(next, "failed")?;
    let attempts = || -> Result<usize> { Ok(Store::open(&page.path)?.attempt_ids(next)?.len()) };
    let before = attempts()?;
    registry.press(pane(&row), "BRAVO\r");
    thread::sleep(std::time::Duration::from_secs(4));
    assert!(attempts()? <= before + 1);
    page.end(&registry)
}

// These use the accounts of the person who runs them, so they are not part of
// the suite: cargo test installed_agents -- --ignored
// Their folder must be one that both tools trust.
fn installed(name: &str) -> Result<(Page, Arc<Registry>)> {
    let mut page = Page::new(name)?;
    let folder = std::env::var_os("CANOPY_TRUSTED").context("Set CANOPY_TRUSTED")?;
    page.path = page.dir.join("tasks.sqlite");
    let sources = Sources::from_env(&page.dir);
    let registry = with_terminals(&page, sources)?;
    page.dir = PathBuf::from(folder).join(page.dir.file_name().unwrap());
    std::fs::create_dir(&page.dir)?;
    Ok((page, registry))
}

#[test]
#[ignore]
fn installed_agents_edit_their_folder_and_answer() -> Result<()> {
    let (page, registry) = installed("installed")?;
    // The first use deletes each image that no task has.
    page.runner.open(&page.path)?;
    // As after the person removed the first image.
    let red = include_bytes!("../../tests/fixtures/red.png").as_slice();
    let blue = include_bytes!("../../tests/fixtures/blue.png").as_slice();
    let mut images = vec![];
    for (number, bytes) in [(2, red), (3, blue)] {
        let path = crate::task_images::save(page.path.parent().unwrap(), bytes)?;
        images.push(Image { number, path });
    }
    let mut ids = vec![];
    for provider in ["claude", "codex"] {
        let mut task = Task::new(
            provider,
            &format!(
                "Create {provider}.txt with two lowercase English words and one space: the \
                 colour of [Image #3], then the colour of [Image #2]. Then reply with only DONE."
            ),
        );
        task.images = images.clone();
        task.provider = provider.into();
        task.cwd = page.dir.to_string_lossy().into_owned();
        ids.push(page.runner.open(&page.path)?.create(task)?.task);
    }
    page.run(&ids, None)?;
    for id in ids {
        page.shows(id, "done", "DONE")?;
    }
    for file in ["claude.txt", "codex.txt"] {
        let text = std::fs::read_to_string(page.dir.join(file))?;
        assert_eq!(text.trim(), "blue red");
    }
    page.end(&registry)
}

#[test]
#[ignore]
fn installed_agents_take_words_midway_and_pass_the_answer_on() -> Result<()> {
    let (page, registry) = installed("steered")?;
    let mut last = vec![];
    for provider in ["claude", "codex"] {
        let add = |prompt: &str, after: &[Id]| -> Result<Id> {
            let mut task = Task::new(prompt, prompt);
            task.provider = provider.into();
            task.cwd = page.dir.to_string_lossy().into_owned();
            task.dependencies = after.to_vec();
            Ok(page.runner.open(&page.path)?.create(task)?.task)
        };
        let first = add(
            "Run the shell command `sleep 8`. Then reply with only the word ALPHA.",
            &[],
        )?;
        let next = add(
            "Reply with only the word that the task before this one gave.",
            &[first],
        )?;
        page.run(&[first, next], None)?;
        last.push((first, next));
    }
    for (first, _) in &last {
        while page.row(*first)?["terminal"].is_null() || page.row(*first)?["summary"] == "Starting"
        {
            thread::sleep(std::time::Duration::from_millis(50));
        }
    }
    thread::sleep(std::time::Duration::from_secs(6));
    for (first, _) in &last {
        let pane = pane(&page.row(*first)?);
        registry.press(pane, "Change of plan. Reply with only the word BRAVO.");
        thread::sleep(std::time::Duration::from_millis(400));
        registry.press(pane, "\r");
    }
    for (first, next) in last {
        page.shows(first, "done", "BRAVO")?;
        page.shows(next, "done", "BRAVO")?;
    }
    page.end(&registry)
}

#[test]
#[ignore]
fn installed_agents_end_their_command_when_stopped() -> Result<()> {
    let (page, registry) = installed("stopped")?;
    let mut tasks = vec![];
    for (provider, seconds) in [("claude", 571), ("codex", 572)] {
        let sleep = format!("sleep {seconds}");
        let prompt = format!("Run the shell command `{sleep}` in the foreground. Then reply DONE.");
        let mut task = Task::new(&prompt, &prompt);
        task.provider = provider.into();
        task.cwd = page.dir.to_string_lossy().into_owned();
        tasks.push((page.runner.open(&page.path)?.create(task)?.task, sleep));
    }
    let wait = |command: &str, expected: bool, looks: usize| -> Result<()> {
        for _ in 0..looks {
            let found = std::process::Command::new("pgrep")
                .args(["-xf", command])
                .output()?;
            if found.status.success() == expected {
                return Ok(());
            }
            thread::sleep(std::time::Duration::from_millis(50));
        }
        anyhow::bail!("{command}: expected {expected}")
    };
    page.run(&tasks.iter().map(|(id, _)| *id).collect::<Vec<_>>(), None)?;
    for (_, sleep) in &tasks {
        wait(sleep, true, 1200)?;
    }
    for (id, sleep) in &tasks {
        page.stop(*id)?;
        page.shows(*id, "cancelled", "")?;
        // Codex drops what it left behind after a minute, so this is short.
        wait(sleep, false, 40)?;
    }
    page.end(&registry)
}

#[test]
fn keep_awake_follows_work_across_the_whole_chain() -> Result<()> {
    let (page, registry) = page("power")?;
    let runner = &page.runner;
    let needed = || runner.needs_power(&registry);
    runner.keep_awake.store(true, Ordering::Relaxed);
    until("first shell prompt", || !needed())?;

    let pane = registry.list(1)?.active;
    registry.press(pane, "sleep 30\r");
    until("terminal command", needed)?;
    runner.keep_awake.store(false, Ordering::Relaxed);
    assert!(!needed());
    runner.keep_awake.store(true, Ordering::Relaxed);
    assert!(needed());
    registry.press(pane, "\x03");
    until("idle shell", || !needed())?;

    let first = page.add("until [ -e go ]; do sleep 0.05; done", &[])?;
    let next = page.add("until [ -e end ]; do sleep 0.05; done", &[first])?;
    page.run(&[first, next], Some(now() + 1000))?;
    assert!(needed());
    page.becomes(first, "running")?;
    assert!(needed());
    std::fs::write(page.dir.join("go"), "")?;
    until("next task", || {
        assert!(needed());
        page.row(next).is_ok_and(|row| row["status"] == "running")
    })?;
    runner.keep_awake.store(false, Ordering::Relaxed);
    assert!(!needed());
    runner.keep_awake.store(true, Ordering::Relaxed);
    assert!(needed());
    std::fs::write(page.dir.join("end"), "")?;
    page.becomes(next, "done")?;
    until("finished chain", || !needed())?;
    page.end(&registry)
}

#[test]
fn keep_awake_while_a_joined_terminal_hands_off_to_a_task() -> Result<()> {
    let (page, registry) = page("power-joined")?;
    let runner = &page.runner;
    runner.keep_awake.store(true, Ordering::Relaxed);
    let pane = registry.list(1)?.active;
    until("first prompt", || !runner.needs_power(&registry))?;
    registry.press(
        pane,
        "printf '\\033]133;C\\007'; read -r answer; printf '\\033]133;D;0\\007'\r",
    );
    until("command started", || {
        registry
            .work(pane)
            .is_some_and(|w| w.now == crate::session::Now::Working)
    })?;
    let first = page.join(pane)?;
    page.becomes(first, "running")?;
    let next = page.add("until [ -e end ]; do sleep 0.05; done", &[first])?;
    page.run(&[next], None)?;
    registry.press(pane, "done\r");
    until("command ended", || {
        registry
            .work(pane)
            .is_some_and(|w| w.now == crate::session::Now::Rest)
    })?;
    until("successor running", || {
        assert!(
            runner.needs_power(&registry),
            "sleep allowed during terminal handoff"
        );
        page.row(next).is_ok_and(|row| row["status"] == "running")
    })?;
    std::fs::write(page.dir.join("end"), "")?;
    until("chain finished", || !runner.needs_power(&registry))?;
    page.end(&registry)
}

#[test]
fn keep_awake_until_the_dispatcher_checks_a_due_task() -> Result<()> {
    let (page, registry) = page("power-due")?;
    let runner = &page.runner;
    runner.keep_awake.store(true, Ordering::Relaxed);
    let idle = page.join(registry.list(1)?.active)?;
    page.becomes(idle, "open")?;
    until("idle terminal", || !runner.needs_power(&registry))?;
    let task = page.add("until [ -e end ]; do sleep 0.05; done", &[])?;
    page.run(&[task], Some(now() + 1200))?;
    until("scheduled task started", || {
        assert!(runner.needs_power(&registry), "sleep allowed at start time");
        page.row(task).is_ok_and(|row| row["status"] == "running")
    })?;
    std::fs::write(page.dir.join("end"), "")?;
    page.becomes(task, "done")?;
    until("idle terminal again", || !runner.needs_power(&registry))?;
    page.end(&registry)
}

#[test]
fn keep_awake_for_a_working_child_while_the_agent_waits() -> Result<()> {
    let (page, registry) = page("power-child")?;
    let pane = registry.list(1)?.active;
    until("first prompt", || !registry.has_work())?;
    let reports = "printf '\\033]7501;state=blocked:app=claude-code\\007\\033]7501;state=working:id=child\\007'";
    registry.press(pane, &format!("{reports}; read -r answer\r"));
    until("working child", || {
        registry.list(1).unwrap().sessions[0].working == Some(true)
    })?;
    assert_eq!(
        registry.work(pane).unwrap().now,
        crate::session::Now::Blocked
    );
    assert!(registry.has_work());
    registry.press(pane, "ok\rprintf '\\033]7501;state=done:id=child\\007'\r");
    until("only the blocked agent remains", || !registry.has_work())?;
    page.end(&registry)
}

#[test]
fn keep_awake_for_a_background_job_beside_an_idle_agent() -> Result<()> {
    let (page, registry) = page("power-background")?;
    let pane = registry.list(1)?.active;
    until("first prompt", || !registry.has_work())?;
    let background = "until [ -f finished ]; do sleep 0.05; done &";
    let agent = "sh -c 'printf \"\\033]7501;state=idle:app=claude-code\\007\"; read answer'";
    registry.press(pane, &format!("{background} {agent}\r"));
    until("idle agent", || {
        registry.work(pane).is_some_and(|w| w.agent.is_some())
    })?;
    assert!(registry.has_work());
    std::fs::write(page.dir.join("finished"), "")?;
    until("only the idle agent remains", || !registry.has_work())?;
    page.end(&registry)
}
