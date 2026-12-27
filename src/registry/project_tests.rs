//! Edit and delete of projects, with real shells: /bin/sh, and cmd.exe on
//! Windows.
use super::*;

/// A folder of this test with the folders `a`, `b` and `c` in it.
struct Folders(PathBuf);

impl Folders {
    fn new(label: &str) -> Result<Self> {
        let root = std::env::temp_dir().join(format!("canopy-{label}-{}", std::process::id()));
        for name in ["a", "b", "c"] {
            std::fs::create_dir_all(root.join(name))?;
        }
        Ok(Self(root))
    }

    /// The path of a folder as a project holds it.
    fn path(&self, name: &str) -> String {
        projects::directory(self.0.join(name).to_str().unwrap()).unwrap()
    }

    fn paths(&self, names: &[&str]) -> Vec<String> {
        names.iter().map(|name| self.path(name)).collect()
    }

    fn launch(&self) -> Launch {
        #[cfg(windows)]
        let shell =
            PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join(r"System32\cmd.exe");
        #[cfg(not(windows))]
        let shell = PathBuf::from("/bin/sh");
        Launch {
            shell,
            cwd: self.0.clone(),
        }
    }
}

impl Drop for Folders {
    fn drop(&mut self) {
        // A shell on Windows can hold its folder for a moment after it ends.
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn add(registry: &Registry, name: &str, folders: Vec<String>) -> Result<u32> {
    let name = name.to_owned();
    registry.project(1, ProjectActionV1::Add { name, folders })?;
    Ok(registry.projects(1)?.projects.last().unwrap().id)
}

fn open(registry: &Registry, project: u32, folder: u32) -> Result<u32> {
    let action = ProjectActionV1::Open { project, folder };
    Ok(registry.project(1, action)?.active)
}

/// Each pane of a window that is in a project, with its project and folder.
fn bound(registry: &Registry, window: u32) -> Vec<(u32, u32, u32)> {
    let bindings = registry.projects(window).unwrap().bindings;
    bindings
        .iter()
        .map(|b| (b.id, b.project, b.folder))
        .collect()
}

fn names(registry: &Registry) -> Vec<String> {
    let projects = registry.projects(1).unwrap().projects;
    projects.into_iter().map(|p| p.name).collect()
}

/// Every one of these panes of the window has a shell that answers.
fn running(registry: &Registry, window: u32, panes: &[u32]) -> Result<()> {
    for &pane in panes {
        let reply = registry.route(window, pane, RequestV1::Read { after: None })?;
        ensure!(
            matches!(reply, ReplyV1::Frame { .. }),
            "pane {pane} has no shell"
        );
    }
    Ok(())
}

fn close_all(registry: &Registry) -> Result<()> {
    let windows: Vec<u32> = registry
        .state
        .lock()
        .unwrap()
        .windows
        .keys()
        .copied()
        .collect();
    for window in windows {
        for session in registry.list(window)?.sessions {
            registry.apply(window, ActionV1::Close { id: session.id })?;
        }
    }
    Ok(())
}

#[test]
fn a_terminal_follows_its_folder_through_an_edit() -> Result<()> {
    let folders = Folders::new("edit-folders")?;
    let registry = Registry::open(folders.launch())?;
    let project = add(&registry, "Atlas", folders.paths(&["a", "b"]))?;
    let in_a = open(&registry, project, 0)?;
    let in_b = open(&registry, project, 1)?;
    let split = registry
        .apply(
            1,
            ActionV1::Create {
                target: Some(in_b),
                axis: Some("x".into()),
            },
        )?
        .active;

    let edited = folders.paths(&["c", "b", "a"]);
    registry.edit_project(1, project, "Atlas".into(), edited.clone())?;
    assert_eq!(registry.projects(1)?.projects[0].folders, edited);
    assert_eq!(
        bound(&registry, 1),
        [(in_a, project, 2), (in_b, project, 1), (split, project, 1)]
    );

    // The terminals of a folder that goes leave the project and run on.
    registry.edit_project(1, project, "Atlas".into(), folders.paths(&["a"]))?;
    assert_eq!(bound(&registry, 1), [(in_a, project, 0)]);
    running(&registry, 1, &[in_a, in_b, split])?;
    close_all(&registry)
}

#[test]
fn delete_moves_the_terminals_of_every_window_to_no_project() -> Result<()> {
    let folders = Folders::new("delete")?;
    let registry = Registry::open(folders.launch())?;
    let atlas = add(&registry, "Atlas", folders.paths(&["a"]))?;
    let here = open(&registry, atlas, 0)?;
    let there = open(&registry, atlas, 0)?;
    registry.apply(
        1,
        ActionV1::Move {
            id: there,
            window: 0,
            target: None,
        },
    )?;

    registry.delete_project(1, atlas)?;
    assert!(names(&registry).is_empty());
    assert_eq!(bound(&registry, 1), []);
    assert_eq!(bound(&registry, 2), []);
    running(&registry, 1, &[here])?;
    running(&registry, 2, &[there])?;
    assert!(folders.0.join("a").is_dir());

    // Another window can still hold the old list. The ID of the project
    // that is gone names no other project.
    let next = add(&registry, "Borealis", folders.paths(&["b"]))?;
    assert_ne!(next, atlas);
    assert!(open(&registry, atlas, 0).is_err());
    assert!(registry.delete_project(1, atlas).is_err());
    assert!(registry
        .edit_project(1, atlas, "Atlas".into(), vec![])
        .is_err());
    assert_eq!(names(&registry), ["Borealis"]);
    close_all(&registry)
}

#[test]
fn the_saved_workspace_after_a_delete_restores_the_right_project() -> Result<()> {
    let folders = Folders::new("delete-save")?;
    let registry = Registry::open(folders.launch())?;
    let atlas = add(&registry, "Atlas", folders.paths(&["a"]))?;
    let borealis = add(&registry, "Borealis", folders.paths(&["b"]))?;
    let gone = open(&registry, atlas, 0)?;
    let kept = open(&registry, borealis, 0)?;
    registry.delete_project(1, atlas)?;

    let profile = folders.0.join("profile");
    std::fs::create_dir(&profile)?;
    storage::save(&profile, &registry.saved())?;
    close_all(&registry)?;
    let saved = storage::load(&profile)?.context("nothing saved")?;
    let restored = Registry::restore_with_launch(&saved, folders.launch());
    assert_eq!(names(&restored), ["Borealis"]);
    let project = restored.projects(1)?.projects[0].id;
    assert_eq!(bound(&restored, 1), [(kept, project, 0)]);
    running(&restored, 1, &[gone, kept])?;
    close_all(&restored)
}

#[test]
fn a_rename_needs_no_folder_on_disk_and_a_name_of_its_own() -> Result<()> {
    let folders = Folders::new("rename-project")?;
    let registry = Registry::open(folders.launch())?;
    let paths = folders.paths(&["a", "b"]);
    let atlas = add(&registry, "Atlas", paths.clone())?;
    add(&registry, "Borealis", vec![])?;
    std::fs::remove_dir(folders.0.join("a"))?;
    let edit = |name: &str, folders: Vec<String>| {
        registry.edit_project(1, atlas, name.to_owned(), folders)
    };

    edit("Cedar", paths.clone())?;
    // The project keeps its place in the list.
    assert_eq!(names(&registry), ["Cedar", "Borealis"]);
    assert_eq!(registry.projects(1)?.projects[0].folders, paths);

    assert!(edit(" borealis ", paths.clone()).is_err());
    edit("CEDAR", paths.clone())?;
    // A folder that is new to the project is checked, as Add checks it.
    let missing = folders.0.join("missing").display().to_string();
    assert!(edit("Cedar", vec![paths[0].clone(), missing]).is_err());
    assert!(edit("Cedar", vec![paths[0].clone(), paths[0].clone()]).is_err());
    assert_eq!(names(&registry), ["CEDAR", "Borealis"]);
    assert_eq!(registry.projects(1)?.projects[0].folders, paths);
    close_all(&registry)
}

#[test]
fn a_closed_tab_of_a_deleted_project_reopens_in_its_folder_and_no_project() -> Result<()> {
    let folders = Folders::new("delete-reopen")?;
    let registry = Registry::open(folders.launch())?;
    let atlas = add(&registry, "Atlas", folders.paths(&["a"]))?;
    let tab = open(&registry, atlas, 0)?;
    registry.remember(1, tab)?;
    registry.apply(1, ActionV1::Close { id: tab })?;
    registry.delete_project(1, atlas)?;

    let (state, _) = registry.reopen(1)?.context("no tab came back")?;
    assert_eq!(bound(&registry, 1), []);
    running(&registry, 1, &[state.active])?;
    // The folder of a shell is known on macOS.
    #[cfg(target_os = "macos")]
    assert_eq!(
        registry.folder(1, state.active)?,
        Some(PathBuf::from(folders.path("a")))
    );
    close_all(&registry)
}

#[test]
fn a_tab_goes_to_a_project_and_back_with_its_shells() -> Result<()> {
    let folders = Folders::new("assign")?;
    let registry = Registry::open(folders.launch())?;
    let atlas = add(&registry, "Atlas", folders.paths(&["a", "b"]))?;
    let split = registry
        .apply(
            1,
            ActionV1::Create {
                target: Some(1),
                axis: Some("x".into()),
            },
        )?
        .active;

    // Both panes of the tab go, to the folder that was named.
    registry.assign(1, split, Some((atlas, Some(1))))?;
    assert_eq!(bound(&registry, 1), [(1, atlas, 1), (split, atlas, 1)]);
    running(&registry, 1, &[1, split])?;

    // A split of it starts in the project from then on.
    let action = ActionV1::Create {
        target: Some(1),
        axis: Some("y".into()),
    };
    let next = registry.apply(1, action)?.active;
    assert!(bound(&registry, 1).contains(&(next, atlas, 1)));

    registry.assign(1, 1, None)?;
    assert_eq!(bound(&registry, 1), []);
    running(&registry, 1, &[1, split, next])?;
    close_all(&registry)
}

#[test]
fn a_new_tab_is_in_the_project_of_the_pane_with_the_keyboard() -> Result<()> {
    let folders = Folders::new("new-tab")?;
    let registry = Registry::open(folders.launch())?;
    let atlas = add(&registry, "Atlas", folders.paths(&["a", "b"]))?;
    let new_tab = || -> Result<u32> {
        let action = ActionV1::Create {
            target: None,
            axis: None,
        };
        Ok(registry.apply(1, action)?.active)
    };
    let scratch = new_tab()?;
    assert_eq!(bound(&registry, 1), []);

    let in_b = open(&registry, atlas, 1)?;
    let next = new_tab()?;
    assert_eq!(bound(&registry, 1), [(in_b, atlas, 1), (next, atlas, 1)]);

    // From a tab of no project, a new tab is of no project.
    registry.apply(1, ActionV1::Select { id: scratch })?;
    let other = new_tab()?;
    assert_eq!(bound(&registry, 1), [(in_b, atlas, 1), (next, atlas, 1)]);
    running(&registry, 1, &[scratch, in_b, next, other])?;
    close_all(&registry)
}

#[test]
fn a_tab_with_no_folder_named_gets_the_folder_its_shell_is_in() -> Result<()> {
    let folders = Folders::new("assign-near")?;
    let registry = Registry::open(folders.launch())?;
    let all = add(&registry, "All", folders.paths(&["a", "b"]))?;
    let some = add(&registry, "Some", folders.paths(&["c", "b"]))?;
    let other = add(&registry, "Other", folders.paths(&["c"]))?;
    let in_b = open(&registry, all, 1)?;

    registry.assign(1, in_b, Some((some, None)))?;
    assert_eq!(bound(&registry, 1), [(in_b, some, 1)]);
    // Its shell is in no folder of this one.
    registry.assign(1, in_b, Some((other, None)))?;
    assert_eq!(bound(&registry, 1), [(in_b, other, 0)]);
    close_all(&registry)
}

#[test]
fn a_tab_stays_where_it_is_when_the_place_does_not_exist() -> Result<()> {
    let folders = Folders::new("assign-refused")?;
    let registry = Registry::open(folders.launch())?;
    let atlas = add(&registry, "Atlas", folders.paths(&["a"]))?;
    let pane = open(&registry, atlas, 0)?;
    let before = bound(&registry, 1);

    for (id, to) in [
        (pane, Some((atlas, Some(1)))),
        (pane, Some((99, None))),
        (99, Some((atlas, None))),
        (99, None),
    ] {
        assert!(registry.assign(1, id, to).is_err(), "{id} to {to:?}");
        assert_eq!(bound(&registry, 1), before);
    }
    close_all(&registry)
}

#[test]
fn a_project_with_no_folder_takes_the_folder_of_its_first_tab() -> Result<()> {
    let folders = Folders::new("assign-empty")?;
    let registry = Registry::open(folders.launch())?;
    let atlas = add(&registry, "Atlas", folders.paths(&["b"]))?;
    let bare = add(&registry, "Bare", vec![])?;
    let listed = || {
        let projects = registry.projects(1).unwrap().projects;
        projects.into_iter().find(|p| p.id == bare).unwrap().folders
    };
    let pane = open(&registry, atlas, 0)?;

    // A folder that it does not have, and a tab that does not exist, add none.
    assert!(registry.assign(1, pane, Some((bare, Some(0)))).is_err());
    assert!(registry.assign(1, 99, Some((bare, None))).is_err());
    assert!(listed().is_empty());

    registry.assign(1, pane, Some((bare, None)))?;
    assert_eq!(listed(), folders.paths(&["b"]));
    assert_eq!(bound(&registry, 1), [(pane, bare, 0)]);
    running(&registry, 1, &[pane])?;

    // The next tab finds that folder and adds no other.
    registry.assign(1, 1, Some((bare, None)))?;
    assert_eq!(listed(), folders.paths(&["b"]));
    assert_eq!(bound(&registry, 1), [(1, bare, 0), (pane, bare, 0)]);
    close_all(&registry)
}
