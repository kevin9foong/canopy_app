use crate::board::DraftV1;
use crate::queue::{now, Runner};
use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use ts_rs::TS;

#[derive(Deserialize, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct BackupV1 {
    token: String,
    id: Option<u32>,
    revision: Option<u32>,
    draft: DraftV1,
}
#[derive(Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[serde(deny_unknown_fields)]
pub enum ControlActionV1 {
    List,
    /// The person checked that an attempt from before a restart is over.
    Confirm {
        attempt: u32,
    },
    /// The person finished the work, or accepts the result as it is.
    Accept {
        task: u32,
    },
    Claim {
        token: String,
    },
    Backup {
        data: Box<BackupV1>,
    },
    Remove {
        token: String,
    },
}
#[derive(Serialize, TS)]
pub struct ControlV1 {
    backups: Vec<BackupV1>,
}
impl Runner {
    pub fn control(&self, path: PathBuf, action: ControlActionV1, owner: u32) -> Result<ControlV1> {
        use ControlActionV1::*;
        let mut db = self.open(&path)?;
        let mut backups = vec![];
        match action {
            Accept { task } => self.accept(&path, task.into())?,
            Confirm { attempt } => {
                let attempt = i64::from(attempt);
                let run = db.attempt(attempt)?.run;
                ensure!(!self.now(&db).runs.contains(&run), "The task still runs");
                db.confirm_interrupted(attempt, now())?;
            }
            List => {
                let owners = self.owners.lock().unwrap();
                for raw in db.backups()? {
                    let data: BackupV1 = serde_json::from_str(&raw)?;
                    if !owners.contains_key(&data.token) {
                        backups.push(data)
                    }
                }
            }
            Claim { ref token } => {
                let mut owners = self.owners.lock().unwrap();
                ensure!(
                    !owners.contains_key(token) && db.has_backup(token)?,
                    "Draft already open or removed"
                );
                owners.insert(token.clone(), owner);
            }
            Backup { data } => {
                let mut owners = self.owners.lock().unwrap();
                ensure!(
                    owners.get(&data.token).is_none_or(|v| *v == owner),
                    "Draft is open elsewhere"
                );
                db.backup(&data.token, Some(&serde_json::to_string(&data)?), now())?;
                owners.insert(data.token, owner);
            }
            Remove { token } => {
                let mut owners = self.owners.lock().unwrap();
                ensure!(
                    owners.get(&token).is_none_or(|v| *v == owner),
                    "Draft is open elsewhere"
                );
                db.backup(&token, None, now())?;
                owners.remove(&token);
            }
        }
        Ok(ControlV1 { backups })
    }
}
#[test]
fn control_bindings_match() {
    let mut source =
        "// Generated from src/run_control.rs\nimport type { DraftV1 } from './board-api';\n"
            .to_string();
    for decl in [BackupV1::decl(), ControlActionV1::decl(), ControlV1::decl()] {
        source.push_str(&format!("export {decl}\n"));
    }
    if std::env::var_os("UPDATE_BINDINGS").is_some() {
        std::fs::write("src/control-api.ts", &source).unwrap();
    }
    assert_eq!(
        std::fs::read_to_string("src/control-api.ts")
            .unwrap()
            .replace("\r\n", "\n"),
        source
    );
}

#[test]
fn exclusive_draft_claims_and_control_versioning() -> Result<()> {
    let dir = std::env::temp_dir().join(format!("canopy-drafts-{}-{}", std::process::id(), now()));
    std::fs::create_dir(&dir)?;
    let path = dir.join("tasks.sqlite");
    let runner = Runner::default();
    use ControlActionV1::*;
    let token = "sample".to_owned();
    let draft = DraftV1::try_from(canopy_scheduler::Task::new("A", "typing"))?;
    let data = Box::new(BackupV1 {
        token: token.clone(),
        id: None,
        revision: None,
        draft,
    });
    runner.control(path.clone(), Backup { data }, 1)?;
    assert!(runner.control(path.clone(), List, 2)?.backups.is_empty());
    assert!(runner
        .control(
            path.clone(),
            Remove {
                token: token.clone()
            },
            2
        )
        .is_err());
    drop(runner);
    let runner = Runner::default();
    let list = runner.control(path.clone(), List, 2)?;
    assert_eq!(list.backups[0].draft.instruction, "typing");
    runner.control(
        path.clone(),
        Claim {
            token: token.clone(),
        },
        2,
    )?;
    assert!(runner
        .control(
            path.clone(),
            Claim {
                token: token.clone()
            },
            3
        )
        .is_err());
    runner.control(path.clone(), Remove { token }, 2)?;
    assert!(runner.control(path, List, 2)?.backups.is_empty());
    std::fs::remove_dir_all(dir)?;
    Ok(())
}
