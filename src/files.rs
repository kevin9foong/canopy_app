//! Files that the Preview dialog shows when the person opens a path from
//! the terminal. Only documents and images are read, up to a size limit.
use anyhow::{bail, ensure, Context, Result};
use std::path::{Path, PathBuf};

const DOCUMENTS: &[&str] = &["md", "markdown", "mmd", "mermaid"];
const IMAGES: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"];
const DOCUMENT_BYTES: u64 = 2 * 1024 * 1024;
const IMAGE_BYTES: u64 = 32 * 1024 * 1024;

/// The file a path in the terminal means: `~` is the home folder, and a
/// relative path starts at the folder of the pane.
pub fn resolve(path: &str, folder: Option<&Path>, home: Option<&Path>) -> Result<PathBuf> {
    let path = path.trim();
    ensure!(!path.is_empty() && !path.contains('\0'), "not a path");
    // The path is text that a program printed. A look at a network path
    // sends this computer to a server that the text chose.
    // Windows reads two slashes of either kind as the start of one.
    let mut start = path.chars();
    let slash = |c: Option<char>| matches!(c, Some('/' | '\\'));
    ensure!(
        !(slash(start.next()) && slash(start.next())),
        "Preview does not open network paths"
    );
    if let Some(rest) = path.strip_prefix("~/") {
        return Ok(home.context("no home folder")?.join(rest));
    }
    let path = Path::new(path);
    if path.is_absolute() {
        return Ok(path.into());
    }
    Ok(folder
        .context("the folder of this pane is not known")?
        .join(path))
}

/// The folder that a person typed: `~` is the home folder. One folder has one
/// path, so the separator that a completion leaves at the end goes.
pub fn typed_folder(path: &str, home: Option<&Path>) -> PathBuf {
    let rest = path
        .strip_prefix('~')
        .filter(|rest| rest.is_empty() || rest.starts_with(std::path::is_separator));
    let path = match (rest, home) {
        (Some(""), Some(home)) => home.into(),
        (Some(rest), Some(home)) => home.join(&rest[1..]),
        _ => PathBuf::from(path),
    };
    path.components().collect()
}

/// What the form says about the folder of a task. Empty when it can be used.
pub fn folder_problem(folder: &Path) -> &'static str {
    if folder.as_os_str().is_empty() {
        "Choose a folder."
    } else if !folder.is_absolute() {
        "Use the full path, such as ~/code/app."
    } else if !folder.is_dir() {
        "This folder does not exist. Choose another one."
    } else {
        ""
    }
}

pub fn read(path: &Path) -> Result<Vec<u8>> {
    let extension = path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    let limit = if DOCUMENTS.contains(&extension.as_str()) {
        DOCUMENT_BYTES
    } else if IMAGES.contains(&extension.as_str()) {
        IMAGE_BYTES
    } else {
        bail!("Preview does not show .{extension} files")
    };
    let meta = std::fs::metadata(path).with_context(|| format!("{} not found", path.display()))?;
    ensure!(meta.is_file(), "{} is not a file", path.display());
    ensure!(
        meta.len() <= limit,
        "{} is larger than {} MB",
        path.display(),
        limit / 1024 / 1024
    );
    Ok(std::fs::read(path)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_typed_folder_can_start_at_home() {
        let home = Path::new("/home/me");
        let at = |path| typed_folder(path, Some(home));
        assert_eq!(at("~"), home);
        assert_eq!(at("~/code/app"), home.join("code/app"));
        for other in ["/work/~", "~other/app", "code", ""] {
            assert_eq!(at(other), Path::new(other));
        }
        // As text, because paths that differ only at the end are equal.
        let text = |path| at(path).into_os_string().into_string().unwrap();
        #[cfg(not(windows))]
        for (typed, folder) in [("~/", "/home/me"), ("/work/app/", "/work/app"), ("/", "/")] {
            assert_eq!(text(typed), folder);
        }
        #[cfg(windows)]
        for (typed, folder) in [
            (r"C:\work\app\", r"C:\work\app"),
            ("C:/work/app/", r"C:\work\app"),
            (r"C:\", r"C:\"),
            (r"~\app\", r"\home\me\app"),
        ] {
            assert_eq!(text(typed), folder);
        }
    }

    #[test]
    fn a_folder_that_cannot_be_used_is_explained() {
        let here = std::env::temp_dir();
        assert_eq!(folder_problem(&here), "");
        for (folder, problem) in [
            (PathBuf::new(), "Choose a folder."),
            ("code/app".into(), "Use the full path, such as ~/code/app."),
            (
                here.join("canopy-no-such-folder"),
                "This folder does not exist. Choose another one.",
            ),
        ] {
            assert_eq!(folder_problem(&folder), problem);
        }
    }

    #[test]
    fn paths_resolve_from_the_pane_folder_and_home() {
        let folder = Path::new(if cfg!(windows) {
            "C:\\work\\app"
        } else {
            "/work/app"
        });
        let home = Path::new(if cfg!(windows) {
            "C:\\Users\\me"
        } else {
            "/home/me"
        });
        let at = |path| resolve(path, Some(folder), Some(home)).unwrap();
        assert_eq!(at("docs/plan.md"), folder.join("docs/plan.md"));
        assert_eq!(at(" ./out.png "), folder.join("./out.png"));
        assert_eq!(at("~/notes/a.md"), home.join("notes/a.md"));
        let absolute = if cfg!(windows) {
            "D:\\x\\a.md"
        } else {
            "/x/a.md"
        };
        assert_eq!(at(absolute), Path::new(absolute));
        // A relative path means nothing without the folder of the pane.
        assert!(resolve("a.md", None, Some(home)).is_err());
        assert!(resolve("~/a.md", Some(folder), None).is_err());
        assert!(resolve("", Some(folder), Some(home)).is_err());
        for network in [
            "\\\\server\\share\\a.md",
            "//server/share/a.md",
            "/\\server\\share\\a.md",
            "\\/server/share/a.md",
        ] {
            assert!(resolve(network, Some(folder), Some(home)).is_err());
        }
    }

    #[test]
    fn only_documents_and_images_within_the_limit_are_read() {
        let root = std::env::temp_dir().join(format!("canopy-files-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("folder.md")).unwrap();
        let file = |name: &str, bytes: &[u8]| {
            std::fs::write(root.join(name), bytes).unwrap();
            root.join(name)
        };
        assert_eq!(read(&file("Plan.MD", b"# Plan")).unwrap(), b"# Plan");
        assert_eq!(
            read(&file("chart.png", &[0x89, b'P'])).unwrap(),
            [0x89, b'P']
        );
        for refused in [
            file("notes.txt", b"x"),
            file("id_rsa", b"x"),
            file("script.sh", b"x"),
            root.join("folder.md"),
            root.join("missing.md"),
        ] {
            assert!(read(&refused).is_err(), "{}", refused.display());
        }
        let large = root.join("large.md");
        std::fs::File::create(&large)
            .unwrap()
            .set_len(DOCUMENT_BYTES + 1)
            .unwrap();
        assert!(read(&large)
            .unwrap_err()
            .to_string()
            .contains("larger than 2 MB"));
        std::fs::remove_dir_all(&root).unwrap();
    }
}
