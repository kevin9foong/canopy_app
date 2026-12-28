//! The images that a person pastes into Claude Code in a pane. Claude Code
//! shows each as a marker, such as `[Image #2]`, and writes it to
//! `<folder>/<project>/<session>/images/2.png` at the paste, before the
//! person sends the message. The marker can show before the file is there.
use anyhow::{ensure, Context, Result};
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

/// Where Claude Code keeps the temporary files of its sessions.
pub fn folder() -> PathBuf {
    let root = std::env::var_os("CLAUDE_CODE_TMPDIR").map_or_else(|| "/tmp".into(), PathBuf::from);
    // SAFETY: getuid takes nothing and cannot fail.
    root.join(format!("claude-{}", unsafe { libc::getuid() }))
}

/// The session of the Claude Code in a process group. `sessions/<pid>.json`
/// in Claude Code's folder names the session that each process shows now.
fn session(claude: &Path, group: i32) -> Option<String> {
    fs::read_dir(claude.join("sessions"))
        .ok()?
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|e| e == "json"))
        .filter(|path| {
            let pid = path
                .file_stem()
                .and_then(|name| name.to_str()?.parse().ok());
            // SAFETY: getpgid only reads the group of a process.
            pid.is_some_and(|pid: i32| pid > 0 && unsafe { libc::getpgid(pid) } == group)
        })
        .find_map(|path| {
            let record: Value = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
            Some(record["sessionId"].as_str()?.to_owned())
        })
}

/// The image of a marker. Waits up to a second for Claude Code to write it.
pub fn find(claude: &Path, folder: &Path, group: i32, number: u32) -> Result<PathBuf> {
    let end = Instant::now() + Duration::from_secs(1);
    loop {
        let found = look(claude, folder, group, number);
        if found.is_ok() || Instant::now() >= end {
            return found;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn look(claude: &Path, folder: &Path, group: i32, number: u32) -> Result<PathBuf> {
    let session = session(claude, group).context("Claude Code does not run in this pane")?;
    ensure!(
        session
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-'),
        "not a session"
    );
    let name = number.to_string();
    fs::read_dir(folder)?
        .flatten()
        .filter_map(|project| fs::read_dir(project.path().join(&session).join("images")).ok())
        .flat_map(|images| images.flatten())
        .map(|image| image.path())
        .find(|path| path.file_stem().is_some_and(|stem| stem == name.as_str()))
        .with_context(|| format!("image {number} not found"))
}

#[test]
fn a_marker_finds_the_image_of_the_session_in_its_own_pane() {
    let root = std::env::temp_dir().join(format!("canopy-pasted-{}", std::process::id()));
    let (claude, folder) = (root.join("claude"), root.join("tmp"));
    let image = |session: &str, name: &str| {
        let images = folder.join("-work-app").join(session).join("images");
        fs::create_dir_all(&images).unwrap();
        fs::write(images.join(name), []).unwrap();
        images.join(name)
    };
    let record = |pid: u32, session: &str| {
        fs::create_dir_all(claude.join("sessions")).unwrap();
        let text = serde_json::json!({"pid": pid, "sessionId": session}).to_string();
        fs::write(claude.join(format!("sessions/{pid}.json")), text).unwrap();
    };
    // SAFETY: getpgrp takes nothing and cannot fail.
    let group = unsafe { libc::getpgrp() };
    let at = |number| look(&claude, &folder, group, number).ok();

    // Another pane has an image of the same number.
    image("other", "2.png");
    record(1, "other");
    assert_eq!(at(2), None);

    let (second, twelfth) = (image("mine", "2.png"), image("mine", "12.jpg"));
    record(std::process::id(), "mine");
    assert_eq!((at(2), at(12), at(1)), (Some(second), Some(twelfth), None));

    // The marker of image 3 shows before its file is there.
    let third = std::thread::scope(|scope| {
        scope.spawn(|| {
            std::thread::sleep(Duration::from_millis(200));
            image("mine", "3.png")
        });
        find(&claude, &folder, group, 3).unwrap()
    });
    assert_eq!(at(3), Some(third));

    record(std::process::id(), "../-work-app/other");
    assert_eq!(at(2), None);
    fs::remove_dir_all(&root).unwrap();
}
