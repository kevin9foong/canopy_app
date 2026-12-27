use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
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

#[derive(Debug, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum ProjectActionV1 {
    Add { name: String, folders: Vec<String> },
    Open { project: u32, folder: u32 },
}

#[test]
fn projects_bindings_match() {
    let source = format!(
        "// Generated from src/projects.rs\nexport {}\nexport {}\nexport {}\nexport {}\n",
        ProjectV1::decl(),
        BindingV1::decl(),
        ProjectsV1::decl(),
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
    ensure!(path.is_absolute(), "Use an absolute folder path");
    #[cfg(windows)]
    ensure!(ordinary_path(path), "Choose a local or mapped drive folder");
    let canonical = path
        .canonicalize()
        .with_context(|| format!("Cannot access folder {raw}"))?;
    ensure!(canonical.is_dir(), "Not a folder: {raw}");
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
            directory(&raw)?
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
        ensure!(directory(path)? == *path, "Project folder changed: {path}");
        Ok(path.into())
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
        assert!(project.cwd(0).is_err());
        assert!(validate(1, name.clone(), project.folders.clone(), &[]).is_err());
        fs::write(&first, [])?;
        assert!(validate(1, name, project.folders, &[]).is_err());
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
