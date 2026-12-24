//! New releases of Canopy.
//!
//! A build made with `tauri.release.conf.json` carries the updater's public
//! key and the address of the release list. Other builds carry neither, so
//! they ask nothing of the network and never offer an update.

use serde::Serialize;
use std::{
    fs,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::{Update, UpdaterBuilder, UpdaterExt};
use ts_rs::TS;

/// A release that is newer than the running app.
#[derive(Debug, Serialize, TS)]
pub struct UpdateV1 {
    pub version: String,
}

#[test]
fn update_bindings_match() {
    let source = format!(
        "// Generated from src/update.rs\nexport {}\n",
        UpdateV1::decl()
    );
    if std::env::var_os("UPDATE_BINDINGS").is_some() {
        fs::write("src/update.ts", &source).unwrap();
    }
    assert_eq!(
        fs::read_to_string("src/update.ts")
            .unwrap()
            .replace("\r\n", "\n"),
        source
    );
}

/// Held while one window installs, so a second window cannot start.
#[derive(Default)]
struct Installing(tauri::async_runtime::Mutex<()>);

fn configured(app: &AppHandle) -> bool {
    app.config().plugins.0.contains_key("updater")
}

/// Call before any window opens. The commands rely on the plugin being there.
pub fn register(app: &AppHandle) -> tauri::Result<()> {
    if configured(app) {
        app.manage(Installing::default());
        app.plugin(tauri_plugin_updater::Builder::new().build())?;
    }
    Ok(())
}

fn updater(app: &AppHandle) -> Option<UpdaterBuilder> {
    configured(app).then(|| {
        // Bound a stalled connection, not the length of the download.
        app.updater_builder().configure_client(|client| {
            client
                .connect_timeout(Duration::from_secs(30))
                .read_timeout(Duration::from_secs(30))
        })
    })
}

async fn find(updater: UpdaterBuilder) -> Result<Option<Update>, String> {
    updater
        .build()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn update_check(window: tauri::WebviewWindow) -> Result<Option<UpdateV1>, String> {
    crate::authorize(&window)?;
    let Some(updater) = updater(window.app_handle()) else {
        return Ok(None);
    };
    Ok(find(updater).await?.map(|update| UpdateV1 {
        version: update.version,
    }))
}

/// Download the newest release, save the workspace, install and restart.
#[tauri::command]
pub async fn update_install(window: tauri::WebviewWindow) -> Result<(), String> {
    crate::authorize(&window)?;
    let app = window.app_handle().clone();
    let updater = updater(&app).ok_or("This build does not update itself")?;
    let installing = app.state::<Installing>();
    let _one = installing
        .0
        .try_lock()
        .map_err(|_| "An update is already installing")?;

    // On Windows, install starts the installer and ends this process without a
    // RunEvent::Exit. This hook does the exit cleanup there.
    let closing = Arc::new(AtomicBool::new(false));
    let updater = updater.on_before_exit({
        let (app, closing) = (app.clone(), closing.clone());
        move || {
            closing.store(true, Ordering::Release);
            crate::shutdown(&app);
            app.cleanup_before_exit();
        }
    });

    let update = find(updater).await?.ok_or("Canopy is already up to date")?;
    let package = update
        .download(|_, _| {}, || {})
        .await
        .map_err(|e| e.to_string())?;
    // Save after the download, so work done while it ran is kept.
    crate::save_workspace(&app)?;
    let installed = tauri::async_runtime::spawn_blocking(move || update.install(package))
        .await
        .map_err(|e| e.to_string())?;
    if let Err(error) = installed {
        if !closing.load(Ordering::Acquire) {
            return Err(error.to_string());
        }
        // The installer did not start, but the hook already hid the windows.
        // Restart the current version to bring them back.
        eprintln!("Update failed: {error}");
    }

    // The new process must not find this one still holding the profile.
    let _ = app.state::<fs::File>().unlock();
    app.restart()
}
