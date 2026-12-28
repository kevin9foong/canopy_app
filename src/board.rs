use anyhow::{ensure, Result};
use canopy_scheduler::{Id, Image, Input, Key, Store, Target, Task};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use ts_rs::TS;

#[derive(Serialize, Deserialize, TS, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct InputV1 {
    pub name: String,
    pub source: u32,
    pub output: String,
}

#[derive(Serialize, Deserialize, TS, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct ImageV1 {
    /// The number in the marker of the image, such as `[Image #1]`.
    pub number: u32,
    pub path: String,
}

#[derive(Serialize, Deserialize, TS, Debug, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DraftV1 {
    pub title: String,
    pub instruction: String,
    #[serde(default)]
    #[ts(as = "Option<_>", optional)]
    pub images: Vec<ImageV1>,
    pub project: String,
    pub cwd: String,
    pub provider: String,
    pub mode: String,
    pub session: String,
    pub dependencies: Vec<u32>,
    pub inputs: Vec<InputV1>,
    pub workspace: Option<u32>,
    pub checks: Vec<String>,
    pub retries: u8,
    pub timeout_seconds: u32,
}

#[derive(Serialize, TS, Debug)]
pub struct CardV1 {
    pub id: u32,
    pub revision: u32,
    pub draft: DraftV1,
}

#[derive(Deserialize, TS, Debug)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum BoardActionV1 {
    List,
    Save {
        id: Option<u32>,
        revision: Option<u32>,
        draft: Box<DraftV1>,
    },
    Remove {
        id: u32,
    },
    /// Bring a removed task back in its place, as a new task.
    Restore {
        id: u32,
        draft: Box<DraftV1>,
    },
}

/// Something that can come next in the prompt of a task.
#[cfg(any(test, target_os = "macos"))]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(test, derive(TS))]
pub struct SuggestionV1 {
    /// What replaces the word.
    pub text: String,
    pub detail: String,
}

#[cfg(any(test, target_os = "macos"))]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Debug, Default, PartialEq, Serialize)]
#[cfg_attr(test, derive(TS))]
pub struct SuggestionsV1 {
    /// The end of the text that a suggestion replaces.
    pub word: String,
    pub items: Vec<SuggestionV1>,
}

impl From<ImageV1> for Image {
    fn from(ImageV1 { number, path }: ImageV1) -> Self {
        Self { number, path }
    }
}
impl From<Image> for ImageV1 {
    fn from(Image { number, path }: Image) -> Self {
        Self { number, path }
    }
}

impl TryFrom<DraftV1> for Task {
    type Error = anyhow::Error;
    fn try_from(d: DraftV1) -> Result<Self> {
        ensure!(
            matches!(d.provider.as_str(), "shell" | "codex" | "claude"),
            "Unsupported provider"
        );
        ensure!(
            d.instruction.len() <= 1024 * 1024
                && d.title.len() <= 1024
                && !d.instruction.contains('\0'),
            "Invalid draft size or content"
        );
        ensure!(d.images.len() <= 20, "A task takes up to 20 images");
        let target = match d.mode.as_str() {
            "new" if d.session.is_empty() => Target::New,
            "existing" => Target::Existing(d.session),
            "resume" => Target::Resume(d.session),
            "continue" => Target::Continue(d.session.parse::<u32>()?.into()),
            _ => anyhow::bail!("Invalid session policy"),
        };
        let mut inputs = BTreeMap::new();
        for input in d.inputs {
            ensure!(
                inputs
                    .insert(
                        input.name,
                        Input {
                            source: input.source.into(),
                            output: input.output
                        }
                    )
                    .is_none(),
                "Duplicate input name"
            );
        }
        let task = Task {
            title: d.title,
            instruction: d.instruction,
            images: d.images.into_iter().map(Into::into).collect(),
            project: d.project,
            cwd: crate::files::typed_folder(&d.cwd, std::env::home_dir().as_deref())
                .into_os_string()
                .into_string()
                .map_err(|_| anyhow::anyhow!("Invalid folder path"))?,
            provider: d.provider,
            target,
            dependencies: d.dependencies.into_iter().map(i64::from).collect(),
            inputs,
            workspace: d.workspace.map(i64::from),
            checks: d.checks,
            retries: d.retries,
            timeout_ms: u64::from(d.timeout_seconds) * 1000,
        };
        task.validate()?;
        Ok(task)
    }
}

impl TryFrom<Task> for DraftV1 {
    type Error = anyhow::Error;
    fn try_from(t: Task) -> Result<Self> {
        let (mode, session) = match t.target {
            Target::New => ("new", String::new()),
            Target::Existing(s) => ("existing", s),
            Target::Resume(s) => ("resume", s),
            Target::Continue(id) => ("continue", id.to_string()),
        };
        let inputs = t
            .inputs
            .into_iter()
            .map(|(name, i)| {
                Ok(InputV1 {
                    name,
                    source: i.source.try_into()?,
                    output: i.output,
                })
            })
            .collect::<Result<Vec<_>>>()?;
        Ok(Self {
            title: t.title,
            instruction: t.instruction,
            images: t.images.into_iter().map(Into::into).collect(),
            project: t.project,
            cwd: t.cwd,
            provider: t.provider,
            mode: mode.into(),
            session,
            dependencies: t
                .dependencies
                .into_iter()
                .map(u32::try_from)
                .collect::<Result<_, _>>()?,
            inputs,
            workspace: t.workspace.map(u32::try_from).transpose()?,
            checks: t.checks,
            retries: t.retries,
            timeout_seconds: t.timeout_ms.div_ceil(1000).try_into()?,
        })
    }
}

/// True when `task` would run before itself, through the tasks before it.
fn loops(store: &Store, task: Id, sources: BTreeSet<Id>) -> Result<bool> {
    let before: BTreeMap<_, _> = store
        .board_tasks()?
        .into_iter()
        .map(|(key, body)| (key.task, body.prerequisites()))
        .collect();
    let mut seen = BTreeSet::new();
    let mut next: Vec<_> = sources.into_iter().collect();
    while let Some(id) = next.pop() {
        if id == task {
            return Ok(true);
        }
        if seen.insert(id) {
            next.extend(before.get(&id).into_iter().flatten());
        }
    }
    Ok(false)
}

pub fn apply(store: &mut Store, action: BoardActionV1) -> Result<Vec<CardV1>> {
    if let BoardActionV1::Remove { id } = action {
        store.remove(id.into())?;
        return cards(store);
    }
    if let BoardActionV1::Restore { id, draft } = action {
        ensure!(
            !store.board()?.iter().any(|key| key.task == Id::from(id)),
            "This task is still here"
        );
        let key = store.create(Task::try_from(*draft)?)?;
        store.take_place(key.task, id.into())?;
        return cards(store);
    }
    if let BoardActionV1::Save {
        id,
        revision,
        draft,
    } = action
    {
        let task = Task::try_from(*draft)?;
        let prerequisites = task.prerequisites();
        if !prerequisites.is_empty() {
            let existing = store.board()?;
            for &source in &prerequisites {
                ensure!(
                    existing.iter().any(|key| key.task == source),
                    "Missing prerequisite #{source}"
                );
            }
        }
        match (id, revision) {
            (None, None) => {
                store.create(task)?;
            }
            (Some(task_id), Some(rev)) => {
                ensure!(
                    !prerequisites.contains(&i64::from(task_id)),
                    "A task cannot run after itself"
                );
                ensure!(
                    !loops(store, task_id.into(), prerequisites)?,
                    "These tasks would wait for each other"
                );
                let key = Key {
                    task: task_id.into(),
                    revision: rev.into(),
                };
                if let Err(err) = store.edit(key, task) {
                    if !store.board()?.contains(&key) {
                        anyhow::bail!("Draft changed in another window. Cancel and reopen the board to reload.");
                    }
                    return Err(err.context("Could not update draft"));
                }
            }
            _ => anyhow::bail!("Missing task or revision"),
        }
    }
    cards(store)
}

fn cards(store: &Store) -> Result<Vec<CardV1>> {
    let tasks = store.board_tasks()?;
    let here: BTreeSet<_> = tasks.iter().map(|(key, _)| key.task).collect();
    tasks
        .into_iter()
        .map(|(key, mut task)| {
            // A task that used the result of a removed task keeps it.
            task.dependencies.retain(|id| here.contains(id));
            Ok(CardV1 {
                id: key.task.try_into()?,
                revision: key.revision.try_into()?,
                draft: task.try_into()?,
            })
        })
        .collect()
}
#[test]
fn board_bindings_match() {
    let mut source = "// Generated from src/board.rs\n".to_string();
    for decl in [
        InputV1::decl(),
        ImageV1::decl(),
        DraftV1::decl(),
        CardV1::decl(),
        BoardActionV1::decl(),
        SuggestionV1::decl(),
        SuggestionsV1::decl(),
    ] {
        source.push_str(&format!("export {decl}\n"));
    }
    if std::env::var_os("UPDATE_BINDINGS").is_some() {
        std::fs::write("src/board-api.ts", &source).unwrap();
    }
    assert_eq!(
        std::fs::read_to_string("src/board-api.ts")
            .unwrap()
            .replace("\r\n", "\n"),
        source
    );
}

#[test]
fn only_save_drafts_and_reject_stale_editor() -> Result<()> {
    let mut db = Store::open(":memory:")?;
    let draft = DraftV1::try_from(Task::new("First", "  /goal\r\n$skill 雪\n"))?;
    let save = |id, revision| BoardActionV1::Save {
        id,
        revision,
        draft: Box::new(draft.clone()),
    };
    let mut invalid = draft.clone();
    invalid.mode = "continue".into();
    invalid.session = "1".into();
    assert!(apply(
        &mut db,
        BoardActionV1::Save {
            id: None,
            revision: None,
            draft: Box::new(invalid)
        }
    )
    .is_err());
    let cards = apply(&mut db, save(None, None))?;
    assert_eq!(cards[0].draft.instruction, draft.instruction);
    apply(&mut db, save(Some(1), Some(1)))?;
    assert!(apply(&mut db, save(Some(1), Some(1))).is_err());
    assert!(db.selection(1).is_err());
    assert!(db.pending()?.is_empty());
    for kind in ["start", "claim", "send", "quit"] {
        assert!(serde_json::from_value::<BoardActionV1>(serde_json::json!({"kind":kind})).is_err());
    }
    Ok(())
}

#[test]
fn a_task_in_the_home_folder_is_saved_with_its_full_path() -> Result<()> {
    let mut draft = DraftV1::try_from(Task::new("First", "ls"))?;
    draft.cwd = "~".into();
    let home = std::env::home_dir().unwrap();
    assert_eq!(std::path::Path::new(&Task::try_from(draft)?.cwd), home);
    Ok(())
}

#[test]
fn tasks_cannot_wait_for_each_other_and_a_removed_one_leaves() -> Result<()> {
    let mut db = Store::open(":memory:")?;
    let first = db.create(Task::new("First", "a"))?;
    let mut task = Task::new("Second", "b");
    task.dependencies = vec![first.task];
    db.create(task.clone())?;
    task.dependencies = vec![2];
    let save = |task: Task| -> Result<_> {
        Ok(BoardActionV1::Save {
            id: Some(1),
            revision: Some(1),
            draft: Box::new(task.try_into()?),
        })
    };
    let refused = apply(&mut db, save(task)?).unwrap_err().to_string();
    assert_eq!(refused, "These tasks would wait for each other");
    let left = apply(&mut db, BoardActionV1::Remove { id: 1 })?;
    assert_eq!(left.len(), 1);
    assert!(left[0].draft.dependencies.is_empty());
    // The person changes their mind. The task is first again.
    let draft: DraftV1 = Task::new("First", "a").try_into()?;
    let restore = |id| BoardActionV1::Restore {
        id,
        draft: Box::new(draft.clone()),
    };
    let back = apply(&mut db, restore(1))?;
    let titles: Vec<_> = back.iter().map(|card| &card.draft.title[..]).collect();
    assert_eq!(titles, ["First", "Second"]);
    assert!(apply(&mut db, restore(2)).is_err());
    assert_eq!(cards(&db)?.len(), 2);
    // Two that went one after the other come back in their places too.
    apply(&mut db, BoardActionV1::Remove { id: 3 })?;
    apply(&mut db, BoardActionV1::Remove { id: 2 })?;
    db.create(Task::new("Third", "c"))?;
    apply(&mut db, restore(2))?;
    let back = apply(&mut db, restore(3))?;
    let ids: Vec<_> = back.iter().map(|card| card.id).collect();
    assert_eq!(ids, [6, 5, 4]);
    Ok(())
}
