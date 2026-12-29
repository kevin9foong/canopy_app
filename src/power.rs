//! One idle-sleep request on the thread that watches work.
use anyhow::Result;

// The callback deliberately lacks Send and Sync. Windows execution state
// belongs to the calling thread, including when a run exits early.
type Release = Box<dyn FnOnce() -> bool>;

#[must_use = "keep the guard alive for the duration of the run"]
pub struct Awake(Option<Release>);

pub fn update(awake: &mut Option<Awake>, busy: bool) {
    if !busy {
        *awake = None;
    } else if awake.is_none() {
        match acquire(true) {
            Ok(guard) => *awake = Some(guard),
            Err(error) => eprintln!("Could not prevent idle sleep: {error}"),
        }
    }
}

fn acquire(enabled: bool) -> Result<Awake> {
    let guard = acquire_with(enabled, native::request)?;
    #[cfg(all(debug_assertions, not(test)))]
    if guard.0.is_some() {
        marker("released", "awake");
    }
    Ok(guard)
}

fn acquire_with(enabled: bool, request: impl FnOnce() -> Result<Release>) -> Result<Awake> {
    Ok(Awake(enabled.then(request).transpose()?))
}

impl Drop for Awake {
    fn drop(&mut self) {
        if let Some(release) = self.0.take() {
            if release() {
                #[cfg(all(debug_assertions, not(test)))]
                marker("awake", "released");
            } else {
                eprintln!("Could not release the idle sleep request");
            }
        }
    }
}

#[cfg(all(debug_assertions, not(test)))]
fn marker(old: &str, new: &str) {
    if let Some(dir) = std::env::var_os("CANOPY_TEST").map(std::path::PathBuf::from) {
        if dir.is_absolute() {
            let _ = std::fs::remove_file(dir.join(old));
            let _ = std::fs::write(dir.join(new), []);
        }
    }
}

#[cfg(windows)]
mod native {
    use super::*;
    use windows_sys::Win32::System::Power::{
        SetThreadExecutionState, ES_CONTINUOUS, ES_SYSTEM_REQUIRED,
    };

    pub(super) fn request() -> Result<Release> {
        // SAFETY: valid flags on a dedicated thread, no display request.
        let previous = unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) };
        anyhow::ensure!(previous != 0, "Windows refused the idle sleep request");
        // SAFETY: Awake keeps the reset on the same thread.
        Ok(Box::new(|| unsafe {
            SetThreadExecutionState(ES_CONTINUOUS) != 0
        }))
    }
}

#[cfg(target_os = "macos")]
mod native {
    use super::*;
    use std::ffi::{c_char, c_void};

    type StringRef = *const c_void;

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFStringCreateWithCString(
            allocator: *const c_void,
            text: *const c_char,
            encoding: u32,
        ) -> StringRef;
        fn CFRelease(value: StringRef);
    }

    #[link(name = "IOKit", kind = "framework")]
    extern "C" {
        fn IOPMAssertionCreateWithName(
            kind: StringRef,
            level: u32,
            name: StringRef,
            id: *mut u32,
        ) -> i32;
        fn IOPMAssertionRelease(id: u32) -> i32;
    }

    pub(super) fn request() -> Result<Release> {
        const UTF8: u32 = 0x0800_0100;
        const LEVEL_ON: u32 = 255;
        let mut id = 0;
        // SAFETY: static C strings, default allocator, and a writable ID.
        // Both created references stay live through the call and are released once.
        let status = unsafe {
            let kind = CFStringCreateWithCString(
                std::ptr::null(),
                c"PreventUserIdleSystemSleep".as_ptr(),
                UTF8,
            );
            anyhow::ensure!(!kind.is_null(), "Could not create power assertion type");
            let name = CFStringCreateWithCString(std::ptr::null(), c"Canopy run".as_ptr(), UTF8);
            if name.is_null() {
                CFRelease(kind);
                anyhow::bail!("Could not create power assertion name");
            }
            let status = IOPMAssertionCreateWithName(kind, LEVEL_ON, name, &mut id);
            CFRelease(name);
            CFRelease(kind);
            status
        };
        anyhow::ensure!(
            status == 0,
            "IOKit refused idle sleep prevention ({status})"
        );
        // SAFETY: successful creation gave us one assertion, consumed once.
        Ok(Box::new(move || unsafe { IOPMAssertionRelease(id) == 0 }))
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod native {
    pub(super) fn request() -> anyhow::Result<super::Release> {
        anyhow::bail!("Idle sleep prevention is unavailable on this platform")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{cell::Cell, rc::Rc};

    #[test]
    fn opt_out_skips_request_and_failure_propagates() {
        drop(acquire_with(false, || panic!("unexpected request")).unwrap());
        assert!(acquire_with(true, || anyhow::bail!("refused")).is_err());
    }

    #[test]
    fn consecutive_busy_checks_keep_the_same_request_until_idle() {
        let calls = Rc::new(Cell::new(0));
        let observed = calls.clone();
        let mut awake = Some(Awake(Some(Box::new(move || {
            calls.set(calls.get() + 1);
            true
        }))));
        update(&mut awake, true);
        update(&mut awake, true);
        assert_eq!(observed.get(), 0);
        update(&mut awake, false);
        update(&mut awake, false);
        assert_eq!(observed.get(), 1);
        assert!(awake.is_none());
    }

    #[test]
    fn early_error_releases_once() {
        let calls = Rc::new(Cell::new(0));
        let observed = calls.clone();
        let run = || -> Result<()> {
            let _guard = acquire_with(true, || {
                Ok(Box::new(move || {
                    calls.set(calls.get() + 1);
                    true
                }))
            })?;
            assert_eq!(observed.get(), 0);
            anyhow::bail!("run failed")
        };
        assert!(run().is_err());
        assert_eq!(observed.get(), 1);
    }
}
