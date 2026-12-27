//! The images that a person pastes into a task. Each is a file in the
//! profile, and the task keeps its path.
use anyhow::{ensure, Context, Result};
use canopy_scheduler::Store;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU32, Ordering},
};

/// The page makes an image smaller than this before it sends it.
const MAX_BYTES: usize = 5 * 1024 * 1024;

fn folder(profile: &Path) -> PathBuf {
    profile.join("task-images")
}

/// The types that both agents accept, by the first bytes of the file.
fn extension(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0x89, b'P', b'N', b'G', ..] => Some("png"),
        [0xff, 0xd8, 0xff, ..] => Some("jpg"),
        [b'G', b'I', b'F', b'8', ..] => Some("gif"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("webp"),
        _ => None,
    }
}

pub fn save(profile: &Path, bytes: &[u8]) -> Result<String> {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    let extension = extension(bytes).context("Not a PNG, JPEG, GIF or WebP image")?;
    ensure!(bytes.len() <= MAX_BYTES, "The image is larger than 5 MB");
    let folder = folder(profile);
    fs::create_dir_all(&folder)?;
    let number = NEXT.fetch_add(1, Ordering::Relaxed);
    let path = folder.join(format!("{}-{number}.{extension}", crate::queue::now()));
    fs::File::create_new(&path)?.write_all(bytes)?;
    let path = path.to_str().context("The profile path is not text")?;
    Ok(path.to_owned())
}

/// Reads an image back for the page, and no other file.
pub fn read(profile: &Path, path: &str) -> Result<Vec<u8>> {
    let path = Path::new(path);
    ensure!(
        path.parent() == Some(&folder(profile)) && path.file_name().is_some(),
        "Not an image of a task"
    );
    Ok(fs::read(path)?)
}

/// Deletes the images that no task and no unsaved task names. Called before
/// a page can add one. When the tasks cannot be read, every image stays.
pub fn sweep(profile: &Path, store: &Store) -> Result<()> {
    let Ok(files) = fs::read_dir(folder(profile)) else {
        return Ok(());
    };
    let tasks = store.board_tasks()?;
    let drafts = store.backups()?;
    for file in files {
        let file = file?;
        let name = file.file_name().to_string_lossy().into_owned();
        let path = file.path();
        let used = tasks.iter().any(|(_, task)| {
            task.images
                .iter()
                .any(|image| Path::new(&image.path) == path)
        }) || drafts.iter().any(|draft| draft.contains(&name));
        if !used {
            fs::remove_file(path)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use canopy_scheduler::{Image, Task};

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";

    fn profile(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("canopy-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir(&dir).unwrap();
        dir
    }

    #[test]
    fn only_images_are_kept_and_only_they_are_read_back() -> Result<()> {
        let dir = profile("task-images");
        let one = save(&dir, PNG)?;
        assert_ne!(one, save(&dir, PNG)?);
        assert!(one.ends_with(".png"));
        assert_eq!(read(&dir, &one)?, PNG);
        assert!(save(&dir, b"#!/bin/sh").is_err());
        assert!(save(&dir, &[PNG, &vec![0; MAX_BYTES]].concat()).is_err());
        fs::write(dir.join("tasks.sqlite"), "private")?;
        for other in ["tasks.sqlite", "task-images/../tasks.sqlite", "task-images"] {
            assert!(read(&dir, dir.join(other).to_str().unwrap()).is_err());
        }
        fs::remove_dir_all(dir)?;
        Ok(())
    }

    #[test]
    fn a_sweep_leaves_the_images_of_tasks_and_unsaved_tasks() -> Result<()> {
        let dir = profile("task-images-sweep");
        let mut store = Store::open(dir.join("tasks.sqlite"))?;
        let [saved, typed, gone] = [save(&dir, PNG)?, save(&dir, PNG)?, save(&dir, PNG)?];
        let mut task = Task::new("Look", "Look at this");
        task.provider = "claude".into();
        task.images = vec![Image {
            number: 1,
            path: saved.clone(),
        }];
        let key = store.create(task)?;
        let draft = serde_json::json!({ "images": [typed] }).to_string();
        store.backup("draft", Some(&draft), 1)?;
        sweep(&dir, &store)?;
        assert!(Path::new(&saved).exists() && Path::new(&typed).exists());
        assert!(!Path::new(&gone).exists());
        store.remove(key.task)?;
        store.backup("draft", None, 2)?;
        sweep(&dir, &store)?;
        assert!(!Path::new(&saved).exists() && !Path::new(&typed).exists());
        drop(store);
        fs::remove_dir_all(dir)?;
        Ok(())
    }
}
