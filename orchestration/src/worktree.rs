//! Bounded offline content snapshot. Call while the workspace is quiescent.
use anyhow::{ensure, Context, Result};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Read,
    path::{Component, Path, PathBuf},
};

const MAX_ENTRIES: usize = 4096;
const MAX_DEPTH: usize = 32;
const MAX_BYTES: u64 = 64 * 1024 * 1024;

fn checked_metadata(path: &Path) -> Result<fs::Metadata> {
    let meta = fs::symlink_metadata(path)?;
    ensure!(
        meta.is_file() || meta.is_dir(),
        "Unsupported workspace entry"
    );
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const REPARSE_POINT: u32 = 0x400;
        ensure!(
            meta.file_attributes() & REPARSE_POINT == 0,
            "Workspace reparse point"
        );
    }
    Ok(meta)
}

fn root(cwd: &str) -> Result<PathBuf> {
    let path = Path::new(cwd);
    ensure!(
        path.is_absolute() && !path.components().any(|c| c == Component::ParentDir),
        "Expected absolute workspace directory without traversal"
    );
    for ancestor in path.ancestors() {
        ensure!(
            checked_metadata(ancestor)?.is_dir(),
            "Expected workspace directory"
        );
    }
    Ok(path.canonicalize()?)
}

fn key(path: &Path) -> Result<String> {
    let name = path.to_str().context("Unsupported workspace name")?;
    Ok(if cfg!(windows) {
        name.to_lowercase()
    } else {
        name.to_owned()
    })
}

pub fn identity(cwd: &str) -> Result<String> {
    key(&root(cwd)?)
}

fn collect(dir: &Path, depth: usize, paths: &mut Vec<PathBuf>) -> Result<()> {
    for item in fs::read_dir(dir)? {
        let path = item?.path();
        let meta = checked_metadata(&path)?;
        let name = path.file_name().context("Missing entry name")?;
        if name == ".git"
            || (cfg!(windows) && name.as_encoded_bytes().eq_ignore_ascii_case(b".git"))
        {
            continue;
        }
        ensure!(
            depth <= MAX_DEPTH && paths.len() < MAX_ENTRIES,
            "Workspace exceeds scan limits"
        );
        paths.push(path.clone());
        if meta.is_dir() {
            collect(&path, depth + 1, paths)?;
        }
    }
    Ok(())
}

fn field(hash: &mut Sha256, value: &[u8]) {
    hash.update((value.len() as u64).to_le_bytes());
    hash.update(value);
}

pub(crate) fn revision(cwd: &str) -> Result<String> {
    let root = root(cwd)?;
    let mut paths = Vec::new();
    collect(&root, 1, &mut paths)?;
    paths.sort_unstable();
    let mut hash = Sha256::new();
    hash.update(b"canopy-workspace-v1");
    field(&mut hash, key(&root)?.as_bytes());
    let mut remaining = MAX_BYTES;
    let mut buffer = [0; 16384];
    for path in paths {
        let meta = checked_metadata(&path)?;
        field(
            &mut hash,
            path.strip_prefix(&root)?.as_os_str().as_encoded_bytes(),
        );
        if meta.is_dir() {
            hash.update(b"D");
            continue;
        }
        ensure!(meta.len() <= remaining, "Workspace exceeds byte limit");
        remaining -= meta.len();
        hash.update(b"F");
        hash.update(meta.len().to_le_bytes());
        let mut file = fs::File::open(&path)?.take(meta.len() + 1);
        loop {
            let n = file.read(&mut buffer)?;
            if n == 0 {
                break;
            }
            hash.update(&buffer[..n]);
        }
        ensure!(file.limit() == 1, "Workspace changed during scan");
    }
    use std::fmt::Write;
    let mut digest = String::from("sha256:");
    for byte in hash.finalize() {
        write!(digest, "{byte:02x}")?;
    }
    Ok(digest)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binds_root_names_and_bytes_without_exposing_contents() -> Result<()> {
        let base = std::env::temp_dir()
            .canonicalize()?
            .join(uuid::Uuid::new_v4().to_string());
        let other = base.join("other");
        let dir = base.join("workspace");
        fs::create_dir_all(&dir)?;
        fs::create_dir(&other)?;
        let cwd = dir.to_str().unwrap();
        #[cfg(windows)]
        assert_eq!(
            identity(cwd)?,
            identity(other.with_file_name("WORKSPACE").to_str().unwrap())?
        );
        let empty = revision(cwd)?;
        assert_ne!(empty, revision(other.to_str().unwrap())?);
        let file = dir.join("artifact");
        fs::write(&file, "private")?;
        let first = revision(cwd)?;
        assert_eq!(first.len(), 71);
        assert!(!first.contains("private"));
        fs::write(dir.join(".git"), "ignored")?;
        assert_eq!(first, revision(cwd)?);
        fs::write(&file, "changed")?;
        assert_ne!(first, revision(cwd)?);
        fs::write(&file, "private")?;
        fs::rename(&file, dir.join("renamed"))?;
        assert_ne!(first, revision(cwd)?);
        fs::remove_file(dir.join("renamed"))?;
        assert_eq!(empty, revision(cwd)?);
        assert_ne!(first, empty);
        fs::remove_dir_all(base)?;
        Ok(())
    }

    #[test]
    fn rejects_excessive_size_and_depth() -> Result<()> {
        let dir = std::env::temp_dir()
            .canonicalize()?
            .join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&dir)?;
        let cwd = dir.to_str().unwrap();
        let file = dir.join("large");
        fs::File::create(&file)?.set_len(MAX_BYTES + 1)?;
        assert!(revision(cwd).is_err());
        fs::remove_file(file)?;
        let mut nested = dir.clone();
        for _ in 0..=MAX_DEPTH {
            nested.push("d");
        }
        fs::create_dir_all(nested)?;
        assert!(revision(cwd).is_err());
        fs::remove_dir_all(dir)?;
        Ok(())
    }

    #[test]
    fn rejects_traversal_and_missing_directories() -> Result<()> {
        let temp = std::env::temp_dir().canonicalize()?;
        let missing = temp.join(uuid::Uuid::new_v4().to_string());
        // Joining on a verbatim Windows path normalizes away ".." before validation.
        let traversal = PathBuf::from(format!("{}{}..", temp.display(), std::path::MAIN_SEPARATOR));
        for path in [PathBuf::from("."), traversal, missing] {
            let cwd = path.to_str().unwrap();
            assert!(identity(cwd).is_err());
            assert!(revision(cwd).is_err());
        }
        Ok(())
    }
}
