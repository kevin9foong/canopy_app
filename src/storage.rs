//! Profile metadata only. The profile owner serializes saves and recovery.
use crate::{
    layout::Tree,
    projects::{BindingV1, ProjectV1},
};
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};

const FILE: &str = "workspace.json";
const MAX_BYTES: usize = 4 * 1024 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Saved {
    pub version: u32,
    pub focused: u32,
    pub windows: Vec<SavedWindow>,
    pub projects: Vec<ProjectV1>,
    pub bindings: Vec<BindingV1>,
    /// The folder of each pane whose shell could tell it at the last save.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub folders: Vec<SavedFolder>,
    /// The name that a person gave to the tab of each pane.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub names: Vec<SavedName>,
    /// The pane that a split tab out of view used last, for each such tab
    /// where it is not the first pane.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub used: Vec<u32>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SavedName {
    pub id: u32,
    pub name: String,
}

/// The longest name of a tab, in characters.
pub const NAME_LIMIT: usize = 60;

/// A name as a tab shows it: one line with no space around it.
pub fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.trim() == name
        && name.chars().count() <= NAME_LIMIT
        && !name.chars().any(char::is_control)
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SavedFolder {
    pub id: u32,
    pub cwd: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SavedWindow {
    pub id: u32,
    pub active: u32,
    pub groups: Vec<Tree>,
    pub bounds: Option<Bounds>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Bounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

pub fn valid_folder(raw: &str) -> bool {
    use std::path::Component;
    let path = Path::new(raw);
    #[cfg(windows)]
    if !matches!(
        path.components().next(),
        Some(Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::Disk(_))
    ) || raw[2..].contains([':', '*', '?', '"', '<', '>', '|'])
    {
        return false;
    }
    raw.len() <= 32_767
        && !raw.contains(char::is_control)
        && path.is_absolute()
        && !path.components().any(|c| c == Component::ParentDir)
}

type Repository = (u32, u32);

fn check_group(
    tree: &Tree,
    panes: &mut HashMap<u32, u32>,
    window: u32,
    bindings: &HashMap<u32, Repository>,
) -> Result<Option<Repository>> {
    match tree {
        Tree::Leaf(id) => {
            ensure!(
                *id != 0
                    && *id < u32::MAX
                    && panes.len() < 32
                    && panes.insert(*id, window).is_none()
            );
            Ok(bindings.get(id).copied())
        }
        Tree::Branch {
            axis,
            ratio,
            first,
            second,
        } => {
            ensure!(matches!(axis.as_str(), "x" | "y") && *ratio > 0. && *ratio < 1.);
            let repo = check_group(first, panes, window, bindings)?;
            ensure!(check_group(second, panes, window, bindings)? == repo);
            Ok(repo)
        }
    }
}

fn validate(saved: &Saved) -> Result<()> {
    ensure!(saved.version == 1 && (1..=32).contains(&saved.windows.len()));
    ensure!(saved.projects.len() <= 64 && saved.bindings.len() <= 32);
    let mut names = HashSet::new();
    for (index, project) in saved.projects.iter().enumerate() {
        let name = &project.name;
        ensure!(project.id == index as u32 + 1 && project.folders.len() <= 64);
        ensure!(
            !name.is_empty()
                && name.trim() == name
                && !name.contains(char::is_control)
                && name.chars().count() <= 256
                && names.insert(name.to_lowercase())
        );
        let mut folders = HashSet::new();
        for folder in &project.folders {
            ensure!(valid_folder(folder) && folders.insert(folder));
        }
    }
    let mut bindings = HashMap::new();
    for b in &saved.bindings {
        let project = saved
            .projects
            .iter()
            .find(|p| p.id == b.project)
            .context("unknown project")?;
        ensure!((b.folder as usize) < project.folders.len());
        ensure!(bindings.insert(b.id, (b.project, b.folder)).is_none());
    }
    let mut windows = HashSet::new();
    let mut panes = HashMap::new();
    for w in &saved.windows {
        ensure!(w.id != 0 && w.id < u32::MAX && windows.insert(w.id));
        for group in &w.groups {
            check_group(group, &mut panes, w.id, &bindings)?;
        }
        if w.groups.is_empty() {
            ensure!(w.active == 0);
        } else {
            ensure!(panes.get(&w.active) == Some(&w.id));
        }
    }
    ensure!(windows.contains(&1) && windows.contains(&saved.focused));
    ensure!(bindings.keys().all(|id| panes.contains_key(id)));
    let mut folders = HashSet::new();
    for folder in &saved.folders {
        ensure!(panes.contains_key(&folder.id) && folders.insert(folder.id));
        ensure!(valid_folder(&folder.cwd));
    }
    let mut names = HashSet::new();
    for name in &saved.names {
        ensure!(panes.contains_key(&name.id) && names.insert(name.id));
        ensure!(valid_name(&name.name));
    }
    let mut used = HashSet::new();
    ensure!(saved
        .used
        .iter()
        .all(|id| panes.contains_key(id) && used.insert(*id)));
    Ok(())
}

#[derive(Debug)]
struct Malformed;

impl std::fmt::Display for Malformed {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Invalid workspace metadata")
    }
}

impl std::error::Error for Malformed {}

pub fn malformed(error: &anyhow::Error) -> bool {
    error.is::<Malformed>()
}

// Bound nesting before serde buffers the untagged Tree. A 32-leaf tree
// needs at most 31 branches plus the four enclosing workspace containers.
fn check_depth(bytes: &[u8]) -> Result<()> {
    let mut depth = 0;
    let mut iter = bytes.iter();
    while let Some(byte) = iter.next() {
        match byte {
            b'"' => {
                while let Some(c) = iter.next() {
                    match c {
                        b'"' => break,
                        b'\\' => {
                            iter.next();
                        }
                        _ => {}
                    }
                }
            }
            b'{' | b'[' => {
                depth += 1;
                ensure!(depth <= 35);
            }
            b'}' | b']' => {
                depth -= 1;
                ensure!(depth >= 0);
            }
            _ => {}
        }
    }
    Ok(())
}

pub fn load(profile: &Path) -> Result<Option<Saved>> {
    let path = profile.join(FILE);
    match fs::symlink_metadata(&path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        other => ensure!(other?.is_file(), "Expected a regular workspace file"),
    }
    let mut bytes = Vec::new();
    File::open(path)?
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    let decode = || -> Result<Saved> {
        ensure!(bytes.len() <= MAX_BYTES);
        check_depth(&bytes)?;
        let saved = serde_json::from_slice(&bytes)?;
        validate(&saved)?;
        Ok(saved)
    };
    // Discard parser diagnostics: unknown keys and values may be sensitive.
    decode().map(Some).map_err(|_| Malformed.into())
}

fn reserve(profile: &Path, kind: &str) -> io::Result<(PathBuf, File)> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    for _ in 0..1024 {
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let path = profile.join(format!("workspace.{kind}-{}-{id}", std::process::id()));
        match File::create_new(&path) {
            Ok(file) => return Ok((path, file)),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(io::ErrorKind::AlreadyExists.into())
}

pub fn quarantine(profile: &Path) -> Result<()> {
    let (backup, file) = reserve(profile, "invalid")?;
    drop(file);
    if let Err(e) = fs::rename(profile.join(FILE), &backup) {
        let _ = fs::remove_file(backup);
        return Err(e.into());
    }
    Ok(())
}

/// Write a file of the profile whole, or leave the old one as it is.
pub fn replace(
    profile: &Path,
    name: &str,
    write: impl FnOnce(&mut File) -> io::Result<()>,
) -> io::Result<()> {
    let (temp, mut file) = reserve(profile, "tmp")?;
    let result = write(&mut file).and_then(|_| file.sync_all());
    drop(file);
    let result = result.and_then(|_| fs::rename(&temp, profile.join(name)));
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}

pub fn save(profile: &Path, saved: &Saved) -> Result<()> {
    validate(saved).map_err(|_| anyhow::anyhow!("Invalid workspace metadata"))?;
    let bytes = serde_json::to_vec(saved)?;
    ensure!(bytes.len() <= MAX_BYTES, "Workspace exceeds 4 MiB");
    Ok(replace(profile, FILE, |file| file.write_all(&bytes))?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile(label: &str) -> Result<PathBuf> {
        let path = std::env::temp_dir().join(format!("canopy-{label}-{}", std::process::id()));
        fs::create_dir(&path)?;
        Ok(path)
    }

    fn fixture(root: &Path) -> Saved {
        Saved {
            version: 1,
            focused: 1,
            windows: vec![SavedWindow {
                id: 1,
                active: 2,
                groups: vec![Tree::Leaf(2)],
                bounds: Some(Bounds {
                    x: -1920,
                    y: 0,
                    width: 900,
                    height: 600,
                }),
            }],
            projects: vec![ProjectV1 {
                id: 1,
                name: "日历".into(),
                folders: vec![root.join("missing").display().to_string()],
            }],
            bindings: vec![BindingV1 {
                id: 2,
                project: 1,
                folder: 0,
            }],
            folders: vec![],
            names: vec![],
            used: vec![],
        }
    }

    #[test]
    fn interrupted_save_preserves_previous_workspace() -> Result<()> {
        let root = profile("interrupted")?;
        assert!(load(&root)?.is_none());
        let mut saved = fixture(&root);
        save(&root, &saved)?;
        assert!(replace(&root, FILE, |file| {
            file.write_all(b"{")?;
            Err(io::ErrorKind::WriteZero.into())
        })
        .is_err());
        assert_eq!(fs::read_dir(&root)?.count(), 1);
        let (_, mut orphan) = reserve(&root, "tmp")?;
        orphan.write_all(b"partial")?;
        drop(orphan);
        let restored = load(&root)?.unwrap();
        assert_eq!(
            serde_json::to_value(restored)?,
            serde_json::to_value(&saved)?
        );
        saved.windows[0].bounds = None;
        save(&root, &saved)?;
        assert!(load(&root)?.unwrap().windows[0].bounds.is_none());
        fs::remove_dir_all(root)?;
        Ok(())
    }

    #[test]
    fn quarantine_preserves_each_invalid_file_and_distinguishes_io_errors() -> Result<()> {
        let root = profile("quarantine")?;
        let path = root.join(FILE);
        fs::create_dir(&path)?;
        assert!(!malformed(&load(&root).unwrap_err()));
        fs::remove_dir(&path)?;
        let mut invalid = vec![
            br#"{"private_contents":true}"#.to_vec(),
            vec![b'['; 100_000],
            vec![b' '; MAX_BYTES + 1],
        ];
        for bytes in &invalid {
            fs::write(&path, bytes)?;
            let error = load(&root).unwrap_err();
            assert!(malformed(&error));
            assert!(!format!("{error:?}").contains("private_contents"));
            quarantine(&root)?;
            assert!(load(&root)?.is_none());
        }
        let mut backups = vec![];
        for entry in fs::read_dir(&root)? {
            let entry = entry?;
            assert!(entry
                .file_name()
                .to_string_lossy()
                .starts_with("workspace.invalid-"));
            backups.push(fs::read(entry.path())?);
        }
        backups.sort();
        invalid.sort();
        assert_eq!(backups, invalid);
        fs::remove_dir_all(root)?;
        Ok(())
    }

    #[test]
    fn tab_names_are_saved_and_checked() -> Result<()> {
        let root = profile("names")?;
        let mut saved = fixture(&root);
        // A workspace with no named tab reads as it did before tabs had names.
        save(&root, &saved)?;
        let written: serde_json::Value = serde_json::from_slice(&fs::read(root.join(FILE))?)?;
        assert!(written.get("names").is_none());
        saved.names = vec![SavedName {
            id: 2,
            name: "api – review".into(),
        }];
        save(&root, &saved)?;
        assert_eq!(load(&root)?.unwrap().names, saved.names);
        let changes: &[fn(&mut Saved)] = &[
            |s| s.names[0].id = 3,
            |s| s.names.push(s.names[0].clone()),
            |s| s.names[0].name = String::new(),
            |s| s.names[0].name = " padded".into(),
            |s| s.names[0].name = "two\nlines".into(),
            |s| s.names[0].name = "x".repeat(NAME_LIMIT + 1),
        ];
        for change in changes {
            let mut bad = saved.clone();
            change(&mut bad);
            assert!(save(&root, &bad).is_err());
        }
        fs::remove_dir_all(root)?;
        Ok(())
    }

    #[test]
    fn pane_folders_are_saved_and_checked() -> Result<()> {
        let root = profile("folders")?;
        let mut saved = fixture(&root);
        // A workspace with no folder to keep reads as it did before panes
        // kept their folders.
        save(&root, &saved)?;
        let written: serde_json::Value = serde_json::from_slice(&fs::read(root.join(FILE))?)?;
        assert!(written.get("folders").is_none());
        assert!(load(&root)?.unwrap().folders.is_empty());
        saved.folders = vec![SavedFolder {
            id: 2,
            cwd: root.join("a b").display().to_string(),
        }];
        save(&root, &saved)?;
        assert_eq!(load(&root)?.unwrap().folders, saved.folders);
        let changes: &[fn(&mut Saved)] = &[
            |s| s.folders[0].id = 3,
            |s| s.folders.push(s.folders[0].clone()),
            |s| s.folders[0].cwd = "relative/dir".into(),
            |s| s.folders[0].cwd.push('\n'),
        ];
        for change in changes {
            let mut bad = saved.clone();
            change(&mut bad);
            assert!(save(&root, &bad).is_err());
            fs::write(root.join(FILE), serde_json::to_vec(&bad)?)?;
            assert!(malformed(&load(&root).unwrap_err()));
        }
        fs::remove_dir_all(root)?;
        Ok(())
    }

    #[test]
    fn full_depth_layout_and_invalid_references() -> Result<()> {
        let root = profile("depth")?;
        let mut saved = fixture(&root);
        let mut tree = Tree::Leaf(2);
        for id in 3..=33 {
            tree = Tree::Branch {
                axis: "x".into(),
                ratio: 0.5,
                first: Box::new(tree),
                second: Box::new(Tree::Leaf(id)),
            };
        }
        saved.windows[0].groups = vec![tree];
        assert!(validate(&saved).is_err()); // mixed scratch and project panes
        saved.bindings.clear();
        save(&root, &saved)?;
        assert_eq!(
            load(&root)?.unwrap().windows[0].groups,
            saved.windows[0].groups
        );
        let changes: &[fn(&mut Saved)] = &[
            |s| s.version = 2,
            |s| s.focused = 2,
            |s| s.windows[0].active = 0,
            |s| s.windows[0].groups.push(Tree::Leaf(34)),
            |s| s.windows[0].groups = vec![Tree::Leaf(2), Tree::Leaf(2)],
            |s| s.projects[0].folders[0] = "../relative".into(),
            |s| s.projects[0].id = 2,
            |s| {
                s.bindings.push(BindingV1 {
                    id: 1,
                    project: 1,
                    folder: 0,
                })
            },
        ];
        for change in changes {
            let mut bad = saved.clone();
            change(&mut bad);
            fs::write(root.join(FILE), serde_json::to_vec(&bad)?)?;
            assert!(malformed(&load(&root).unwrap_err()));
        }
        fs::remove_dir_all(root)?;
        Ok(())
    }

    #[test]
    fn a_file_from_before_folders_and_names_opens_whole() -> Result<()> {
        let root = profile("old")?;
        fs::write(
            root.join(FILE),
            br#"{"version":1,"focused":2,"windows":[
                {"id":1,"active":0,"groups":[],"bounds":null},
                {"id":2,"active":4,"groups":[3,{"axis":"y","ratio":0.25,"first":4,"second":{"axis":"x","ratio":0.5,"first":5,"second":6}}],"bounds":{"x":-10,"y":0,"width":900,"height":600}}
            ],"projects":[],"bindings":[]}"#,
        )?;
        let saved = load(&root)?.unwrap();
        assert_eq!((saved.windows.len(), saved.focused), (2, 2));
        assert_eq!(saved.windows[1].groups.len(), 2);
        // The file that this version writes for it reads the same.
        save(&root, &saved)?;
        let again = load(&root)?.unwrap();
        assert_eq!(serde_json::to_value(again)?, serde_json::to_value(&saved)?);
        // Each pane in the order of use is a pane of the workspace, one time.
        for used in [vec![7], vec![5, 5]] {
            let mut bad = saved.clone();
            bad.used = used;
            assert!(save(&root, &bad).is_err());
        }
        fs::remove_dir_all(root)?;
        Ok(())
    }
}
