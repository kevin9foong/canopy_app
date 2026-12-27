//! The folder picker of the system: Finder on macOS, Explorer on Windows.
use rfd::{AsyncFileDialog, FileHandle};
use std::{future::Future, pin::Pin};

type Picking = Pin<Box<dyn Future<Output = Vec<FileHandle>> + Send>>;

/// The folders that the person chose, or none when they cancelled. With
/// `one`, the picker lets them choose a single folder.
pub async fn folders(window: tauri::WebviewWindow, one: bool) -> Result<Vec<String>, String> {
    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    let parent = window.clone();
    // macOS opens the picker on the main thread only. Its answer is awaited
    // off that thread, so the app goes on while the picker is open.
    window
        .run_on_main_thread(move || {
            let dialog = AsyncFileDialog::new().set_parent(&parent);
            let picking: Picking = if one {
                let folder = dialog.pick_folder();
                Box::pin(async { folder.await.into_iter().collect() })
            } else {
                let folders = dialog.pick_folders();
                Box::pin(async { folders.await.unwrap_or_default() })
            };
            let _ = sender.try_send(picking);
        })
        .map_err(|e| e.to_string())?;
    let picking = receiver
        .recv()
        .await
        .ok_or("The folder picker did not open")?;
    let chosen = picking.await;
    chosen
        .iter()
        .map(|folder| {
            let path = folder.path().to_str().map(str::to_owned);
            path.ok_or_else(|| "A chosen folder has a path that is not text".to_owned())
        })
        .collect()
}
