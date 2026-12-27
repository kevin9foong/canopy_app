//! Settings of the macOS webview that it does not offer in public. Each one
//! is asked for by name first, so a WebKit without it keeps its default.

use objc2::{
    msg_send,
    rc::Retained,
    runtime::{AnyClass, AnyObject, Bool},
    sel,
};
use objc2_foundation::{NSArray, NSString};
use tauri::WebviewWindow;

/// Lets the page draw as often as the display shows a new picture. WebKit
/// holds a page near 60 frames a second, also on a display with 120.
pub fn follow_display(window: &WebviewWindow) -> tauri::Result<()> {
    window.with_webview(|webview| {
        // SAFETY: Tauri runs this on the main thread and gives a live
        // WKWebView. The selectors are checked before they are sent, and
        // their types are those of WKPreferencesPrivate.h.
        unsafe {
            let view = &*webview.inner().cast::<AnyObject>();
            let configuration: Retained<AnyObject> = msg_send![view, configuration];
            let preferences: Retained<AnyObject> = msg_send![&configuration, preferences];
            set_feature(
                &preferences,
                "PreferPageRenderingUpdatesNear60FPSEnabled",
                false,
            );
        }
    })
}

/// SAFETY: `preferences` is a WKPreferences, on the main thread.
unsafe fn set_feature(preferences: &AnyObject, name: &str, on: bool) {
    let class: &AnyClass = preferences.class();
    let set = sel!(_setEnabled:forFeature:);
    if class.class_method(sel!(_features)).is_none() || class.instance_method(set).is_none() {
        return;
    }
    let features: Retained<NSArray<AnyObject>> = msg_send![class, _features];
    for feature in features {
        let key: Retained<NSString> = msg_send![&feature, key];
        if key.to_string() == name {
            let _: () = msg_send![preferences, _setEnabled: Bool::new(on), forFeature: &*feature];
        }
    }
}

/// Keeps the page drawing while other windows cover it, for a benchmark
/// that runs behind the work of a person.
#[cfg(debug_assertions)]
pub fn draw_when_covered(window: &WebviewWindow) -> tauri::Result<()> {
    window.with_webview(|webview| {
        // SAFETY: as above, with the type of WKWebViewPrivate.h.
        unsafe {
            let view = &*webview.inner().cast::<AnyObject>();
            let set = sel!(_setWindowOcclusionDetectionEnabled:);
            if view.class().instance_method(set).is_some() {
                let _: () = msg_send![view, _setWindowOcclusionDetectionEnabled: Bool::NO];
                // A page that opened behind a window stays hidden until its
                // view changes.
                let _: () = msg_send![view, setHidden: Bool::YES];
                let _: () = msg_send![view, setHidden: Bool::NO];
            }
        }
    })
}
