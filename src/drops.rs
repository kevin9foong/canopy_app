//! Files dropped on a window.
//!
//! The page cannot learn the path of a file that is dropped on it. The
//! window can, so it reports the drop, and the page types the paths into
//! the terminal under the pointer.
use serde::Serialize;
use std::{collections::HashMap, path::PathBuf, sync::Mutex};
use tauri::ipc::Channel;
use ts_rs::TS;

/// Files dropped on a window. The point is in the pixels of the page, from
/// its top left corner.
#[derive(Clone, Debug, PartialEq, Serialize, TS)]
pub struct DropV1 {
    pub paths: Vec<String>,
    pub x: f64,
    pub y: f64,
}

const MAX_PATHS: usize = 64;

/// The page of each window that asked for its drops.
#[derive(Default)]
pub struct Drops(Mutex<HashMap<u32, Channel<DropV1>>>);

impl Drops {
    pub fn watch(&self, window: u32, sink: Channel<DropV1>) {
        self.0.lock().unwrap().insert(window, sink);
    }

    pub fn forget(&self, window: u32) {
        self.0.lock().unwrap().remove(&window);
    }

    pub fn dropped(&self, window: u32, paths: &[PathBuf], x: f64, y: f64) {
        let Some(drop) = report(paths, x, y) else {
            return;
        };
        let mut sinks = self.0.lock().unwrap();
        // A page that has gone away, such as after a reload, cannot be told.
        if sinks
            .get(&window)
            .is_some_and(|sink| sink.send(drop).is_err())
        {
            sinks.remove(&window);
        }
    }
}

/// The paths that a terminal can type. A name with a control character,
/// such as a new line, would end the command line where it is typed, and a
/// name that is not Unicode cannot be typed at all.
fn report(paths: &[PathBuf], x: f64, y: f64) -> Option<DropV1> {
    let paths: Vec<String> = paths
        .iter()
        .filter_map(|path| path.to_str())
        .filter(|path| !path.is_empty() && !path.chars().any(char::is_control))
        .take(MAX_PATHS)
        .map(str::to_owned)
        .collect();
    (!paths.is_empty()).then_some(DropV1 { paths, x, y })
}

#[test]
fn bindings() {
    let source = format!(
        "// Generated from src/drops.rs\nexport {}\n",
        DropV1::decl()
    );
    if std::env::var_os("UPDATE_BINDINGS").is_some() {
        std::fs::write("src/drops.ts", &source).unwrap();
    }
    assert_eq!(
        std::fs::read_to_string("src/drops.ts")
            .unwrap()
            .replace("\r\n", "\n"),
        source
    );
}

#[test]
fn only_paths_that_a_terminal_can_type_are_reported() {
    let paths = |names: &[&str]| names.iter().map(PathBuf::from).collect::<Vec<_>>();
    assert_eq!(
        report(&paths(&["/tmp/a b.png", "/tmp/日本.md"]), 12.5, 40.0),
        Some(DropV1 {
            paths: vec!["/tmp/a b.png".into(), "/tmp/日本.md".into()],
            x: 12.5,
            y: 40.0,
        })
    );
    // A new line in a name would run what follows it as a command.
    assert_eq!(
        report(&paths(&["/tmp/a\necho x", "/tmp/ok"]), 0.0, 0.0).map(|drop| drop.paths),
        Some(vec!["/tmp/ok".to_owned()])
    );
    assert_eq!(report(&paths(&["/tmp/tab\there", ""]), 0.0, 0.0), None);
    assert_eq!(report(&[], 0.0, 0.0), None);
    let many: Vec<PathBuf> = (0..200)
        .map(|n| PathBuf::from(format!("/tmp/{n}")))
        .collect();
    assert_eq!(report(&many, 0.0, 0.0).unwrap().paths.len(), MAX_PATHS);
}
