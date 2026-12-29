use crate::{
    registry::Registry,
    storage::{self, Bounds, Saved},
};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tauri::{AppHandle, PhysicalPosition, PhysicalSize, WebviewWindow};

struct Desktop {
    focused: u32,
    bounds: BTreeMap<u32, Bounds>,
}

pub struct Recovery {
    profile: PathBuf,
    desktop: Mutex<Desktop>,
    notice: Option<String>,
    dirty: AtomicBool,
    failed: AtomicBool,
    #[cfg(target_os = "macos")]
    terminals: Option<Arc<crate::task_terminal::Terminals>>,
    #[cfg(target_os = "macos")]
    writer: Mutex<crate::saved_agents::Links>,
    #[cfg(windows)]
    writer: Mutex<()>,
    sealed: AtomicBool,
}

impl Recovery {
    pub fn load(
        profile: &Path,
        _runner: &crate::queue::Runner,
    ) -> anyhow::Result<(Self, Arc<Registry>)> {
        Self::load_with(
            profile,
            _runner,
            crate::launch::Launch::from_env()?,
            #[cfg(target_os = "macos")]
            crate::usage::Sources::from_env(profile),
        )
    }

    pub(crate) fn load_with(
        profile: &Path,
        _runner: &crate::queue::Runner,
        launch: crate::launch::Launch,
        #[cfg(target_os = "macos")] sources: Option<crate::usage::Sources>,
    ) -> anyhow::Result<(Self, Arc<Registry>)> {
        #[cfg(target_os = "macos")]
        let mut bound = BTreeMap::new();
        let mut notice = None;
        let saved = match storage::load(profile) {
            Ok(s) => s,
            Err(error) if storage::malformed(&error) => {
                storage::quarantine(profile)?;
                notice = Some("Saved workspace was invalid. A backup was kept.".to_owned());
                None
            }
            Err(error) => return Err(error),
        };
        let (registry, desktop) = if let Some(state) = saved {
            let bounds = state
                .windows
                .iter()
                .filter_map(|w| w.bounds.map(|b| (w.id, b)))
                .collect();
            if state
                .projects
                .iter()
                .any(|p| p.folders.iter().any(|dir| !Path::new(dir).is_dir()))
            {
                notice =
                    Some("A project folder is missing. Its terminals remain ended.".to_owned());
            }
            #[cfg(target_os = "macos")]
            let registry = {
                let restored = crate::saved_agents::restore(profile, &state, launch, _runner);
                bound = restored.1;
                restored.0
            };
            #[cfg(windows)]
            let registry = Registry::restore(&state, launch, |_, _, _, _| None);
            (
                registry,
                Desktop {
                    focused: state.focused,
                    bounds,
                },
            )
        } else {
            (
                Registry::open(launch)?,
                Desktop {
                    focused: 1,
                    bounds: BTreeMap::new(),
                },
            )
        };
        let registry = Arc::new(registry);
        #[cfg(target_os = "macos")]
        let terminals = Arc::new(crate::task_terminal::Terminals::new(
            registry.clone(),
            sources,
        ));
        #[cfg(target_os = "macos")]
        {
            *terminals.bound() = bound;
            _runner.use_terminals(terminals.clone(), &profile.join("tasks.sqlite"));
        }
        Ok((
            Self {
                profile: profile.into(),
                desktop: Mutex::new(desktop),
                notice,
                dirty: AtomicBool::new(true),
                failed: AtomicBool::new(false),
                #[cfg(target_os = "macos")]
                terminals: Some(terminals),
                writer: Mutex::default(),
                sealed: AtomicBool::new(false),
            },
            registry,
        ))
    }

    pub fn notice(&self) -> Option<String> {
        if self.failed.load(Ordering::Relaxed) {
            Some("Workspace save failed. Changes may be lost.".into())
        } else {
            self.notice.clone()
        }
    }

    pub fn focused(&self) -> u32 {
        self.desktop.lock().unwrap().focused
    }

    pub fn remember(&self, id: u32, w: &WebviewWindow, focused: bool) {
        // Call native APIs outside all locks. Minimized windows may report
        // unusable off-screen coordinates and zero-sized content.
        let rect = if !w.is_minimized().unwrap_or(true) && !w.is_maximized().unwrap_or(true) {
            window_bounds(w)
        } else {
            None
        };
        let mut desk = self.desktop.lock().unwrap();
        if focused {
            desk.focused = id;
        }
        if let Some(bounds) = rect {
            desk.bounds.insert(id, bounds);
        }
        self.changed();
    }

    pub fn placement(&self, app: &AppHandle, id: u32) -> Option<Bounds> {
        let previous = *self.desktop.lock().unwrap().bounds.get(&id)?;
        let primary = work_area(&app.primary_monitor().ok()??);
        let areas: Vec<_> = app
            .available_monitors()
            .ok()?
            .iter()
            .map(work_area)
            .collect();
        Some(fit(previous, &areas, primary))
    }

    pub fn initial_placement(w: &WebviewWindow) -> Option<Bounds> {
        let monitor = w.current_monitor().ok()??;
        initial_fit(window_bounds(w)?, work_area(&monitor))
    }

    pub fn place(w: &WebviewWindow, b: Bounds) -> tauri::Result<()> {
        w.set_position(PhysicalPosition::new(b.x, b.y))?;
        w.set_size(PhysicalSize::new(b.width, b.height))?;
        // Native decorations and the logical minimum vary with the new DPI.
        if let Some(monitor) = w.current_monitor()? {
            let area = monitor.work_area();
            let outer = w.outer_size()?;
            let inner = w.inner_size()?;
            if outer.width > area.size.width || outer.height > area.size.height {
                w.set_size(PhysicalSize::new(
                    inner
                        .width
                        .saturating_sub(outer.width.saturating_sub(area.size.width))
                        .max(1),
                    inner
                        .height
                        .saturating_sub(outer.height.saturating_sub(area.size.height))
                        .max(1),
                ))?;
            }
            let outer = w.outer_size()?;
            let clamp = |value: i32, start: i32, span: u32, extent: u32| {
                value.clamp(
                    start,
                    start.saturating_add_unsigned(span.saturating_sub(extent)),
                )
            };
            w.set_position(PhysicalPosition::new(
                clamp(b.x, area.position.x, area.size.width, outer.width),
                clamp(b.y, area.position.y, area.size.height, outer.height),
            ))?;
        }
        Ok(())
    }
    pub fn changed(&self) {
        self.dirty.store(true, Ordering::Release);
    }
    pub fn failed(&self) -> bool {
        self.failed.load(Ordering::Acquire)
    }

    /// Save the workspace as it is now, then save nothing more. The shells
    /// end as the app exits, and a window that closes their panes in answer
    /// must not take them out of the saved workspace. The save is not only
    /// for what is pending: a shell that changed folder asks for no save.
    pub fn seal(&self, registry: &Registry) {
        self.flush(registry, true);
        self.sealed.store(true, Ordering::Release);
    }

    pub fn flush(&self, registry: &Registry, force: bool) -> bool {
        let _guard = self.writer.lock().unwrap();
        if self.sealed.load(Ordering::Acquire) {
            return !self.failed();
        }
        #[cfg(target_os = "macos")]
        let links = self
            .terminals
            .as_deref()
            .map(crate::saved_agents::links)
            .unwrap_or_default();
        #[cfg(target_os = "macos")]
        let force = force || *_guard != links;
        if !self.dirty.swap(false, Ordering::AcqRel) && !force {
            return !self.failed();
        }
        let mut state: Saved = registry.saved();
        {
            let desktop = self.desktop.lock().unwrap();
            for w in &mut state.windows {
                w.bounds = desktop.bounds.get(&w.id).copied();
            }
            // Only a window with a tab comes back.
            let back = || state.windows.iter().filter(|w| w.active != 0);
            state.focused = back()
                .find(|w| w.id == desktop.focused)
                .or(back().next())
                .map_or(1, |w| w.id);
        }
        let failed = storage::save(&self.profile, &state).is_err();
        #[cfg(target_os = "macos")]
        let failed = failed || {
            let mut saved = _guard;
            if crate::saved_agents::save(&self.profile, &links).is_ok() {
                *saved = links;
                false
            } else {
                true
            }
        };
        self.failed.store(failed, Ordering::Release);
        if failed {
            eprintln!("Workspace save failed");
        }
        !failed
    }
}

fn window_bounds(w: &WebviewWindow) -> Option<Bounds> {
    let pos = w.outer_position().ok()?;
    let size = w.inner_size().ok()?;
    (size.width > 0 && size.height > 0 && pos.x > -32000 && pos.y > -32000).then_some(Bounds {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
    })
}

fn work_area(monitor: &tauri::Monitor) -> Bounds {
    let rect = monitor.work_area();
    Bounds {
        x: rect.position.x,
        y: rect.position.y,
        width: rect.size.width,
        height: rect.size.height,
    }
}

// Apply the same physical limits before the first terminal grid is measured
// so reopening on a small display doesn't shrink the grid.
fn initial_fit(initial: Bounds, area: Bounds) -> Option<Bounds> {
    let fitted = fit(initial, &[area], area);
    let geometry = |b: Bounds| (b.x, b.y, b.width, b.height);
    (geometry(fitted) != geometry(initial)).then_some(fitted)
}

#[cfg(test)]
mod initial_tests;

fn fit(b: Bounds, areas: &[Bounds], primary: Bounds) -> Bounds {
    let area = areas
        .iter()
        .find(|m| {
            let x = i64::from(b.x) - i64::from(m.x);
            let y = i64::from(b.y) - i64::from(m.y);
            (0..i64::from(m.width)).contains(&x) && (0..i64::from(m.height)).contains(&y)
        })
        // The corner of a window that hangs over the edge of a display is on
        // none. The window is then on the display that shows most of it.
        .or_else(|| {
            let shown = |m: &&Bounds| {
                let span = |a: i32, size: u32, b: i32, other: u32| {
                    let end = (i64::from(a) + i64::from(size)).min(i64::from(b) + i64::from(other));
                    (end - i64::from(a.max(b))).max(0)
                };
                span(b.x, b.width, m.x, m.width) * span(b.y, b.height, m.y, m.height)
            };
            areas.iter().filter(|m| shown(m) > 0).max_by_key(shown)
        })
        .copied()
        .unwrap_or(primary);
    // Reserve a border and title bar around the stored inner size.
    let w = area.width.saturating_sub(20).max(1);
    let h = area.height.saturating_sub(64).max(1);
    let width = b.width.max(450).min(w);
    let height = b.height.max(320).min(h);
    let position =
        |p: i32, origin: i32, space: u32| p.clamp(origin, origin.saturating_add_unsigned(space));
    Bounds {
        x: position(b.x, area.x, w - width),
        y: position(b.y, area.y, h - height),
        width,
        height,
    }
}

#[cfg(test)]
fn recovery(profile: &Path, focused: u32) -> Recovery {
    Recovery {
        profile: profile.into(),
        desktop: Mutex::new(Desktop {
            focused,
            bounds: BTreeMap::new(),
        }),
        notice: None,
        dirty: AtomicBool::new(false),
        failed: AtomicBool::new(false),
        #[cfg(target_os = "macos")]
        terminals: None,
        writer: Mutex::default(),
        sealed: AtomicBool::new(false),
    }
}

#[test]
fn the_window_in_front_at_the_next_launch_is_one_that_comes_back() -> anyhow::Result<()> {
    use crate::layout::ActionV1;
    let profile = std::env::temp_dir().join(format!("canopy-front-{}", std::process::id()));
    std::fs::create_dir_all(&profile)?;
    let registry = crate::registry::plain_workspace(&[1, 2]);
    for id in [1, 2] {
        registry.apply(
            1,
            ActionV1::Move {
                id,
                window: 0,
                target: None,
            },
        )?;
    }
    // Window 1 has no tab now, and it is the one in use at Quit.
    for (used, front) in [(1, 2), (3, 3)] {
        assert!(recovery(&profile, used).flush(&registry, true));
        let saved = storage::load(&profile)?.map(|s| s.focused);
        assert_eq!(saved, Some(front));
    }
    std::fs::remove_dir_all(profile)?;
    Ok(())
}

#[test]
fn a_sealed_workspace_keeps_the_panes_that_close_during_exit() -> anyhow::Result<()> {
    use crate::layout::ActionV1;
    let profile = std::env::temp_dir().join(format!("canopy-seal-{}", std::process::id()));
    std::fs::create_dir_all(&profile)?;
    let recovery = recovery(&profile, 1);
    let registry = crate::registry::plain_workspace(&[4, 2, 6, 9]);
    let panes = |saved: Option<Saved>| saved.map(|s| s.windows[0].groups.len());

    // Before the exit a closed pane leaves the saved workspace.
    registry.apply(1, ActionV1::Close { id: 9 })?;
    recovery.changed();
    assert!(recovery.flush(&registry, false));
    assert_eq!(panes(storage::load(&profile)?), Some(3));

    // The exit saves the workspace as it is, with or without a change that
    // asked for a save, and nothing after it.
    registry.apply(1, ActionV1::Close { id: 2 })?;
    recovery.seal(&registry);
    assert_eq!(panes(storage::load(&profile)?), Some(2));
    registry.apply(1, ActionV1::Close { id: 4 })?;
    recovery.changed();
    assert!(recovery.flush(&registry, false));
    assert!(recovery.flush(&registry, true));
    assert_eq!(panes(storage::load(&profile)?), Some(2));
    std::fs::remove_dir_all(profile)?;
    Ok(())
}

#[test]
fn missing_monitor_and_extreme_coordinates() {
    let main = Bounds {
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
    };
    let left = Bounds {
        x: -1280,
        y: 0,
        width: 1280,
        height: 1024,
    };
    let b = Bounds {
        x: -1100,
        y: 20,
        width: 800,
        height: 600,
    };
    assert_eq!(fit(b, &[left, main], main).x, -1100);
    assert_eq!(fit(b, &[main], main).x, 0);
    // The corner is over the outer edge of the left display, or above both.
    for (x, y, back) in [(-1300, 20, -1280), (-1100, -9, -1100), (-200, -9, 0)] {
        let over = fit(Bounds { x, y, ..b }, &[left, main], main);
        assert_eq!((over.x, over.y), (back, y.max(0)));
    }
    let big = fit(
        Bounds {
            x: i32::MAX,
            y: i32::MIN,
            width: u32::MAX,
            height: u32::MAX,
        },
        &[main],
        main,
    );
    assert_eq!((big.x, big.y, big.width, big.height), (0, 0, 1900, 1016));
}
