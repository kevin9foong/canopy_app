#![cfg_attr(windows, windows_subsystem = "windows")]
#[cfg(target_os = "macos")]
mod agents;
#[cfg(target_os = "macos")]
mod badge;
mod board;
mod catalog;
#[cfg(target_os = "macos")]
mod claude_images;
#[cfg(target_os = "macos")]
mod codex_images;
#[cfg(windows)]
mod codex_process;
#[cfg(windows)]
mod codex_rpc;
mod drops;
mod files;
mod launch;
mod layout;
mod links;
mod managed;
mod menu;
#[cfg(target_os = "macos")]
mod model_limits;
mod picker;
mod power;
mod progress;
mod projects;
mod queue;
mod recovery;
mod run_control;
#[cfg(target_os = "macos")]
mod saved_agents;
mod saved_queue;
mod storage;
#[cfg(target_os = "macos")]
mod suggest;
mod task_images;
#[cfg(target_os = "macos")]
mod task_terminal;
mod titles;
mod update;
mod usage;
use layout::{ActionV1, WindowStateV1};
use projects::{ProjectActionV1, ProjectsV1};
use recovery::Recovery;
mod registry;
mod session;
use catalog::CatalogV1;
use registry::Registry;
use session::{ReplyV1, RequestV1};
use std::{fs, path::PathBuf, sync::Arc, thread, time::Duration};
use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

#[cfg(debug_assertions)]
fn notify(name: &str) {
    if let Some(dir) = std::env::var_os("CANOPY_TEST") {
        let _ = fs::write(PathBuf::from(dir).join(name), []);
    }
}

fn authorize(window: &tauri::WebviewWindow) -> Result<u32, String> {
    window_id(window.label())
}

fn window_id(label: &str) -> Result<u32, String> {
    if label == "main" {
        return Ok(1);
    }
    label
        .strip_prefix("pane-")
        .and_then(|id| id.parse::<u32>().ok())
        .filter(|id| *id >= 2 && label == format!("pane-{id}"))
        .ok_or_else(|| "unknown window".to_owned())
}

#[tauri::command]
async fn run_control_action(
    window: tauri::WebviewWindow,
    action: run_control::ControlActionV1,
) -> Result<run_control::ControlV1, String> {
    let owner = authorize(&window)?;
    let path = window.state::<PathBuf>().join("tasks.sqlite");
    tauri::async_runtime::spawn_blocking(move || {
        window.state::<queue::Runner>().control(path, action, owner)
    })
    .await
    .map_err(|_| "Controls unavailable".to_owned())?
    .map_err(|e| e.to_string())
}
#[tauri::command]
async fn progress_action(
    window: tauri::WebviewWindow,
    action: progress::ProgressActionV1,
) -> Result<progress::ProgressV1, String> {
    authorize(&window)?;
    let path = window.state::<PathBuf>().join("tasks.sqlite");
    tauri::async_runtime::spawn_blocking(move || {
        window.state::<queue::Runner>().progress(path, action)
    })
    .await
    .map_err(|_| "Progress unavailable".to_owned())?
    // With the reason, such as a database that is locked.
    .map_err(|e| format!("{e:#}"))
}
#[tauri::command]
async fn queue_action(
    window: tauri::WebviewWindow,
    action: queue::QueueActionV1,
) -> Result<Option<u32>, String> {
    let owner = authorize(&window)?;
    let path = window.state::<PathBuf>().join("tasks.sqlite");
    tauri::async_runtime::spawn_blocking(move || {
        window.state::<queue::Runner>().request(path, owner, action)
    })
    .await
    .map_err(|_| "Queue unavailable".to_owned())?
    // With the reason, such as a folder that is not there.
    .map_err(|e| format!("{e:#}"))
}
#[tauri::command]
async fn board_action(
    window: tauri::WebviewWindow,
    action: board::BoardActionV1,
) -> Result<Vec<board::CardV1>, String> {
    authorize(&window)?;
    let path = window.state::<PathBuf>().join("tasks.sqlite");
    tauri::async_runtime::spawn_blocking(move || {
        let runner = window.state::<queue::Runner>();
        // With the reason, as for the queue.
        runner.board(&path, action).map_err(|e| format!("{e:#}"))
    })
    .await
    .map_err(|_| "Board unavailable".to_owned())?
}

#[tauri::command]
async fn open_link(window: tauri::WebviewWindow, url: String) -> Result<(), String> {
    authorize(&window)?;
    tauri::async_runtime::spawn_blocking(move || links::open(&url))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn session_titles(window: tauri::WebviewWindow) -> Result<Vec<titles::TitleV1>, String> {
    let owner = authorize(&window)?;
    window
        .state::<Arc<Registry>>()
        .titles(owner)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn session_busy(window: tauri::WebviewWindow, ids: Vec<u32>) -> Result<bool, String> {
    let owner = authorize(&window)?;
    window
        .state::<Arc<Registry>>()
        .busy(owner, &ids)
        .map_err(|e| e.to_string())
}

#[cfg(target_os = "macos")]
#[tauri::command]
fn set_keep_awake(window: tauri::WebviewWindow, enabled: bool) -> Result<(), String> {
    authorize(&window)?;
    window
        .state::<queue::Runner>()
        .keep_awake
        .store(enabled, std::sync::atomic::Ordering::Relaxed);
    Ok(())
}

/// True when Quit would end a shell that is busy or a task, in any window. A
/// window that cannot be read counts as busy.
fn quit_ends_work(app: &tauri::AppHandle) -> bool {
    let registry = app.state::<Arc<Registry>>();
    app.state::<queue::Runner>().active()
        || registry.windows().into_iter().any(|window| {
            registry.list(window).map_or(true, |state| {
                let ids: Vec<u32> = state.sessions.iter().map(|session| session.id).collect();
                registry.busy(window, &ids).unwrap_or(true)
            })
        })
}

/// The Quit button of a window asks the person when this is true.
#[tauri::command]
async fn quit_asks(window: tauri::WebviewWindow) -> Result<bool, String> {
    authorize(&window)?;
    Ok(quit_ends_work(window.app_handle()))
}

#[tauri::command]
async fn project_list(window: tauri::WebviewWindow) -> Result<ProjectsV1, String> {
    let owner = authorize(&window)?;
    window
        .state::<Arc<Registry>>()
        .projects(owner)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn project_action(
    window: tauri::WebviewWindow,
    action: ProjectActionV1,
) -> Result<WindowStateV1, String> {
    let owner = authorize(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let result = window.state::<Arc<Registry>>().project(owner, action);
        window.state::<Recovery>().changed();
        result
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn edit_project(
    window: tauri::WebviewWindow,
    id: u32,
    name: String,
    folders: Vec<String>,
) -> Result<WindowStateV1, String> {
    let owner = authorize(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let result = window
            .state::<Arc<Registry>>()
            .edit_project(owner, id, name, folders);
        window.state::<Recovery>().changed();
        result
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn delete_project(window: tauri::WebviewWindow, id: u32) -> Result<WindowStateV1, String> {
    let owner = authorize(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let result = window.state::<Arc<Registry>>().delete_project(owner, id);
        window.state::<Recovery>().changed();
        result
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

/// Puts the tab of a pane in a project, or in none.
#[tauri::command]
async fn assign_tab(
    window: tauri::WebviewWindow,
    id: u32,
    project: Option<u32>,
    folder: Option<u32>,
) -> Result<WindowStateV1, String> {
    let owner = authorize(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let to = project.map(|project| (project, folder));
        let result = window.state::<Arc<Registry>>().assign(owner, id, to);
        window.state::<Recovery>().changed();
        result
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn choose_folders(window: tauri::WebviewWindow, one: bool) -> Result<Vec<String>, String> {
    authorize(&window)?;
    picker::folders(window, one).await
}

/// What is wrong with the folder that a person gave a task, or nothing.
#[tauri::command]
async fn check_folder(window: tauri::WebviewWindow, path: String) -> Result<&'static str, String> {
    authorize(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        files::folder_problem(&files::typed_folder(&path, std::env::home_dir().as_deref()))
    })
    .await
    .map_err(|e| e.to_string())
}

/// The folders inside a folder that the person types.
#[tauri::command]
async fn list_folders(
    window: tauri::WebviewWindow,
    path: String,
) -> Result<Vec<projects::FolderV1>, String> {
    authorize(&window)?;
    tauri::async_runtime::spawn_blocking(move || projects::folders_in(&path))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// What can come next in the prompt of a task, up to the cursor.
#[cfg(target_os = "macos")]
#[tauri::command]
async fn suggest(
    window: tauri::WebviewWindow,
    provider: String,
    cwd: String,
    text: String,
) -> Result<board::SuggestionsV1, String> {
    authorize(&window)?;
    let profile = window.state::<PathBuf>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || suggest::suggest(&profile, &provider, &cwd, &text))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("{e:#}"))
}

/// The models that an agent can use for a task in this folder.
#[cfg(target_os = "macos")]
#[tauri::command]
async fn agent_models(
    window: tauri::WebviewWindow,
    provider: String,
    cwd: String,
) -> Result<Vec<board::ModelV1>, String> {
    authorize(&window)?;
    let profile = window.state::<PathBuf>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || suggest::models(&profile, &provider, &cwd))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("{e:#}"))
}

/// Keeps an image that the person pasted into a task. Returns its path.
#[tauri::command]
async fn save_task_image(
    window: tauri::WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<String, String> {
    authorize(&window)?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected the bytes of an image".into());
    };
    let (profile, bytes) = (window.state::<PathBuf>().inner().clone(), bytes.clone());
    tauri::async_runtime::spawn_blocking(move || task_images::save(&profile, &bytes))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn read_task_image(
    window: tauri::WebviewWindow,
    path: String,
) -> Result<tauri::ipc::Response, String> {
    authorize(&window)?;
    let profile = window.state::<PathBuf>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || task_images::read(&profile, &path))
        .await
        .map_err(|e| e.to_string())?
        .map(tauri::ipc::Response::new)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn quit_unsaved(window: tauri::WebviewWindow) -> Result<(), String> {
    authorize(&window)?;
    if !window.state::<Recovery>().failed() {
        return Err("No failed save".into());
    }
    window.app_handle().exit(0);
    Ok(())
}

#[tauri::command]
async fn recovery_notice(window: tauri::WebviewWindow) -> Result<Option<String>, String> {
    authorize(&window)?;
    Ok(window.state::<Recovery>().notice())
}

#[tauri::command]
async fn reorder_group(
    window: tauri::WebviewWindow,
    id: u32,
    step: i32,
) -> Result<WindowStateV1, String> {
    let owner = authorize(&window)?;
    let state = window
        .state::<Arc<Registry>>()
        .reorder(owner, id, step)
        .map_err(|e| e.to_string())?;
    window.state::<Recovery>().changed();
    Ok(state)
}

/// Names the tab of a pane. An empty name takes the name away.
#[tauri::command]
async fn rename_tab(window: tauri::WebviewWindow, id: u32, name: String) -> Result<(), String> {
    let owner = authorize(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        window
            .state::<Arc<Registry>>()
            .rename(owner, id, &name)
            .map_err(|e| e.to_string())?;
        window.state::<Recovery>().changed();
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Keeps the tab of a pane, so that it can come back after it closes.
#[tauri::command]
async fn remember_tab(window: tauri::WebviewWindow, id: u32) -> Result<u32, String> {
    let owner = authorize(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        window
            .state::<Arc<Registry>>()
            .remember(owner, id)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Opens the tab that closed last again. The number is how many more can
/// come back.
#[tauri::command]
async fn reopen_tab(window: tauri::WebviewWindow) -> Result<Option<(WindowStateV1, u32)>, String> {
    let owner = authorize(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let reopened = window
            .state::<Arc<Registry>>()
            .reopen(owner)
            .map_err(|e| e.to_string())?;
        window.state::<Recovery>().changed();
        Ok(reopened)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn window_state(window: tauri::WebviewWindow) -> Result<WindowStateV1, String> {
    let owner = authorize(&window)?;
    window
        .state::<Arc<Registry>>()
        .list(owner)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn pane_action(
    window: tauri::WebviewWindow,
    action: ActionV1,
) -> Result<WindowStateV1, String> {
    let owner = authorize(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let registry = window.state::<Arc<Registry>>();
        let target = match &action {
            ActionV1::Move { window, .. } if *window != owner => Some(*window),
            _ => None,
        };
        let snapshot = registry.apply(owner, action).map_err(|e| e.to_string())?;
        window.state::<Recovery>().changed();
        if let Some(target) = target {
            // New window IDs are monotonically allocated by the registry.
            let id = if target == 0 {
                *snapshot.windows.iter().max().ok_or("missing new window")?
            } else {
                target
            };
            if let Err(e) = show_window(window.app_handle(), id, false) {
                // The shell remains owned and can be recovered on relaunch.
                eprintln!("Window {id} did not open: {e}");
                return Err("window unavailable".to_string());
            }
        }
        Ok(snapshot)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn pane_ready(window: tauri::WebviewWindow, id: u32) -> Result<(), String> {
    let owner = authorize(&window)?;
    if window.state::<Arc<Registry>>().accept_focus(owner, id) {
        window.set_focus().map_err(|e| e.to_string())?;
    }
    Ok(())
}

// The macOS title bar is an overlay, so the page reports a press on it.
#[tauri::command]
async fn window_drag(window: tauri::WebviewWindow) -> Result<(), String> {
    authorize(&window)?;
    window.start_dragging().map_err(|e| e.to_string())
}

#[tauri::command]
async fn window_zoom(window: tauri::WebviewWindow) -> Result<(), String> {
    authorize(&window)?;
    if window.is_maximized().map_err(|e| e.to_string())? {
        window.unmaximize()
    } else {
        window.maximize()
    }
    .map_err(|e| e.to_string())
}

/// Asks for the person's attention while they are in another app: one
/// bounce of the Dock icon on macOS, a flash of the taskbar button on Windows.
#[tauri::command]
async fn window_attention(window: tauri::WebviewWindow) -> Result<(), String> {
    authorize(&window)?;
    if window.is_focused().map_err(|e| e.to_string())? {
        return Ok(());
    }
    window
        .request_user_attention(Some(tauri::UserAttentionType::Informational))
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn usage_read(window: tauri::WebviewWindow) -> Result<usage::UsageV1, String> {
    authorize(&window)?;
    let profile = window.state::<PathBuf>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let sources = usage::Sources::from_env(&profile).ok_or("no home folder")?;
        let usage = sources.read();
        #[cfg(target_os = "macos")]
        let usage = model_limits::with_models(usage, &profile);
        Ok(usage)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Reads the session logs of agents for the folder that a pane is in.
async fn from_sessions<T: Send + 'static>(
    window: tauri::WebviewWindow,
    id: u32,
    read: fn(&usage::Sources, &std::path::Path) -> Vec<T>,
) -> Result<Vec<T>, String> {
    let owner = authorize(&window)?;
    let folder = window
        .state::<Arc<Registry>>()
        .folder(owner, id)
        .map_err(|e| e.to_string())?;
    let profile = window.state::<PathBuf>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let sources = usage::Sources::from_env(&profile).ok_or("no home folder")?;
        Ok(folder.map_or_else(Vec::new, |folder| read(&sources, &folder)))
    })
    .await
    .map_err(|e| e.to_string())?
}

// Preview asks for this when a pane shows the screen of a program. The
// replies are those of the sessions in the folder of that pane.
#[tauri::command]
async fn agent_replies(
    window: tauri::WebviewWindow,
    id: u32,
) -> Result<Vec<usage::AgentReplyV1>, String> {
    from_sessions(window, id, usage::Sources::replies).await
}

// A pane asks for this when its screen shows the text of a diagram.
#[tauri::command]
async fn diagram_replies(window: tauri::WebviewWindow, id: u32) -> Result<Vec<String>, String> {
    from_sessions(window, id, usage::Sources::diagram_replies).await
}

// The person chose this in the usage popover. It adds or removes one
// status line entry in Claude Code's settings.
#[tauri::command]
async fn usage_connect_claude(
    window: tauri::WebviewWindow,
    connect: bool,
) -> Result<usage::UsageV1, String> {
    authorize(&window)?;
    let profile = window.state::<PathBuf>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let sources = usage::Sources::from_env(&profile).ok_or("no home folder")?;
        sources.connect_claude(connect).map_err(|e| e.to_string())?;
        Ok(sources.read())
    })
    .await
    .map_err(|e| e.to_string())?
}

// The person opened a path from the terminal with the command key.
#[tauri::command]
async fn preview_file(
    window: tauri::WebviewWindow,
    id: u32,
    path: String,
) -> Result<tauri::ipc::Response, String> {
    let owner = authorize(&window)?;
    let folder = window
        .state::<Arc<Registry>>()
        .folder(owner, id)
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let home =
            std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from);
        files::resolve(&path, folder.as_deref(), home.as_deref())
            .and_then(|path| files::read(&path))
            .map(tauri::ipc::Response::new)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

// The person clicked the marker of a pasted image, such as `[Image #2]`, with
// the command key. Returns the path of the image.
#[cfg(target_os = "macos")]
#[tauri::command]
async fn pasted_image(
    window: tauri::WebviewWindow,
    id: u32,
    number: u32,
) -> Result<String, String> {
    let owner = authorize(&window)?;
    let registry = window.state::<Arc<Registry>>().inner().clone();
    let profile = window.state::<PathBuf>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        use anyhow::Context;
        registry
            .pasted_image(owner, id, number, &profile)
            .and_then(|path| Ok(path.to_str().context("not a readable path")?.to_owned()))
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn list_sessions(window: tauri::WebviewWindow) -> Result<CatalogV1, String> {
    window_state(window).await.map(Into::into)
}

#[tauri::command]
async fn select_session(window: tauri::WebviewWindow, id: u32) -> Result<CatalogV1, String> {
    pane_action(window, ActionV1::Select { id })
        .await
        .map(Into::into)
}

#[tauri::command]
async fn create_session(window: tauri::WebviewWindow) -> Result<CatalogV1, String> {
    pane_action(
        window,
        ActionV1::Create {
            target: None,
            axis: None,
        },
    )
    .await
    .map(Into::into)
}
/// Tell the page of this window which items of the menu bar are chosen.
#[tauri::command]
fn watch_menu(
    window: tauri::WebviewWindow,
    sink: tauri::ipc::Channel<String>,
) -> Result<(), String> {
    let owner = authorize(&window)?;
    window.state::<menu::Pages>().watch(owner, sink);
    Ok(())
}

/// Give an item of the menu bar to the window in use. With no window open,
/// the windows come back and the first one gets it. True when one can.
#[cfg(target_os = "macos")]
fn tell_page(app: &tauri::AppHandle, item: &str) -> bool {
    let mut windows: Vec<_> = app.webview_windows().into_values().collect();
    windows.sort_by_key(|window| !window.is_focused().unwrap_or(false));
    let ids = windows
        .iter()
        .filter_map(|window| window_id(window.label()).ok());
    match app.state::<menu::Pages>().tell(ids, item) {
        Some(id) => {
            let label = if id == 1 {
                "main".to_owned()
            } else {
                format!("pane-{id}")
            };
            if let Some(window) = app.get_webview_window(&label) {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
            true
        }
        None => show(app).is_ok(),
    }
}

/// Quit in the menu bar. When no shell runs a program and the queue runs
/// no task, there is nothing to lose, so Canopy quits. Otherwise the window
/// in use asks the person, and with no window open, the windows come back
/// and the first one asks.
#[cfg(target_os = "macos")]
fn quit_asked(app: &tauri::AppHandle) {
    let running = quit_ends_work(app);
    let asked = running && tell_page(app, "quit");
    if !asked && menu::may_end(|| save_workspace(app).is_ok(), || show(app).is_ok()) {
        app.exit(0);
    }
}

/// The guide, for the Help menu.
#[cfg(target_os = "macos")]
const GUIDE: &str = "https://github.com/kevin9foong/canopy_app/blob/main/GUIDE.md";

/// The menu bar of macOS as Tauri makes it, with a Quit that asks first and
/// with the main actions of Canopy.
///
/// An item with a key has the name and the key of a command in
/// src/commands.ts, and a test there compares them. The page takes the key
/// first, so the item hears only a key that the page left.
#[cfg(target_os = "macos")]
fn menu_bar(app: &tauri::AppHandle) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, MenuItemKind, PredefinedMenuItem, HELP_SUBMENU_ID};
    let menu = Menu::default(app)?;
    let item =
        |id: &str, label: &str, key: Option<&str>| MenuItem::with_id(app, id, label, true, key);
    let line = || PredefinedMenuItem::separator(app);
    // The first menu is the one with the name of the app, and Quit is its
    // last item.
    if let Some(MenuItemKind::Submenu(own)) = menu.items()?.into_iter().next() {
        if let Some(MenuItemKind::Predefined(quit)) = own.items()?.into_iter().last() {
            own.remove(&quit)?;
        }
        own.append(&item("quit", "Quit Canopy", Some("Cmd+Q"))?)?;
        // Settings comes after About, as in other apps.
        let settings = item("settings.open", "Settings…", Some("Cmd+Comma"))?;
        own.insert_items(&[&settings, &line()?], 2)?;
    }
    for entry in menu.items()? {
        let MenuItemKind::Submenu(group) = entry else {
            continue;
        };
        if group.id() == HELP_SUBMENU_ID {
            group.append_items(&[
                &item("help.shortcuts", "Keyboard Shortcuts", Some("Cmd+Slash"))?,
                &item("guide", "Canopy Guide", None)?,
            ])?;
        } else if group.text()? == "View" {
            // The keys of the prompts stay out of the menu bar: in a field
            // of text they move the cursor.
            group.insert_items(
                &[
                    &item("board.open", "Tasks", Some("Cmd+Shift+B"))?,
                    &item("tabs.focus", "Find a Tab by Name", Some("Cmd+Shift+S"))?,
                    &line()?,
                    &item(
                        "terminal.preview",
                        "Preview Output or Reply",
                        Some("Cmd+Shift+R"),
                    )?,
                    &item("terminal.prompt-previous", "Previous Prompt", None)?,
                    &item("terminal.prompt-next", "Next Prompt", None)?,
                    &line()?,
                ],
                0,
            )?;
        } else if group.text()? == "File" {
            // Close Window comes with the key that closes a pane here. The
            // window takes the key that a browser gives it. Command+W stays
            // in the Window menu, for a window with no terminal.
            for old in group.items()? {
                if let MenuItemKind::Predefined(old) = old {
                    group.remove(&old)?;
                }
            }
            group.append_items(&[
                &item("terminal.new", "New Tab", Some("Cmd+T"))?,
                &item("window.new", "New Window", Some("Cmd+N"))?,
                &item("project.new", "New Project…", Some("Cmd+Shift+O"))?,
                &line()?,
                &item("pane.split-right", "Split Right", Some("Cmd+D"))?,
                &item("pane.split-down", "Split Down", Some("Cmd+Shift+D"))?,
                &line()?,
                &item("group.reopen", "Reopen Closed Tab", Some("Cmd+Shift+T"))?,
                &item("group.close", "Close Tab", Some("Cmd+Alt+W"))?,
                &item("close-window", "Close Window", Some("Cmd+Shift+W"))?,
            ])?;
        }
    }
    app.set_menu(menu)?;
    app.on_menu_event(|app, event| match event.id().as_ref() {
        "quit" => quit_asked(app),
        "close-window" => {
            let focused = app
                .webview_windows()
                .into_values()
                .find(|window| window.is_focused().unwrap_or(false));
            if let Some(window) = focused {
                let _ = window.close();
            }
        }
        "guide" => {
            tauri::async_runtime::spawn_blocking(|| links::open(GUIDE));
        }
        item => {
            tell_page(app, item);
        }
    });
    Ok(())
}

/// Tell the page of this window about the files dropped on it.
#[tauri::command]
fn watch_drops(
    window: tauri::WebviewWindow,
    sink: tauri::ipc::Channel<drops::DropV1>,
) -> Result<(), String> {
    let owner = authorize(&window)?;
    window.state::<drops::Drops>().watch(owner, sink);
    Ok(())
}

#[tauri::command]
fn wait_output(
    window: tauri::WebviewWindow,
    id: u32,
    after: u32,
    wake: tauri::ipc::Channel<bool>,
) -> Result<(), String> {
    let owner = authorize(&window)?;
    let watch = window
        .state::<Arc<Registry>>()
        .output_watch(owner, id)
        .map_err(|e| e.to_string())?;
    // Finish the WebView request now. A destroyed view needs no delayed reply.
    tauri::async_runtime::spawn_blocking(move || {
        let ready = watch.is_none_or(|watch| watch.wait(after));
        let _ = wake.send(ready);
    });
    Ok(())
}

#[tauri::command]
async fn session_terminal(
    window: tauri::WebviewWindow,
    id: u32,
    request: RequestV1,
) -> Result<ReplyV1, String> {
    let owner = authorize(&window)?;
    let read = matches!(request, RequestV1::Read { .. });
    let route = move || window.state::<Arc<Registry>>().route(owner, id, request);
    let reply = if read {
        route()
    } else {
        tauri::async_runtime::spawn_blocking(route)
            .await
            .map_err(|e| e.to_string())?
    };
    reply.map_err(|e| e.to_string())
}

/// Save the workspace before the app ends.
fn save_workspace(app: &tauri::AppHandle) -> Result<(), String> {
    if app
        .state::<Recovery>()
        .flush(&app.state::<Arc<Registry>>(), true)
    {
        Ok(())
    } else {
        Err("Workspace save failed".into())
    }
}

/// Stop the work this process owns. Call once, just before it ends.
fn shutdown(app: &tauri::AppHandle) {
    app.state::<Recovery>().seal(&app.state::<Arc<Registry>>());
    app.state::<queue::Runner>().shutdown();
    #[cfg(target_os = "macos")]
    app.state::<Arc<Registry>>().shutdown();
}

// The original command stays pinned to the first shell, even after a switch.
#[tauri::command]
async fn terminal(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    request: RequestV1,
) -> Result<ReplyV1, String> {
    if matches!(request, RequestV1::Quit) {
        authorize(&window)?;
        save_workspace(&app)?;
        app.exit(0);
        return Ok(ReplyV1::Ok);
    }
    session_terminal(window, 1, request).await
}

#[cfg(all(target_os = "macos", debug_assertions))]
fn observe_fixture(app: tauri::AppHandle) {
    thread::spawn(move || loop {
        thread::sleep(Duration::from_millis(100));
        if let Some(window) = app.get_webview_window("main") {
            let _ =
                window.eval_with_callback(include_str!("../tests/mac-observation.js"), |json| {
                    if json.starts_with('{') {
                        println!("CANOPY_OBSERVATION {json}");
                    }
                });
        }
    });
}

fn show(app: &tauri::AppHandle) -> tauri::Result<()> {
    let mut ids = app.state::<Arc<Registry>>().to_show();
    let selected = app.state::<Recovery>().focused();
    ids.sort_by_key(|id| *id == selected);
    for id in ids {
        show_window(app, id, true)?;
    }
    Ok(())
}

fn show_window(app: &tauri::AppHandle, id: u32, focus: bool) -> tauri::Result<()> {
    let (label, title) = if id == 1 {
        ("main".to_owned(), "Canopy".to_owned())
    } else {
        (format!("pane-{id}"), format!("Canopy {id}"))
    };
    if let Some(window) = app.get_webview_window(&label) {
        window.unminimize()?;
        return if focus { window.set_focus() } else { Ok(()) };
    }
    let recovery = app.state::<Recovery>();
    let placement = recovery.placement(app, id);
    // A tear-off must not activate until pane_ready accepts the transfer.
    // Native show() can activate even a window built with focused(false).
    let show_on_build = placement.is_none() && !focus;
    // A link in a terminal can name the computer that its file is on.
    let computer = serde_json::json!(session::local_name());
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::default())
        .initialization_script(format!("window.canopyComputer = {computer};"))
        .visible(show_on_build)
        .focused(focus)
        .title(title)
        .inner_size(900., 800.)
        .min_inner_size(450., 320.)
        .on_navigation(|url| {
            matches!(url.host_str(), Some("tauri.localhost") | Some("localhost"))
                && matches!(url.scheme(), "http" | "tauri")
        });
    #[cfg(windows)]
    let builder = builder.data_directory(app.state::<PathBuf>().join("webview"));
    // Draw the page under the title bar, so tabs sit beside the window
    // buttons. src/titlebar.ts reserves the strip that this leaves.
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(14.0, 20.0));
    #[cfg(all(target_os = "macos", debug_assertions))]
    let builder = builder.incognito(std::env::var_os("CANOPY_TEST").is_some());
    let window = builder.build()?;
    if let Some(bounds) = placement.or_else(|| Recovery::initial_placement(&window)) {
        if let Err(e) = Recovery::place(&window, bounds) {
            eprintln!("Could not place window: {e}");
        }
    }
    if !show_on_build {
        window.show()?;
    }
    if focus {
        window.set_focus()?;
    }
    recovery.remember(id, &window, focus);
    Ok(())
}

fn main() -> anyhow::Result<()> {
    run().inspect_err(|error| {
        let message = format!("{error:#}");
        #[cfg(debug_assertions)]
        if let Some(dir) = std::env::var_os("CANOPY_TEST") {
            let _ = fs::write(PathBuf::from(dir).join("startup-error.txt"), message);
            return;
        }
        report_error(&message);
    })
}

#[cfg(not(windows))]
fn report_error(message: &str) {
    eprintln!("Canopy could not start: {message}");
}

#[cfg(windows)]
fn report_error(message: &str) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR};
    let text: Vec<_> = message.encode_utf16().chain([0]).collect();
    // Both strings remain valid and NUL-terminated throughout the modal call.
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            text.as_ptr(),
            windows_sys::core::w!("Canopy could not start"),
            MB_ICONERROR,
        );
    }
}

fn run() -> anyhow::Result<()> {
    // The app of `node dev.ts dev` runs beside the installed one, so it keeps
    // its own state. tools/dev.ts has the same name.
    let folder = usage::PROFILES[usize::from(tauri::is_dev())];
    #[cfg(windows)]
    let profile = PathBuf::from(
        std::env::var_os("LOCALAPPDATA")
            .ok_or_else(|| anyhow::anyhow!("LOCALAPPDATA unavailable"))?,
    )
    .join(folder);
    #[cfg(target_os = "macos")]
    let profile = std::env::home_dir()
        .ok_or_else(|| anyhow::anyhow!("Home unavailable"))?
        .join("Library/Application Support")
        .join(folder);
    #[cfg(debug_assertions)]
    let profile = std::env::var_os("CANOPY_TEST")
        .map(PathBuf::from)
        .unwrap_or(profile);
    fs::create_dir_all(&profile)?;
    let lock = fs::File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(profile.join("owner"))?;
    let wake = profile.join("open");
    let quit = profile.join("quit");
    match lock.try_lock() {
        Ok(()) => {}
        Err(fs::TryLockError::WouldBlock) => {
            fs::write(wake, [])?;
            return Ok(());
        }
        Err(e) => return Err(e.into()),
    }
    #[cfg(target_os = "macos")]
    launch::install_zsh_marks(&profile);
    let runner = queue::Runner::default();
    let (recovery, registry) = Recovery::load(&profile, &runner)?;
    tauri::Builder::default()
        .manage(runner)
        .manage(drops::Drops::default())
        .manage(menu::Pages::<tauri::ipc::Channel<String>>::default())
        .manage(profile)
        .manage(lock)
        .manage(registry)
        .manage(recovery)
        .invoke_handler(tauri::generate_handler![
            terminal,
            session_terminal,
            wait_output,
            watch_drops,
            watch_menu,
            quit_asks,
            window_state,
            pane_ready,
            pane_action,
            project_list,
            session_titles,
            session_busy,
            #[cfg(target_os = "macos")]
            set_keep_awake,
            open_link,
            usage_read,
            agent_replies,
            diagram_replies,
            usage_connect_claude,
            window_drag,
            window_zoom,
            window_attention,
            preview_file,
            #[cfg(target_os = "macos")]
            pasted_image,
            project_action,
            edit_project,
            delete_project,
            assign_tab,
            choose_folders,
            check_folder,
            list_folders,
            #[cfg(target_os = "macos")]
            suggest,
            #[cfg(target_os = "macos")]
            agent_models,
            save_task_image,
            read_task_image,
            board_action,
            queue_action,
            managed::managed_action,
            progress_action,
            run_control_action,
            recovery_notice,
            quit_unsaved,
            update::update_check,
            update::update_install,
            reorder_group,
            rename_tab,
            remember_tab,
            reopen_tab,
            list_sessions,
            select_session,
            create_session
        ])
        .setup(move |app| {
            update::register(app.handle())?;
            #[cfg(target_os = "macos")]
            menu_bar(app.handle())?;
            show(app.handle())?;
            #[cfg(all(target_os = "macos", debug_assertions))]
            if std::env::var_os("CANOPY_TEST").is_some()
                && std::env::var_os("CANOPY_OBSERVE").as_deref() == Some(std::ffi::OsStr::new("1"))
            {
                observe_fixture(app.handle().clone());
            }
            #[cfg(target_os = "macos")]
            {
                let handle = app.handle().clone();
                thread::spawn(move || {
                    let mut awake = None;
                    loop {
                        let busy = handle
                            .state::<queue::Runner>()
                            .needs_power(&handle.state::<Arc<Registry>>());
                        power::update(&mut awake, busy);
                        thread::sleep(Duration::from_millis(500));
                    }
                });
            }
            let handle = app.handle().clone();
            #[cfg(target_os = "macos")]
            let (mut badge, mut looks) = (badge::Badge::default(), 0u8);
            thread::spawn(move || loop {
                thread::sleep(Duration::from_millis(100));
                handle
                    .state::<Recovery>()
                    .flush(&handle.state::<Arc<Registry>>(), false);
                #[cfg(target_os = "macos")]
                {
                    looks = (looks + 1) % 10;
                    // The icon belongs to the app, and any window can reach it.
                    if let (0, Some(window)) = (looks, handle.webview_windows().values().next()) {
                        if let Some(count) = badge.look(handle.state::<Arc<Registry>>().waiting()) {
                            let count = (count > 0).then_some(count as i64);
                            let _ = window.set_badge_count(count);
                        }
                    }
                }
                if fs::remove_file(&wake).is_ok() {
                    if let Err(e) = show(&handle) {
                        eprintln!("reopen failed: {e}")
                    }
                }
                if tauri::is_dev() && fs::remove_file(&quit).is_ok() {
                    match save_workspace(&handle) {
                        Ok(()) => handle.exit(0),
                        Err(e) => eprintln!("{e}. Quit from the window to continue."),
                    }
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())?
        .run(|_app, event| match event {
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { .. } => {
                if let Err(error) = show(_app) {
                    eprintln!("reopen failed: {error}");
                }
            }
            RunEvent::Exit => shutdown(_app),
            RunEvent::ExitRequested {
                code: None, api, ..
            } => api.prevent_exit(),
            RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::Destroyed,
                ..
            } => {
                if let Ok(id) = window_id(&label) {
                    _app.state::<queue::Runner>()
                        .owners
                        .lock()
                        .unwrap()
                        .retain(|_, owner| *owner != id);
                    _app.state::<Arc<Registry>>().destroyed(id);
                    _app.state::<drops::Drops>().forget(id);
                    _app.state::<menu::Pages>().forget(id);
                    _app.state::<Recovery>().changed();
                    #[cfg(debug_assertions)]
                    notify("destroyed");
                }
            }
            RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, position }),
                ..
            } => {
                if let (Ok(id), Some(window)) = (window_id(&label), _app.get_webview_window(&label))
                {
                    // macOS gives the point in the pixels of the page.
                    // Windows gives it in the pixels of the display.
                    let scale = if cfg!(target_os = "macos") {
                        1.0
                    } else {
                        window.scale_factor().unwrap_or(1.0)
                    };
                    _app.state::<drops::Drops>().dropped(
                        id,
                        &paths,
                        position.x / scale,
                        position.y / scale,
                    );
                }
            }
            RunEvent::WindowEvent { label, event, .. }
                if matches!(
                    event,
                    tauri::WindowEvent::Resized(_)
                        | tauri::WindowEvent::Moved(_)
                        | tauri::WindowEvent::Focused(true)
                ) =>
            {
                if let (Ok(id), Some(window)) = (window_id(&label), _app.get_webview_window(&label))
                {
                    _app.state::<Recovery>().remember(
                        id,
                        &window,
                        matches!(event, tauri::WindowEvent::Focused(true)),
                    );
                }
            }
            _ => {}
        });
    Ok(())
}
