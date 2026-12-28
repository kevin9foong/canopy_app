use crate::files::typed_folder;
use anyhow::{anyhow, bail, ensure, Context, Result};
use serde::{Deserialize, Serialize};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use ts_rs::TS;

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ProjectV1 {
    pub id: u32,
    pub name: String,
    pub folders: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
pub struct BindingV1 {
    pub id: u32,
    pub project: u32,
    pub folder: u32,
}

#[derive(Clone, Debug, Serialize, TS)]
pub struct ProjectsV1 {
    pub projects: Vec<ProjectV1>,
    pub bindings: Vec<BindingV1>,
}

/// A folder inside the one that a person types.
#[derive(Debug, PartialEq, Serialize, TS)]
pub struct FolderV1 {
    pub name: String,
    /// It is offered only after the person typed the start of its name.
    pub hidden: bool,
}

#[derive(Debug, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum ProjectActionV1 {
    Add { name: String, folders: Vec<String> },
    Open { project: u32, folder: u32 },
}

#[test]
fn projects_bindings_match() {
    let source = format!(
        "// Generated from src/projects.rs\nexport {}\nexport {}\nexport {}\nexport {}\nexport {}\n",
        ProjectV1::decl(),
        BindingV1::decl(),
        ProjectsV1::decl(),
        FolderV1::decl(),
        ProjectActionV1::decl()
    );
    if std::env::var_os("UPDATE_BINDINGS").is_some() {
        std::fs::write("src/projects.ts", &source).unwrap();
    }
    assert_eq!(
        std::fs::read_to_string("src/projects.ts")
            .unwrap()
            .replace("\r\n", "\n"),
        source
    );
}

#[cfg(windows)]
fn ordinary_path(path: &Path) -> bool {
    use std::path::{Component, Prefix};
    let Some(Component::Prefix(prefix)) = path.components().next() else {
        return false;
    };
    // The selected shell may be cmd.exe, which cannot reliably start at
    // a UNC working directory. Do not silently open elsewhere.
    matches!(prefix.kind(), Prefix::Disk(_))
}

/// The real path of a folder, with links and `..` resolved, in the form
/// that shells take.
pub fn directory(raw: &str) -> Result<String> {
    ensure!(
        raw.len() <= 32_767 && !raw.contains(char::is_control),
        "Invalid folder path"
    );
    let path = Path::new(raw);
    ensure!(
        path.is_absolute(),
        "Use the full path of “{raw}”, such as ~/code/app"
    );
    #[cfg(windows)]
    ensure!(
        ordinary_path(path),
        "The folder {raw} is not on a local or mapped drive. Choose another folder"
    );
    let canonical = path.canonicalize().map_err(|error| match error.kind() {
        ErrorKind::NotFound | ErrorKind::NotADirectory => {
            anyhow!("Could not find {raw}. Check the path, or choose the folder again")
        }
        ErrorKind::PermissionDenied => {
            anyhow!("Canopy has no permission to open {raw}. Allow it, or choose another folder")
        }
        _ => anyhow!(error).context(format!("Cannot access folder {raw}")),
    })?;
    ensure!(
        canonical.is_dir(),
        "The path {raw} is a file. Choose the folder that it is in"
    );
    let resolved = canonical.to_str().context("Invalid folder encoding")?;
    ensure!(!resolved.contains(char::is_control), "Invalid folder path");
    #[cfg(windows)]
    {
        // canonicalize uses the verbatim namespace. Shells need ordinary paths.
        let folder = resolved
            .strip_prefix(r"\\?\")
            .unwrap_or(resolved)
            .to_owned();
        let normal = Path::new(&folder);
        ensure!(
            normal.is_absolute() && ordinary_path(normal) && normal.canonicalize()? == canonical,
            "Unsupported folder path: {raw}"
        );
        Ok(folder)
    }
    #[cfg(not(windows))]
    Ok(resolved.to_owned())
}

/// The folders inside a folder that a person types, for its completion. A
/// link to a folder counts, as it does for `cd`.
pub fn folders_in(typed: &str) -> Result<Vec<FolderV1>> {
    let folder = typed_folder(typed, std::env::home_dir().as_deref());
    ensure!(folder.is_absolute(), "Use an absolute folder path");
    // A look at a network path sends this computer to a half-typed server.
    #[cfg(windows)]
    ensure!(
        ordinary_path(&folder),
        "Choose a local or mapped drive folder"
    );
    let mut found = vec![];
    for entry in folder.read_dir()?.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if !kind.is_dir() && !(kind.is_symlink() && entry.path().is_dir()) {
            continue;
        }
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if name.contains(char::is_control) {
            continue;
        }
        let hidden = name.starts_with('.');
        #[cfg(windows)]
        let hidden = {
            use std::os::windows::fs::MetadataExt;
            const HIDDEN: u32 = 2;
            hidden
                || entry
                    .metadata()
                    .is_ok_and(|meta| meta.file_attributes() & HIDDEN != 0)
        };
        found.push(FolderV1 { name, hidden });
    }
    found.sort_by_cached_key(|folder| folder.name.to_lowercase());
    Ok(found)
}

/// A folder in `known` is in the project already. It is taken as it is, so
/// that a project whose folder is gone can still change.
pub fn validate(
    id: u32,
    name: String,
    folders: Vec<String>,
    known: &[String],
) -> Result<ProjectV1> {
    ensure!(
        !name.contains(char::is_control) && !name.trim().is_empty() && name.chars().count() <= 256,
        "Enter a project name of 1 to 256 characters"
    );
    ensure!(folders.len() <= 64, "Use at most 64 folders per project");
    let mut project = ProjectV1 {
        id,
        name: name.trim().to_owned(),
        folders: Vec::with_capacity(folders.len()),
    };
    for raw in folders {
        let folder = if known.contains(&raw) {
            raw
        } else {
            let typed = typed_folder(&raw, std::env::home_dir().as_deref());
            directory(typed.to_str().context("Invalid folder encoding")?)?
        };
        ensure!(
            !project.folders.contains(&folder),
            "Duplicate folder: {folder}"
        );
        project.folders.push(folder);
    }
    Ok(project)
}

impl ProjectV1 {
    /// The place of a folder for a terminal: the one that is asked for, else
    /// the closest one around `cwd`, else the first. A project with no folder
    /// gets `cwd` as its first.
    pub fn place(&mut self, wanted: Option<u32>, cwd: Option<&Path>) -> Result<u32> {
        if let Some(folder) = wanted {
            ensure!(
                (folder as usize) < self.folders.len(),
                "Unknown project folder"
            );
            return Ok(folder);
        }
        if self.folders.is_empty() {
            let folder = cwd.and_then(Path::to_str).with_context(|| {
                format!(
                    "Canopy does not know the folder of this tab. Add a folder to “{}” first",
                    self.name
                )
            })?;
            self.folders.push(folder.to_owned());
        }
        let around = |folder: &String| cwd.is_some_and(|cwd| cwd.starts_with(folder));
        let closest = (0u32..)
            .zip(&self.folders)
            .filter(|(_, folder)| around(folder))
            .max_by_key(|(_, folder)| folder.len());
        Ok(closest.map_or(0, |(index, _)| index))
    }

    pub fn cwd(&self, folder: u32) -> Result<PathBuf> {
        let path = self
            .folders
            .get(folder as usize)
            .context("Unknown project folder")?;
        match directory(path) {
            Ok(folder) if folder == *path => Ok(path.into()),
            Err(error) if !matches!(Path::new(path).try_exists(), Ok(false)) => Err(error),
            // Nothing is there, or a link that leads to another folder.
            _ => bail!(
                "The folder {path} moved or is gone. Edit the project to choose its folder again"
            ),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn validate_project_and_recheck_on_open() -> Result<()> {
        let root = std::env::temp_dir().join(format!("Canopy projects {}", std::process::id()));
        fs::create_dir(&root)?;
        let mut paths = Vec::new();
        for name in ["Form SG", "Highway", "日历"] {
            let path = root.join(name);
            fs::create_dir(&path)?;
            paths.push(path.display().to_string());
        }
        let name = "λ".repeat(256);
        let project = validate(42, name.clone(), paths.clone(), &[])?;
        assert_eq!(project.name, name);
        for (index, path) in paths.iter().enumerate() {
            assert_eq!(
                project.cwd(index as u32)?.canonicalize()?,
                fs::canonicalize(path)?
            );
        }
        assert!(project.cwd(3).is_err());
        paths.push(root.join("Highway/../Form SG").display().to_string());
        assert!(validate(1, name.clone(), paths, &[]).is_err());
        let first = project.cwd(0)?;
        fs::remove_dir(&first)?;
        // Each reason says what the person can do in the place where it shows.
        // It starts with a capital letter: the window shows only those.
        let gone = project.folders[0].clone();
        assert_eq!(
            project.cwd(0).unwrap_err().to_string(),
            format!(
                "The folder {gone} moved or is gone. Edit the project to choose its folder again"
            )
        );
        let refused = |folder: &str| {
            validate(1, name.clone(), vec![folder.to_owned()], &[])
                .unwrap_err()
                .to_string()
        };
        assert_eq!(
            refused(&gone),
            format!("Could not find {gone}. Check the path, or choose the folder again")
        );
        fs::write(&first, [])?;
        assert_eq!(
            refused(&gone),
            format!("The path {gone} is a file. Choose the folder that it is in")
        );
        fs::remove_dir_all(root)?;
        Ok(())
    }

    #[test]
    fn a_typed_folder_lists_the_folders_in_it() -> Result<()> {
        let root = std::env::temp_dir().join(format!("Canopy typed {}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        for name in ["beta", "Alpha one", ".git", "日历"] {
            fs::create_dir_all(root.join(name))?;
        }
        fs::write(root.join("file.txt"), [])?;
        let list = |typed: String| -> Result<Vec<(String, bool)>> {
            let found = folders_in(&typed)?;
            Ok(found.into_iter().map(|f| (f.name, f.hidden)).collect())
        };
        let expected = vec![
            (".git".to_owned(), true),
            ("Alpha one".into(), false),
            ("beta".into(), false),
            ("日历".into(), false),
        ];
        let typed = root.display().to_string();
        assert_eq!(list(typed.clone() + "/")?, expected);
        #[cfg(windows)]
        assert_eq!(list(typed.clone() + "\\")?, expected);
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(root.join("beta"), root.join("zlink"))?;
            std::os::unix::fs::symlink(root.join("file.txt"), root.join("zfile"))?;
            let mut linked = expected;
            linked.insert(3, ("zlink".into(), false));
            assert_eq!(list(typed.clone())?, linked);
        }
        assert!(folders_in("~/").is_ok());
        for refused in ["", "beta/", "../"] {
            assert!(folders_in(refused).is_err());
        }
        assert!(list(typed + "/missing/").is_err());
        #[cfg(windows)]
        for network in [r"\\server\share\", "//server/share/", r"\\?\C:\"] {
            assert!(folders_in(network).is_err());
        }
        // A project takes the same text, and keeps the real path.
        let home = std::env::home_dir().context("no home")?;
        let project = validate(1, "Home".into(), vec!["~/".into()], &[])?;
        assert_eq!(project.folders, [directory(home.to_str().unwrap())?]);
        fs::remove_dir_all(root)?;
        Ok(())
    }

    #[test]
    fn reject_invalid_project_input() {
        assert!(validate(1, "Empty".into(), vec![], &[]).is_ok());
        for name in ["", "  ", "A\nB", &"x".repeat(257)] {
            assert!(validate(1, name.into(), vec![], &[]).is_err());
        }
        for path in ["", ".", "../test", "a\0b", "a\tb"] {
            assert!(validate(1, "Test".into(), vec![path.into()], &[]).is_err());
        }
        #[cfg(windows)]
        for path in [
            r"\\.\C:\",
            r"\\?\C:\",
            r"\\?\GLOBALROOT\Device",
            "//?/C:/",
            r"\\server\share\repo",
        ] {
            assert!(!ordinary_path(Path::new(path)));
        }
        for json in [
            r#"{"kind":"open","project":1,"folder":-1}"#,
            r#"{"kind":"open","project":1,"folder":0,"cwd":"."}"#,
            r#"{"kind":"add","name":"X","folders":[],"id":1}"#,
        ] {
            assert!(serde_json::from_str::<ProjectActionV1>(json).is_err());
        }
    }
}
