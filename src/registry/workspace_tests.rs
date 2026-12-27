// Real shells on macOS, where the folder of the shell process is known.
use super::*;
use std::{
    os::unix::fs::PermissionsExt,
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

/// How long a test waits for something before it fails.
const BUDGET: Duration = Duration::from_secs(10);

struct Folder(PathBuf);

impl Folder {
    fn new(label: &str) -> Result<Self> {
        let path =
            std::env::temp_dir().join(format!("canopy-registry-{label}-{}", std::process::id()));
        std::fs::create_dir_all(&path)?;
        Ok(Self(path.canonicalize()?))
    }

    fn with(&self, name: &str) -> Result<PathBuf> {
        let path = self.0.join(name);
        std::fs::create_dir_all(&path)?;
        Ok(path)
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// A folder that no shell can enter while this is here.
struct Locked<'a>(&'a Path);

impl<'a> Locked<'a> {
    fn new(path: &'a Path) -> Result<Self> {
        std::fs::set_permissions(path, PermissionsExt::from_mode(0o000))?;
        Ok(Self(path))
    }
}

impl Drop for Locked<'_> {
    fn drop(&mut self) {
        let _ = std::fs::set_permissions(self.0, PermissionsExt::from_mode(0o755));
    }
}

fn launch(cwd: &Path) -> Launch {
    Launch {
        shell: "/bin/sh".into(),
        cwd: cwd.into(),
    }
}

fn tab(registry: &Registry, window: u32) -> Result<u32> {
    let state = registry.apply(
        window,
        ActionV1::Create {
            target: None,
            axis: None,
        },
    )?;
    Ok(state.active)
}

fn split(registry: &Registry, window: u32, target: u32, axis: &str) -> Result<u32> {
    let state = registry.apply(
        window,
        ActionV1::Create {
            target: Some(target),
            axis: Some(axis.into()),
        },
    )?;
    Ok(state.active)
}

fn select(registry: &Registry, window: u32, id: u32) -> Result<WindowStateV1> {
    registry.apply(window, ActionV1::Select { id })
}

fn close(registry: &Registry, window: u32, id: u32) -> Result<WindowStateV1> {
    registry.apply(window, ActionV1::Close { id })
}

fn shift(
    registry: &Registry,
    window: u32,
    id: u32,
    dest: u32,
    target: Option<u32>,
) -> Result<WindowStateV1> {
    registry.apply(
        window,
        ActionV1::Move {
            id,
            window: dest,
            target,
        },
    )
}

fn panes(tree: &Tree) -> Vec<u32> {
    let mut ids = vec![];
    tree.visit_ids(&mut |id| ids.push(id));
    ids
}

/// Closes a whole tab as the page does: it keeps the tab, and then it
/// closes its panes one after the other.
fn close_tab(registry: &Registry, window: u32, id: u32) -> Result<WindowStateV1> {
    registry.remember(window, id)?;
    let state = registry.list(window)?;
    let tab = state.groups.iter().find(|g| g.contains(id)).unwrap();
    for id in panes(tab) {
        close(registry, window, id)?;
    }
    registry.list(window)
}

fn reopen(registry: &Registry, window: u32) -> Result<WindowStateV1> {
    Ok(registry.reopen(window)?.context("no tab came back")?.0)
}

fn name(registry: &Registry, window: u32, id: u32) -> Result<Option<String>> {
    Ok(registry
        .titles(window)?
        .into_iter()
        .find(|title| title.id == id)
        .and_then(|title| title.name))
}

/// Waits for a state that comes by itself.
fn until(what: &str, done: impl Fn() -> bool) -> Result<()> {
    let start = Instant::now();
    while !done() {
        ensure!(start.elapsed() < BUDGET, "{what}");
        thread::sleep(Duration::from_millis(10));
    }
    Ok(())
}

fn cwd(registry: &Registry, id: u32) -> Option<PathBuf> {
    let entry = registry.state.lock().unwrap().sessions[&id].clone();
    entry.session.as_ref()?.cwd()
}

fn enter(registry: &Registry, window: u32, id: u32, dir: &Path) -> Result<()> {
    registry.route(
        window,
        id,
        RequestV1::Input {
            data: format!("cd '{}'\n", dir.display()),
        },
    )?;
    until("shell did not change folder", || {
        cwd(registry, id).as_deref() == Some(dir)
    })
}

fn project(registry: &Registry, label: &str, dir: &Path) -> Result<()> {
    registry.project(
        1,
        ProjectActionV1::Add {
            name: label.into(),
            folders: vec![dir.to_str().unwrap().into()],
        },
    )?;
    Ok(())
}

fn open_project(registry: &Registry, project: u32) -> Result<u32> {
    let state = registry.project(1, ProjectActionV1::Open { project, folder: 0 })?;
    Ok(state.active)
}

/// The first pane of each tab in the order that the strip shows: the
/// tabs of no project first, then those of each project, folder by folder.
/// This is `sections` in workspace.tsx.
fn strip(registry: &Registry, window: u32) -> Result<Vec<u32>> {
    let state = registry.list(window)?;
    let projects = registry.projects(window)?;
    let of = |tab: &Tree| {
        projects
            .bindings
            .iter()
            .find(|b| b.id == tab.leftmost())
            .map(|b| (b.project, b.folder))
    };
    let mut tabs: Vec<_> = state.groups.iter().map(|g| (of(g), g.leftmost())).collect();
    tabs.sort_by_key(|(place, _)| *place);
    Ok(tabs.into_iter().map(|(_, id)| id).collect())
}

#[test]
fn a_pane_moves_while_its_output_is_read() -> Result<()> {
    let root = Folder::new("reading")?;
    let registry = Registry::open(launch(&root.0))?;
    tab(&registry, 1)?;
    let entry = registry.state.lock().unwrap().sessions[&1].clone();
    let held = Arc::strong_count(&entry);
    let screen = entry.session.as_ref().unwrap().hold_screen();
    thread::scope(|scope| {
        // The read waits for the screen, as it does while the program prints.
        let read = scope.spawn(|| registry.route(1, 1, RequestV1::Read { after: None }));
        let started = until("no read started", || Arc::strong_count(&entry) > held);
        let (tell, told) = mpsc::channel();
        scope.spawn(|| {
            let tell = tell;
            tell.send(shift(&registry, 1, 1, 0, None))
        });
        // The move is done before the read ends. A call to the registry here
        // could wait with the move, and then this test would never fail.
        let moved = told.recv_timeout(BUDGET);
        drop(screen);
        assert!(read.join().unwrap().is_ok());
        started?;
        moved.context("the pane did not move")?
    })?;
    assert_eq!(registry.list(2)?.active, 1);
    Ok(())
}

#[test]
fn a_move_does_not_pass_a_new_size_from_the_old_window() -> Result<()> {
    let root = Folder::new("sizing")?;
    let registry = Registry::open(launch(&root.0))?;
    tab(&registry, 1)?;
    let entry = registry.state.lock().unwrap().sessions[&1].clone();
    let screen = entry.session.as_ref().unwrap().hold_screen();
    let mut passed = false;
    thread::scope(|scope| {
        let size = RequestV1::Resize { rows: 20, cols: 70 };
        let resized = scope.spawn(|| registry.route(1, 1, size));
        let started = until("no resize started", || entry.resizing.try_write().is_err());
        let moved = scope.spawn(|| shift(&registry, 1, 1, 0, None));
        // A move that does not wait is over in this time.
        let start = Instant::now();
        while start.elapsed().as_millis() < 200 && !passed {
            let state = registry.state.try_lock();
            passed = state.is_ok_and(|state| state.windows.len() == 2);
            thread::sleep(Duration::from_millis(5));
        }
        drop(screen);
        resized.join().unwrap()?;
        moved.join().unwrap()?;
        started
    })?;
    assert!(!passed, "the pane moved before its old window was done");
    Ok(())
}

#[test]
fn a_size_that_waited_for_a_move_does_not_reach_the_pane() -> Result<()> {
    let root = Folder::new("late-size")?;
    let registry = Arc::new(Registry::open(launch(&root.0))?);
    tab(&registry, 1)?;
    let entry = registry.state.lock().unwrap().sessions[&1].clone();
    let held = Arc::strong_count(&entry);
    // The move has the pane, and it is not over yet.
    let moving = entry.resizing.write().unwrap();
    // No thread is joined here, so a wait that never ends fails the test.
    let (tell, sized) = mpsc::channel();
    let asked = registry.clone();
    thread::spawn(move || {
        let size = RequestV1::Resize { rows: 20, cols: 70 };
        tell.send(asked.route(1, 1, size))
    });
    until("no resize started", || Arc::strong_count(&entry) > held)?;
    let (tell, moved) = mpsc::channel();
    let asked = registry.clone();
    thread::spawn(move || tell.send(asked.state.lock().unwrap().transfer(1, 1, 0, None)));
    let moved = moved.recv_timeout(BUDGET);
    drop(moving);
    let sized = sized.recv_timeout(BUDGET);
    moved.context("the pane did not move")??;
    let sized = sized.context("the resize did not end")?;
    ensure!(sized.is_err(), "the old window gave the pane a size");
    let size = entry.session.as_ref().unwrap().size();
    assert_eq!(size, crate::session::START);
    Ok(())
}

/// The move has the pane from the time that a resize lets go of it until
/// the pane is in its new window. A size from the old window that comes in
/// between is refused.
#[test]
fn a_move_keeps_the_pane_until_it_has_moved() -> Result<()> {
    let root = Folder::new("kept")?;
    let registry = Arc::new(Registry::open(launch(&root.0))?);
    tab(&registry, 1)?;
    let entry = registry.state.lock().unwrap().sessions[&1].clone();
    let held = Arc::strong_count(&entry);
    // A resize of the pane is under way.
    let resizing = entry.resizing.read().unwrap();
    let (tell, moved) = mpsc::channel();
    let mover = registry.clone();
    thread::spawn(move || tell.send(shift(&mover, 1, 1, 0, None).map(drop)));
    until("no move started", || Arc::strong_count(&entry) > held)?;
    // The move waits for the resize, and after it for the registry here.
    let asked = Instant::now();
    let state = loop {
        if let Ok(state) = registry.state.try_lock() {
            break state;
        }
        ensure!(
            asked.elapsed() < BUDGET,
            "the move has the registry while it waits for a resize"
        );
        thread::sleep(Duration::from_millis(10));
    };
    drop(resizing);
    let kept = until("the move let go of the pane before it moved", || {
        entry.resizing.try_read().is_err()
    });
    let (tell, sized) = mpsc::channel();
    let old = registry.clone();
    thread::spawn(move || {
        let size = RequestV1::Resize { rows: 20, cols: 70 };
        tell.send(old.route(1, 1, size))
    });
    drop(state);
    kept?;
    moved
        .recv_timeout(BUDGET)
        .context("the pane did not move")??;
    let sized = sized
        .recv_timeout(BUDGET)
        .context("the resize did not end")?;
    ensure!(sized.is_err(), "the old window gave the pane a size");
    let size = entry.session.as_ref().unwrap().size();
    assert_eq!(size, crate::session::START);
    Ok(())
}

#[test]
fn a_move_that_waits_for_a_resize_holds_up_no_other_pane() -> Result<()> {
    let root = Folder::new("stall")?;
    let registry = Registry::open(launch(&root.0))?;
    let other = tab(&registry, 1)?;
    let entry = registry.state.lock().unwrap().sessions[&1].clone();
    let held = Arc::strong_count(&entry);
    let screen = entry.session.as_ref().unwrap().hold_screen();
    thread::scope(|scope| {
        let size = RequestV1::Resize { rows: 20, cols: 70 };
        let resized = scope.spawn(|| registry.route(1, 1, size));
        let started = until("no resize started", || entry.resizing.try_write().is_err());
        let moved = scope.spawn(|| shift(&registry, 1, 1, 0, None));
        let waits = until("no move started", || Arc::strong_count(&entry) > held + 1);
        let (tell, told) = mpsc::channel();
        scope.spawn(|| {
            let tell = tell;
            tell.send(registry.route(1, other, RequestV1::Read { after: None }))
        });
        let read = told.recv_timeout(BUDGET);
        drop(screen);
        resized.join().unwrap()?;
        moved.join().unwrap()?;
        started.and(waits)?;
        read.context("a read of another pane waited for the move")?
    })?;
    assert_eq!(registry.windows(), [1, 2]);
    Ok(())
}

#[test]
fn a_request_behind_a_shell_start_that_hangs_gives_up() -> Result<()> {
    let root = Folder::new("hung-start")?;
    let registry = Registry::open(launch(&root.0))?;
    let second = tab(&registry, 1)?;
    close_tab(&registry, 1, second)?;
    let starting = registry.launch.lock().unwrap();
    let replies = thread::scope(|scope| {
        let (tell, told) = mpsc::channel();
        for request in [
            |registry: &Registry| tab(registry, 1),
            |registry: &Registry| split(registry, 1, 1, "x"),
            |registry: &Registry| Ok(reopen(registry, 1)?.active),
        ] {
            let (tell, registry) = (tell.clone(), &registry);
            scope.spawn(move || tell.send(request(registry)));
        }
        let replies: Vec<_> = (0..3).map(|_| told.recv_timeout(BUDGET)).collect();
        drop(starting);
        replies
    });
    for reply in replies {
        let reply = reply.context("a request still waits for the start")?;
        assert!(reply.is_err(), "a shell started beside the one that hangs");
    }
    // Each of them works once the start is over.
    split(&registry, 1, 1, "x")?;
    tab(&registry, 1)?;
    assert_eq!(reopen(&registry, 1)?.groups.len(), 3);
    Ok(())
}

#[test]
fn a_tab_kept_before_another_closed_comes_back_in_its_place() -> Result<()> {
    let root = Folder::new("kept-first")?;
    let registry = Registry::open(launch(&root.0))?;
    let second = tab(&registry, 1)?;
    let third = tab(&registry, 1)?;
    for (id, label) in [(1, "A"), (second, "B"), (third, "C")] {
        registry.rename(1, id, label)?;
    }
    // B is kept first, and A closes before B does.
    registry.remember(1, second)?;
    close_tab(&registry, 1, 1)?;
    close(&registry, 1, second)?;
    reopen(&registry, 1)?;
    let state = reopen(&registry, 1)?;
    let mut names = Vec::new();
    for group in &state.groups {
        names.push(name(&registry, 1, group.leftmost())?);
    }
    assert_eq!(names, ["A", "B", "C"].map(|label| Some(label.to_string())));
    Ok(())
}

#[test]
fn no_shell_starts_after_quit() -> Result<()> {
    let root = Folder::new("after-quit")?;
    let registry = Registry::open(launch(&root.0))?;
    let second = tab(&registry, 1)?;
    close_tab(&registry, 1, second)?;
    registry.shutdown();
    assert!(tab(&registry, 1).is_err(), "a new tab started a shell");
    assert!(
        split(&registry, 1, 1, "x").is_err(),
        "a split started a shell"
    );
    assert!(
        registry.reopen(1).is_err(),
        "a reopened tab started a shell"
    );
    Ok(())
}

#[test]
fn quit_does_not_wait_for_a_shell_start_that_hangs() -> Result<()> {
    let root = Folder::new("hung-quit")?;
    let registry = Registry::open(launch(&root.0))?;
    let starting = registry.launch.lock().unwrap();
    let done = thread::scope(|scope| {
        let (tell, told) = mpsc::channel();
        let registry = &registry;
        scope.spawn(move || {
            registry.shutdown();
            tell.send(())
        });
        let done = told.recv_timeout(BUDGET);
        drop(starting);
        done
    });
    done.context("Quit still waits for the start")?;
    until("the shell of the first pane ends", || {
        registry
            .list(1)
            .is_ok_and(|state| state.sessions.iter().all(|s| s.ended))
    })
}

#[test]
fn a_new_tab_waits_for_a_shell_that_starts_in_another_window() -> Result<()> {
    let root = Folder::new("starting")?;
    let registry = Registry::open(launch(&root.0))?;
    let second = tab(&registry, 1)?;
    close_tab(&registry, 1, second)?;
    let starting = registry.launch.lock().unwrap();
    thread::scope(|scope| {
        let opened = scope.spawn(|| tab(&registry, 1));
        let reopened = scope.spawn(|| registry.reopen(1));
        // A request that gives up does so at once. One that waits shows no
        // sign of it, so this goes on after a moment.
        let start = Instant::now();
        while start.elapsed().as_millis() < 200 && !(opened.is_finished() || reopened.is_finished())
        {
            thread::sleep(Duration::from_millis(5));
        }
        drop(starting);
        opened.join().unwrap()?;
        reopened.join().unwrap()
    })?;
    assert_eq!(registry.list(1)?.groups.len(), 3);
    Ok(())
}

#[test]
fn closing_a_tab_shows_the_tab_beside_it_in_the_strip() -> Result<()> {
    let root = Folder::new("beside")?;
    let registry = Registry::open(launch(&root.0))?;
    project(&registry, "Demo", &root.with("demo")?)?;
    let demo = open_project(&registry, 1)?;
    select(&registry, 1, 1)?;
    let (second, third) = (tab(&registry, 1)?, tab(&registry, 1)?);
    assert_eq!(strip(&registry, 1)?, [1, second, third, demo]);
    select(&registry, 1, 1)?;
    let state = close_tab(&registry, 1, 1)?;
    assert_eq!(strip(&registry, 1)?, [second, third, demo]);
    assert_eq!(
        state.active, second,
        "the tab after the closed one is {second}, and the project tab {demo} is last"
    );
    Ok(())
}

#[test]
fn the_tabs_of_one_folder_are_together_in_the_strip() -> Result<()> {
    let root = Folder::new("folders")?;
    let registry = Registry::open(launch(&root.0))?;
    let folders = ["web", "api"].map(|name| root.with(name).unwrap());
    registry.project(
        1,
        ProjectActionV1::Add {
            name: "Demo".into(),
            folders: folders.map(|path| path.to_str().unwrap().into()).into(),
        },
    )?;
    let open = |folder| -> Result<u32> {
        let action = ProjectActionV1::Open { project: 1, folder };
        Ok(registry.project(1, action)?.active)
    };
    let (web, api, second) = (open(0)?, open(1)?, open(0)?);
    assert_eq!(strip(&registry, 1)?, [1, web, second, api]);
    // The tab after the closed one is in its folder, though another opened
    // between them.
    select(&registry, 1, web)?;
    assert_eq!(close_tab(&registry, 1, web)?.active, second);
    Ok(())
}

#[test]
fn a_folder_that_no_shell_can_enter_does_not_stop_reopen() -> Result<()> {
    let root = Folder::new("locked")?;
    let (home, near) = (root.with("home")?, root.with("near")?);
    let locked = root.with("near/locked")?;
    let registry = Registry::open(launch(&home))?;
    let (older, newer) = (tab(&registry, 1)?, tab(&registry, 1)?);
    enter(&registry, 1, newer, &locked)?;
    close_tab(&registry, 1, older)?;
    close_tab(&registry, 1, newer)?;
    let _locked = Locked::new(&locked)?;
    // The shell starts in the nearest folder that lets it in.
    let state = reopen(&registry, 1)?;
    assert_eq!(cwd(&registry, state.active), Some(near));
    let state = reopen(&registry, 1)?;
    assert_eq!(cwd(&registry, state.active), Some(home));
    assert_eq!(state.groups.len(), 3);
    Ok(())
}

#[test]
fn a_project_pane_near_a_locked_folder_stays_inside_its_project() -> Result<()> {
    let root = Folder::new("locked-project")?;
    let demo = root.with("demo")?;
    let locked = root.with("demo/api/locked")?;
    let registry = Registry::open(launch(&root.0))?;
    project(&registry, "Demo", &demo)?;
    let pane = open_project(&registry, 1)?;
    enter(&registry, 1, pane, &locked)?;
    {
        let _locked = Locked::new(&locked)?;
        let other = split(&registry, 1, pane, "x")?;
        assert_eq!(cwd(&registry, other), Some(root.0.join("demo/api")));
        close(&registry, 1, other)?;
    }
    close_tab(&registry, 1, pane)?;
    // No shell can enter the project itself, so the tab leaves it.
    let _locked = Locked::new(&demo)?;
    let state = reopen(&registry, 1)?;
    assert_eq!(cwd(&registry, state.active), Some(root.0.clone()));
    assert!(registry.projects(1)?.bindings.is_empty());
    Ok(())
}

#[test]
fn a_shell_at_the_root_of_the_disk_comes_back_there() -> Result<()> {
    let root = Folder::new("root")?;
    let registry = Registry::open(launch(&root.0))?;
    enter(&registry, 1, 1, Path::new("/"))?;
    let other = tab(&registry, 1)?;
    assert_eq!(cwd(&registry, other), Some("/".into()));
    Ok(())
}

#[test]
fn a_pane_whose_folder_no_shell_can_enter_gets_a_shell_at_launch() -> Result<()> {
    let root = Folder::new("locked-launch")?;
    let locked = root.with("locked")?;
    let registry = Registry::open(launch(&root.0))?;
    enter(&registry, 1, 1, &locked)?;
    let saved = registry.saved();
    registry.shutdown();
    let _locked = Locked::new(&locked)?;
    let restored = Registry::restore_with_launch(&saved, launch(&root.with("home")?));
    assert_eq!(cwd(&restored, 1), Some(root.0.clone()));
    Ok(())
}

#[test]
fn a_new_tab_opens_beside_a_shell_in_a_folder_no_shell_can_enter() -> Result<()> {
    let root = Folder::new("locked-new")?;
    let locked = root.with("locked")?;
    let registry = Registry::open(launch(&root.0))?;
    enter(&registry, 1, 1, &locked)?;
    let _locked = Locked::new(&locked)?;
    let opened = tab(&registry, 1)?;
    assert_eq!(cwd(&registry, opened), Some(root.0.clone()));
    Ok(())
}

#[test]
fn a_new_tab_of_a_project_starts_where_the_pane_is() -> Result<()> {
    let root = Folder::new("new-in-project")?;
    let home = root.with("web")?;
    let deep = root.with("web/src")?;
    let registry = Registry::open(launch(&root.0))?;
    project(&registry, "Web", &home)?;
    let pane = open_project(&registry, 1)?;
    enter(&registry, 1, pane, &deep)?;
    let beside = tab(&registry, 1)?;
    assert_eq!(cwd(&registry, beside), Some(deep));
    // As for a split, a shell of a project starts inside the project.
    enter(&registry, 1, beside, &root.0)?;
    let inside = tab(&registry, 1)?;
    assert_eq!(cwd(&registry, inside), Some(home));
    assert_eq!(strip(&registry, 1)?, [1, pane, beside, inside]);
    assert_eq!(registry.projects(1)?.bindings.len(), 3);
    Ok(())
}

#[test]
fn a_new_tab_opens_when_the_folder_of_its_project_is_gone() -> Result<()> {
    let root = Folder::new("new-gone")?;
    let home = root.with("web")?;
    let registry = Registry::open(launch(&root.0))?;
    project(&registry, "Web", &home)?;
    let pane = open_project(&registry, 1)?;
    std::fs::remove_dir(&home)?;
    let opened = tab(&registry, 1)?;
    assert_eq!(cwd(&registry, opened), Some(root.0.clone()));
    let bindings = registry.projects(1)?.bindings;
    assert_eq!(bindings.iter().map(|b| b.id).collect::<Vec<_>>(), [pane]);
    // A folder that the person chose by name still says that it is gone.
    assert!(open_project(&registry, 1).is_err());
    Ok(())
}

#[test]
fn a_project_pane_keeps_its_folder_over_a_launch_without_the_project() -> Result<()> {
    let root = Folder::new("drive")?;
    let drive = root.with("drive")?;
    let deep = root.with("drive/api")?;
    let registry = Registry::open(launch(&root.0))?;
    project(&registry, "Drive", &drive)?;
    let pane = open_project(&registry, 1)?;
    enter(&registry, 1, pane, &deep)?;
    let saved = registry.saved();
    registry.shutdown();
    // The drive is not there at one launch, and it is back at the next.
    let away = root.0.join("away");
    std::fs::rename(&drive, &away)?;
    let without = Registry::restore_with_launch(&saved, launch(&root.0));
    assert!(without.list(1)?.sessions.iter().any(|s| s.ended));
    let saved = without.saved();
    without.shutdown();
    std::fs::rename(&away, &drive)?;
    let back = Registry::restore_with_launch(&saved, launch(&root.0));
    assert_eq!(cwd(&back, pane), Some(deep));
    Ok(())
}

#[test]
fn a_reopened_tab_gives_the_keyboard_to_the_pane_that_had_it() -> Result<()> {
    let root = Folder::new("keyboard")?;
    let registry = Registry::open(launch(&root.0))?;
    let other = split(&registry, 1, 1, "x")?;
    tab(&registry, 1)?;
    select(&registry, 1, other)?;
    close_tab(&registry, 1, other)?;
    let state = reopen(&registry, 1)?;
    assert_eq!(
        state.active,
        state.groups[0].rightmost(),
        "the right pane had the keyboard when the tab closed"
    );
    Ok(())
}

#[test]
fn a_reopened_tab_is_between_its_neighbours_when_a_tab_before_it_ended() -> Result<()> {
    let root = Folder::new("fewer")?;
    let registry = Registry::open(launch(&root.0))?;
    let (second, third) = (tab(&registry, 1)?, tab(&registry, 1)?);
    close_tab(&registry, 1, second)?;
    // The shell of the first tab exits. That tab is not remembered.
    close(&registry, 1, 1)?;
    let state = reopen(&registry, 1)?;
    assert_eq!(
        state.groups,
        [Tree::Leaf(state.active), Tree::Leaf(third)],
        "the closed tab was before {third}"
    );
    Ok(())
}

#[test]
fn closed_tabs_keep_their_places_when_a_tab_after_them_ended() -> Result<()> {
    let root = Folder::new("places")?;
    let registry = Registry::open(launch(&root.0))?;
    for _ in 0..3 {
        tab(&registry, 1)?;
    }
    for id in 1..=4 {
        registry.rename(1, id, &format!("tab {id}"))?;
    }
    close_tab(&registry, 1, 3)?;
    close_tab(&registry, 1, 2)?;
    // The last tab exits, and a new one takes its place in the strip.
    close(&registry, 1, 4)?;
    let next = tab(&registry, 1)?;
    registry.rename(1, next, "new")?;
    reopen(&registry, 1)?;
    let state = reopen(&registry, 1)?;
    let names: Vec<_> = state
        .groups
        .iter()
        .map(|g| name(&registry, 1, g.leftmost()).unwrap().unwrap())
        .collect();
    assert_eq!(names, ["tab 1", "tab 2", "tab 3", "new"]);
    Ok(())
}

#[test]
fn a_closed_project_tab_comes_back_to_its_place_and_project() -> Result<()> {
    let root = Folder::new("project-tab")?;
    let deep = root.with("demo/api")?;
    let registry = Registry::open(launch(&root.0))?;
    project(&registry, "Demo", &root.0.join("demo"))?;
    let first = open_project(&registry, 1)?;
    select(&registry, 1, 1)?;
    tab(&registry, 1)?;
    let second = open_project(&registry, 1)?;
    enter(&registry, 1, first, &deep)?;
    split(&registry, 1, first, "y")?;
    registry.rename(1, first, "api")?;
    let before = strip(&registry, 1)?;
    close_tab(&registry, 1, first)?;
    let state = reopen(&registry, 1)?;
    let after = strip(&registry, 1)?;
    assert_eq!(after.len(), before.len());
    let index = before.iter().position(|id| *id == first).unwrap();
    assert_eq!(after[index], state.groups[1].leftmost());
    assert_eq!(state.active, state.groups[1].rightmost());
    assert_eq!(after.last(), Some(&second));
    let tab = &state.groups[1];
    for id in panes(tab) {
        assert_eq!(cwd(&registry, id), Some(deep.clone()));
        assert_eq!(name(&registry, 1, id)?.as_deref(), Some("api"));
    }
    assert_eq!(registry.projects(1)?.bindings.len(), 3);
    Ok(())
}

#[test]
fn reopen_in_an_empty_window_and_after_fewer_tabs() -> Result<()> {
    let root = Folder::new("empty")?;
    let registry = Registry::open(launch(&root.0))?;
    let (second, third) = (tab(&registry, 1)?, tab(&registry, 1)?);
    registry.rename(1, third, "third")?;
    close_tab(&registry, 1, third)?;
    close(&registry, 1, second)?;
    let state = close(&registry, 1, 1)?;
    assert_eq!((state.active, state.groups.len()), (0, 0));
    assert!(registry.saved().focused == 1);
    let state = reopen(&registry, 1)?;
    assert_eq!(state.groups, [Tree::Leaf(state.active)]);
    assert_eq!(name(&registry, 1, state.active)?.as_deref(), Some("third"));
    // An empty window can also start a new tab after all is closed again.
    close(&registry, 1, state.active)?;
    assert!(registry.reopen(1)?.is_none());
    let next = tab(&registry, 1)?;
    assert_eq!(registry.list(1)?.groups, [Tree::Leaf(next)]);
    Ok(())
}

#[test]
fn closed_tabs_belong_to_the_window_that_closed_them() -> Result<()> {
    let root = Folder::new("windows")?;
    let registry = Registry::open(launch(&root.0))?;
    let (second, third) = (tab(&registry, 1)?, tab(&registry, 1)?);
    shift(&registry, 1, third, 0, None)?;
    let other = *registry.windows().last().unwrap();
    close_tab(&registry, 1, second)?;
    assert!(registry.reopen(other)?.is_none());
    close_tab(&registry, other, third)?;
    assert_eq!(registry.list(other)?.groups.len(), 0);
    assert_eq!(reopen(&registry, other)?.groups.len(), 1);
    assert_eq!(reopen(&registry, 1)?.groups.len(), 2);
    // The other window closes with its shells left running. It comes
    // back with its tabs and no closed ones.
    close_tab(&registry, 1, 1)?;
    registry.destroyed(other);
    assert_eq!(registry.windows(), [1, other]);
    assert_eq!(registry.list(other)?.groups.len(), 1);
    assert_eq!(reopen(&registry, 1)?.groups.len(), 2);
    // Ids that are gone or of another window do nothing.
    assert!(registry.remember(1, third).is_err());
    assert!(registry.remember(9, 1).is_err());
    assert!(registry.reopen(9).is_err());
    assert!(close(&registry, 1, third).is_err());
    assert!(select(&registry, 1, 0).is_err());
    Ok(())
}

#[test]
fn reopen_at_the_session_limit_keeps_the_tab_for_later() -> Result<()> {
    let root = Folder::new("limit")?;
    let registry = Registry::open(launch(&root.0))?;
    let kept = tab(&registry, 1)?;
    split(&registry, 1, kept, "x")?;
    close_tab(&registry, 1, kept)?;
    while registry.list(1)?.sessions.len() < MAX_SESSIONS - 1 {
        tab(&registry, 1)?;
    }
    assert!(registry.reopen(1).is_err());
    assert!(registry.reopen(1).is_err());
    assert_eq!(registry.list(1)?.sessions.len(), MAX_SESSIONS - 1);
    close(&registry, 1, 1)?;
    let state = reopen(&registry, 1)?;
    assert_eq!(state.sessions.len(), MAX_SESSIONS);
    // The tab before it is gone, so it is the first one now.
    assert_eq!(panes(&state.groups[0]).len(), 2);
    Ok(())
}

#[test]
fn a_new_window_leaves_the_first_one_as_it_was() -> Result<()> {
    let root = Folder::new("new-window")?;
    let deep = root.with("deep")?;
    let registry = Registry::open(launch(&root.0))?;
    let second = tab(&registry, 1)?;
    let pane = split(&registry, 1, second, "x")?;
    select(&registry, 1, second)?;
    select(&registry, 1, 1)?;
    enter(&registry, 1, 1, &deep)?;
    let before = registry.list(1)?.groups;
    // Command+N as the page does it.
    let id = tab(&registry, 1)?;
    shift(&registry, 1, id, 0, None)?;
    let state = select(&registry, 1, 1)?;
    assert_eq!((state.active, state.groups), (1, before));
    let other = *registry.windows().last().unwrap();
    assert_eq!(registry.list(other)?.active, id);
    assert_eq!(cwd(&registry, id), Some(deep));
    assert!(registry.accept_focus(other, id));
    assert!(!registry.accept_focus(other, id));
    // The first tab closes, and the next one has the pane it used last.
    assert_eq!(close(&registry, 1, 1)?.active, second);
    assert_ne!(second, pane);
    Ok(())
}

#[test]
fn a_name_stays_with_its_tab_through_splits_moves_and_windows() -> Result<()> {
    let root = Folder::new("names")?;
    let registry = Registry::open(launch(&root.0))?;
    registry.rename(1, 1, "work")?;
    let right = split(&registry, 1, 1, "x")?;
    let below = split(&registry, 1, right, "y")?;
    // The first pane leaves for a window of its own.
    shift(&registry, 1, 1, 0, None)?;
    let other = *registry.windows().last().unwrap();
    assert_eq!(name(&registry, other, 1)?, None);
    for id in [right, below] {
        assert_eq!(name(&registry, 1, id)?.as_deref(), Some("work"));
    }
    registry.rename(other, 1, "alone")?;
    // It comes back beside a pane of the named tab.
    shift(&registry, other, 1, 1, Some(below))?;
    assert_eq!(name(&registry, 1, 1)?.as_deref(), Some("work"));
    assert_eq!(registry.list(other)?.active, 0);
    // The named tab, now one pane at a time, moves to a new window whole.
    close(&registry, 1, right)?;
    close(&registry, 1, 1)?;
    shift(&registry, 1, below, 0, None)?;
    let third = *registry.windows().last().unwrap();
    assert_eq!(name(&registry, third, below)?.as_deref(), Some("work"));
    assert_eq!(registry.list(1)?.active, 0);
    // The closed names do not stay in the saved file.
    let saved = registry.saved();
    assert_eq!(saved.names.len(), 1);
    storage::save(&root.0, &saved)?;
    Ok(())
}

#[test]
fn the_whole_workspace_comes_back_after_a_quit() -> Result<()> {
    let root = Folder::new("quit")?;
    let (a, b) = (root.with("a")?, root.with("b b")?);
    let registry = Registry::open(launch(&root.0))?;
    project(&registry, "Demo", &a)?;
    let demo = open_project(&registry, 1)?;
    select(&registry, 1, 1)?;
    let top = tab(&registry, 1)?;
    let below = split(&registry, 1, top, "y")?;
    let right = split(&registry, 1, below, "x")?;
    enter(&registry, 1, top, &a)?;
    enter(&registry, 1, right, &b)?;
    registry.rename(1, top, "servers")?;
    let mut tree = registry.list(1)?.groups[2].clone();
    let Tree::Branch { ratio, .. } = &mut tree else {
        panic!("no split")
    };
    *ratio = 1. / 3.;
    registry.apply(1, ActionV1::Resize { tree })?;
    registry.reorder(1, top, -1)?;
    let lone = tab(&registry, 1)?;
    enter(&registry, 1, lone, &b)?;
    shift(&registry, 1, lone, 0, None)?;
    let other = *registry.windows().last().unwrap();
    registry.rename(other, lone, "logs")?;
    select(&registry, 1, below)?;
    close_tab(&registry, 1, demo)?;
    // The folder of the active pane is gone at the next launch.
    let gone = root.with("gone")?;
    enter(&registry, 1, below, &gone)?;
    let mut saved = registry.saved();
    saved.focused = other;
    storage::save(&root.0, &saved)?;
    let shown: Vec<_> = [1, other]
        .iter()
        .map(|w| registry.list(*w))
        .collect::<Result<_>>()?;
    registry.shutdown();
    std::fs::remove_dir(&gone)?;

    let saved = storage::load(&root.0)?.context("nothing saved")?;
    assert_eq!(saved.focused, other);
    let back = Registry::restore_with_launch(&saved, launch(&root.0));
    assert_eq!(back.windows(), [1, other]);
    for before in shown {
        let after = back.list(before.window)?;
        assert_eq!((after.active, after.groups), (before.active, before.groups));
        assert!(after.sessions.iter().all(|s| !s.ended));
    }
    assert_eq!(cwd(&back, top), Some(a));
    assert_eq!(cwd(&back, right), Some(b.clone()));
    assert_eq!(cwd(&back, lone), Some(b));
    assert_eq!(cwd(&back, below), Some(root.0.clone()));
    for id in [top, below, right] {
        assert_eq!(name(&back, 1, id)?.as_deref(), Some("servers"));
    }
    assert_eq!(name(&back, other, lone)?.as_deref(), Some("logs"));
    // Closed tabs are gone, and new ids do not meet old ones.
    assert!(back.reopen(1)?.is_none());
    assert_eq!(tab(&back, 1)?, lone + 1);
    shift(&back, 1, lone + 1, 0, None)?;
    assert_eq!(back.windows(), [1, other, other + 1]);
    Ok(())
}

#[test]
fn no_empty_window_comes_back_beside_one_with_tabs() -> Result<()> {
    let root = Folder::new("empty-first")?;
    let registry = Registry::open(launch(&root.0))?;
    // The only tab of the first window moves out. The window stays while
    // it is open, and a press of the Dock icon does not open it again.
    shift(&registry, 1, 1, 0, None)?;
    assert_eq!(registry.windows(), [1, 2]);
    assert_eq!(registry.to_show(), [2]);
    let empty = registry.saved();
    registry.destroyed(1);
    assert_eq!(registry.windows(), [2]);
    // With no tab left at all, there is still a window to open.
    close(&registry, 2, 1)?;
    registry.destroyed(2);
    assert_eq!(registry.to_show(), [2]);
    tab(&registry, 2)?;
    for saved in [empty, registry.saved()] {
        storage::save(&root.0, &saved)?;
        let saved = storage::load(&root.0)?.context("nothing saved")?;
        let back = Registry::restore_with_launch(&saved, launch(&root.0));
        assert_eq!(back.windows(), [2]);
        assert_eq!(back.to_show(), [2]);
    }
    Ok(())
}

#[test]
fn a_launch_with_no_tab_left_starts_a_shell() -> Result<()> {
    let root = Folder::new("no-tab")?;
    let registry = Registry::open(launch(&root.0))?;
    project(&registry, "Demo", &root.with("demo")?)?;
    shift(&registry, 1, 1, 0, None)?;
    close(&registry, 2, 1)?;
    let back = Registry::restore_with_launch(&registry.saved(), launch(&root.0));
    assert_eq!(back.windows(), [1]);
    let state = back.list(1)?;
    assert_eq!(state.groups, [Tree::Leaf(state.active)]);
    assert!(!state.sessions[0].ended);
    assert_eq!(cwd(&back, state.active), Some(root.0.clone()));
    assert_eq!(back.projects(1)?.projects.len(), 1);
    Ok(())
}

#[test]
fn as_many_windows_as_can_open_can_be_saved() -> Result<()> {
    let root = Folder::new("windows-limit")?;
    let registry = Registry::open(launch(&root.0))?;
    shift(&registry, 1, 1, 0, None)?;
    registry.destroyed(1);
    while let Ok(id) = tab(&registry, 2) {
        if shift(&registry, 2, id, 0, None).is_err() {
            break;
        }
    }
    storage::save(&root.0, &registry.saved())
}

#[test]
fn a_tab_gives_the_pane_it_used_last_after_a_restart() -> Result<()> {
    let root = Folder::new("used")?;
    let registry = Registry::open(launch(&root.0))?;
    let right = split(&registry, 1, 1, "x")?;
    let next = tab(&registry, 1)?;
    let saved = registry.saved();
    // With no restart the close goes back to the right pane.
    assert_eq!(close(&registry, 1, next)?.active, right);
    registry.shutdown();
    storage::save(&root.0, &saved)?;
    let saved = storage::load(&root.0)?.context("nothing saved")?;
    let back = Registry::restore_with_launch(&saved, launch(&root.0));
    // The page is new too, and learns it from the registry.
    assert_eq!(back.list(1)?.used, Some(vec![right, next]));
    assert_eq!(close(&back, 1, next)?.active, right);
    Ok(())
}

/// Makes many changes in a row, from a seed, and looks after each one
/// at what must hold for every workspace.
fn walk(seed: u64, steps: usize) -> Result<()> {
    let root = Folder::new(&format!("walk-{seed}"))?;
    let registry = Registry::open(launch(&root.0))?;
    for label in ["one", "two"] {
        project(&registry, label, &root.with(label)?)?;
    }
    let mut random = seed;
    let mut next = |limit: usize| {
        random ^= random << 13;
        random ^= random >> 7;
        random ^= random << 17;
        (random % limit as u64) as usize
    };
    let mut trail = vec![];
    for step in 0..steps {
        let windows = registry.windows();
        let window = windows[next(windows.len())];
        let state = registry.list(window)?;
        let ids: Vec<u32> = state.groups.iter().flat_map(panes).collect();
        let kind = next(12);
        let pick = (!ids.is_empty()).then(|| ids[next(ids.len())]);
        let full = registry.state.lock().unwrap().sessions.len() >= 12;
        let what = format!("{step}: kind {kind} window {window} pane {pick:?}");
        trail.push(what.clone());
        let ran: Result<()> = match (kind, pick) {
            (0, _) if !full => tab(&registry, window).map(drop),
            (1 | 2, Some(id)) if !full => {
                split(&registry, window, id, ["x", "y"][next(2)]).map(drop)
            }
            (3, _) if !full => registry
                .project(
                    window,
                    ProjectActionV1::Open {
                        project: next(2) as u32 + 1,
                        folder: 0,
                    },
                )
                .map(drop),
            (4, Some(id)) => select(&registry, window, id).map(drop),
            (5, Some(id)) => close(&registry, window, id).map(drop),
            (6, Some(id)) => {
                let index = state.groups.iter().position(|g| g.contains(id)).unwrap();
                let label = name(&registry, window, id)?;
                let bindings = registry.projects(window)?.bindings.len();
                close_tab(&registry, window, id)?;
                let again = reopen(&registry, window)?;
                let tab = &again.groups[index];
                let used = state.used.context("no order of use")?;
                let old = panes(&state.groups[index]);
                let last = used
                    .iter()
                    .rev()
                    .find_map(|p| old.iter().position(|o| o == p));
                ensure!(
                    again.active == panes(tab)[last.unwrap_or(0)],
                    "{what}: active"
                );
                for pane in panes(tab) {
                    ensure!(name(&registry, window, pane)? == label, "{what}: name");
                }
                ensure!(
                    registry.projects(window)?.bindings.len() == bindings,
                    "{what}: project"
                );
                ensure!(again.groups.len() == state.groups.len(), "{what}: count");
                let mut rest = state.groups.clone();
                let mut now = again.groups.clone();
                rest.remove(index);
                now.remove(index);
                ensure!(rest == now, "{what}: another tab changed");
                Ok(())
            }
            (7, Some(id)) => registry
                .rename(window, id, ["", "a", "b", "c"][next(4)])
                .map(drop),
            (8, Some(id)) => {
                // A tab at the edge of its section has nowhere to go.
                let _ = registry.reorder(window, id, [-1, 1][next(2)]);
                Ok(())
            }
            (9, Some(id)) => {
                let dest = windows[next(windows.len())];
                shift(&registry, window, id, dest, None).map(drop)
            }
            (10, Some(id)) => {
                let dest = windows[next(windows.len())];
                let there: Vec<u32> = registry.list(dest)?.groups.iter().flat_map(panes).collect();
                if !there.is_empty() {
                    // Another project or the pane itself refuses.
                    let _ = shift(&registry, window, id, dest, Some(there[next(there.len())]));
                }
                Ok(())
            }
            (11, Some(id)) if windows.len() < 4 => shift(&registry, window, id, 0, None).map(drop),
            _ => {
                registry.destroyed(window);
                Ok(())
            }
        };
        let context = || {
            format!(
                "seed {seed}, {}",
                trail[trail.len().saturating_sub(4)..].join(" | ")
            )
        };
        ran.with_context(context)?;
        let mut seen = vec![];
        for window in registry.windows() {
            let state = registry.list(window)?;
            let bindings = registry.projects(window)?.bindings;
            let ids: Vec<u32> = state.groups.iter().flat_map(panes).collect();
            ensure!(
                if ids.is_empty() {
                    state.active == 0
                } else {
                    ids.contains(&state.active)
                },
                "active {}: {}",
                state.active,
                context()
            );
            ensure!(state.sessions.len() == ids.len(), "sessions: {}", context());
            for tab in &state.groups {
                let of = |id: u32| {
                    let bound = bindings.iter().find(|b| b.id == id).map(|b| b.project);
                    (name(&registry, window, id).unwrap(), bound)
                };
                let first = of(tab.leftmost());
                ensure!(
                    panes(tab).into_iter().all(|id| of(id) == first),
                    "a tab has two names or projects: {}",
                    context()
                );
            }
            seen.extend(ids);
        }
        let count = seen.len();
        seen.sort();
        seen.dedup();
        ensure!(
            count == seen.len(),
            "a pane is in two places: {}",
            context()
        );
        ensure!(
            registry.state.lock().unwrap().sessions.len() == count,
            "a shell is in no window: {}",
            context()
        );
        let saved = registry.saved();
        storage::save(&root.0, &saved).with_context(context)?;
    }
    Ok(())
}

#[test]
fn many_changes_in_any_order_keep_the_workspace_whole() -> Result<()> {
    for seed in 1..=4 {
        walk(seed * 7919, 200)?;
    }
    Ok(())
}

/// Two tabs close, the later one first, and a pane of a split closes in
/// between. Each tab comes back to its place.
#[test]
fn closed_tabs_come_back_in_order_when_the_later_one_closed_first() -> Result<()> {
    let root = Folder::new("order")?;
    let registry = Registry::open(launch(&root.0))?;
    let second = tab(&registry, 1)?;
    let third = tab(&registry, 1)?;
    let fourth = tab(&registry, 1)?;
    for (id, label) in [(1, "1"), (second, "2"), (third, "3"), (fourth, "4")] {
        registry.rename(1, id, label)?;
    }
    let pane = split(&registry, 1, 1, "x")?;
    close_tab(&registry, 1, fourth)?;
    // A pane of a split closes. No tab leaves the strip.
    close(&registry, 1, pane)?;
    close_tab(&registry, 1, second)?;
    reopen(&registry, 1)?;
    let state = reopen(&registry, 1)?;
    let mut names = Vec::new();
    for group in &state.groups {
        names.push(name(&registry, 1, group.leftmost())?);
    }
    let expected = ["1", "2", "3", "4"].map(|label| Some(label.to_string()));
    assert_eq!(names, expected);
    registry.shutdown();
    Ok(())
}

/// A shell exits after the page keeps a tab and before that tab closes. The
/// tab that closed earlier still comes back to its place.
#[test]
fn closed_tabs_keep_their_places_when_a_shell_exits_during_a_close() -> Result<()> {
    let root = Folder::new("between")?;
    // The tab that exits is before, or after, the one that closes.
    for (exits, expected) in [
        ("X", ["A", "T", "B", "U", "D"]),
        ("A", ["T", "B", "X", "U", "D"]),
    ] {
        let registry = Registry::open(launch(&root.0))?;
        let mut ids = BTreeMap::from([("A", 1)]);
        for label in ["T", "B", "X", "U", "D"] {
            ids.insert(label, tab(&registry, 1)?);
        }
        for (label, id) in &ids {
            registry.rename(1, *id, label)?;
        }
        close_tab(&registry, 1, ids["U"])?;
        registry.remember(1, ids["T"])?;
        close(&registry, 1, ids[exits])?;
        close(&registry, 1, ids["T"])?;
        reopen(&registry, 1)?;
        let state = reopen(&registry, 1)?;
        let mut names = vec![];
        for group in &state.groups {
            names.extend(name(&registry, 1, group.leftmost())?);
        }
        assert_eq!(names, expected, "{exits} exits");
        registry.shutdown();
    }
    Ok(())
}
