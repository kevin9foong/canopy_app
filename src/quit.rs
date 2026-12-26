//! The question before Quit ends the shells.
//!
//! On macOS, Quit in the menu bar and Command+Q end an app at once. Every
//! shell of Canopy ends with it, and a key next to Command+W should not do
//! that with no question. The menu item asks the page of a window, and the
//! page asks the person.
use std::{collections::HashMap, sync::Mutex};
use tauri::ipc::Channel;

#[derive(Default)]
struct State<Sink> {
    /// The page of each window that can ask the person.
    sinks: HashMap<u32, Sink>,
    /// Quit was asked with no page to ask. The next page that comes asks.
    waiting: bool,
}

pub struct Quits<Sink = Channel<bool>>(Mutex<State<Sink>>);

impl<Sink> Default for Quits<Sink> {
    fn default() -> Self {
        Self(Mutex::new(State {
            sinks: HashMap::new(),
            waiting: false,
        }))
    }
}

/// A page that can be told to ask. False means the page has gone away,
/// such as after a reload.
pub trait Ask {
    fn ask(&self) -> bool;
}

impl Ask for Channel<bool> {
    fn ask(&self) -> bool {
        self.send(true).is_ok()
    }
}

impl<Sink: Ask> Quits<Sink> {
    pub fn watch(&self, window: u32, sink: Sink) {
        let mut state = self.0.lock().unwrap();
        if state.waiting && sink.ask() {
            state.waiting = false;
        }
        state.sinks.insert(window, sink);
    }

    pub fn forget(&self, window: u32) {
        self.0.lock().unwrap().sinks.remove(&window);
    }

    /// Asks the first of these windows whose page can be told, and gives
    /// that window. With none, the next page that comes asks.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub fn ask(&self, windows: impl IntoIterator<Item = u32>) -> Option<u32> {
        let mut state = self.0.lock().unwrap();
        for window in windows {
            if state.sinks.get(&window).is_some_and(Ask::ask) {
                state.waiting = false;
                return Some(window);
            }
            state.sinks.remove(&window);
        }
        state.waiting = true;
        None
    }
}

/// True when Quit can end the app. When the save of the workspace fails, the
/// windows show instead: each says so, and offers to quit without saving.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn may_end(save: impl FnOnce() -> bool, show: impl FnOnce() -> bool) -> bool {
    save() || !show()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{cell::Cell, rc::Rc};

    /// A page that counts the times it was asked.
    #[derive(Clone)]
    struct Page {
        asked: Rc<Cell<u32>>,
        here: bool,
    }

    impl Ask for Page {
        fn ask(&self) -> bool {
            if self.here {
                self.asked.set(self.asked.get() + 1);
            }
            self.here
        }
    }

    fn page(here: bool) -> Page {
        Page {
            asked: Rc::default(),
            here,
        }
    }

    #[test]
    fn the_first_window_that_can_be_told_asks() {
        let quits = Quits::default();
        let (second, third) = (page(true), page(true));
        quits.watch(2, second.clone());
        quits.watch(3, third.clone());
        // Window 1 has no page that listens. The windows come in the order
        // of the caller, which puts the one in use first.
        assert_eq!(quits.ask([1, 3, 2]), Some(3));
        assert_eq!((second.asked.get(), third.asked.get()), (0, 1));
        quits.forget(3);
        assert_eq!(quits.ask([1, 3, 2]), Some(2));
        assert_eq!((second.asked.get(), third.asked.get()), (1, 1));
    }

    #[test]
    fn a_page_that_has_gone_is_not_asked_again() {
        let quits = Quits::default();
        quits.watch(1, page(false));
        let second = page(true);
        quits.watch(2, second.clone());
        assert_eq!(quits.ask([1]), None);
        assert_eq!(quits.ask([1, 2]), Some(2));
        assert_eq!(second.asked.get(), 1);
    }

    #[test]
    fn with_no_page_the_next_page_that_comes_asks_once() {
        let quits = Quits::default();
        assert_eq!(quits.ask([1]), None);
        let (first, second) = (page(true), page(true));
        quits.watch(1, first.clone());
        quits.watch(2, second.clone());
        assert_eq!((first.asked.get(), second.asked.get()), (1, 0));
    }

    #[test]
    fn a_page_that_comes_with_no_quit_asked_does_not_ask() {
        let quits = Quits::default();
        let first = page(true);
        quits.watch(1, first.clone());
        assert_eq!(first.asked.get(), 0);
    }

    #[test]
    fn quit_stays_when_the_save_fails_and_a_window_can_say_so() {
        let shown = Cell::new(0);
        let show = |can: bool| {
            shown.set(shown.get() + 1);
            can
        };
        assert!(may_end(|| true, || show(true)));
        assert_eq!(shown.get(), 0);
        assert!(!may_end(|| false, || show(true)));
        assert_eq!(shown.get(), 1);
        assert!(may_end(|| false, || show(false)));
    }
}
