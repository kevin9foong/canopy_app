//! The items of the menu bar of macOS that the page of a window answers.
//!
//! An item such as Settings does what its key does in the page, so the page
//! hears its name and presses that key. Quit goes to the page as well: Quit
//! and Command+Q end an app at once, and every shell of Canopy ends with it.
//! A key next to Command+W should not do that with no question, so the page
//! asks the person.
use std::{collections::HashMap, sync::Mutex};
use tauri::ipc::Channel;

#[derive(Default)]
struct State<Sink> {
    /// The page of each window that can hear an item.
    sinks: HashMap<u32, Sink>,
    /// An item was chosen with no page to hear it. The next page that comes
    /// hears it.
    waiting: Option<String>,
}

pub struct Pages<Sink = Channel<String>>(Mutex<State<Sink>>);

impl<Sink> Default for Pages<Sink> {
    fn default() -> Self {
        Self(Mutex::new(State {
            sinks: HashMap::new(),
            waiting: None,
        }))
    }
}

/// A page that can be told of an item. False means the page has gone away,
/// such as after a reload.
pub trait Page {
    fn tell(&self, item: &str) -> bool;
}

impl Page for Channel<String> {
    fn tell(&self, item: &str) -> bool {
        self.send(item.to_owned()).is_ok()
    }
}

impl<Sink: Page> Pages<Sink> {
    pub fn watch(&self, window: u32, sink: Sink) {
        let mut state = self.0.lock().unwrap();
        if state.waiting.as_ref().is_some_and(|item| sink.tell(item)) {
            state.waiting = None;
        }
        state.sinks.insert(window, sink);
    }

    pub fn forget(&self, window: u32) {
        self.0.lock().unwrap().sinks.remove(&window);
    }

    /// Tells the first of these windows whose page can be told, and gives
    /// that window. With none, the next page that comes hears the item.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub fn tell(&self, windows: impl IntoIterator<Item = u32>, item: &str) -> Option<u32> {
        let mut state = self.0.lock().unwrap();
        for window in windows {
            if state.sinks.get(&window).is_some_and(|page| page.tell(item)) {
                state.waiting = None;
                return Some(window);
            }
            state.sinks.remove(&window);
        }
        state.waiting = Some(item.to_owned());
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
    use std::{
        cell::{Cell, RefCell},
        rc::Rc,
    };

    /// A page that keeps the items it was told.
    #[derive(Clone)]
    struct Fake {
        told: Rc<RefCell<Vec<String>>>,
        here: bool,
    }

    impl Page for Fake {
        fn tell(&self, item: &str) -> bool {
            if self.here {
                self.told.borrow_mut().push(item.to_owned());
            }
            self.here
        }
    }

    fn page(here: bool) -> Fake {
        Fake {
            told: Rc::default(),
            here,
        }
    }

    #[test]
    fn the_first_window_that_can_be_told_hears_the_item() {
        let pages = Pages::default();
        let (second, third) = (page(true), page(true));
        pages.watch(2, second.clone());
        pages.watch(3, third.clone());
        // Window 1 has no page that listens. The windows come in the order
        // of the caller, which puts the one in use first.
        assert_eq!(pages.tell([1, 3, 2], "quit"), Some(3));
        assert_eq!(*third.told.borrow(), ["quit"]);
        assert!(second.told.borrow().is_empty());
        pages.forget(3);
        assert_eq!(pages.tell([1, 3, 2], "settings.open"), Some(2));
        assert_eq!(*second.told.borrow(), ["settings.open"]);
        assert_eq!(*third.told.borrow(), ["quit"]);
    }

    #[test]
    fn a_page_that_has_gone_is_not_told_again() {
        let pages = Pages::default();
        pages.watch(1, page(false));
        let second = page(true);
        pages.watch(2, second.clone());
        assert_eq!(pages.tell([1], "quit"), None);
        assert_eq!(pages.tell([1, 2], "quit"), Some(2));
        assert_eq!(*second.told.borrow(), ["quit"]);
    }

    #[test]
    fn with_no_page_the_next_page_that_comes_hears_the_last_item_once() {
        let pages = Pages::default();
        assert_eq!(pages.tell([1], "settings.open"), None);
        assert_eq!(pages.tell([1], "quit"), None);
        let (first, second) = (page(true), page(true));
        pages.watch(1, first.clone());
        pages.watch(2, second.clone());
        assert_eq!(*first.told.borrow(), ["quit"]);
        assert!(second.told.borrow().is_empty());
    }

    #[test]
    fn a_page_that_comes_with_nothing_chosen_hears_nothing() {
        let pages = Pages::default();
        let first = page(true);
        pages.watch(1, first.clone());
        assert!(first.told.borrow().is_empty());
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
