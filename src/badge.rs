//! The number on the icon of Canopy in the Dock: how many panes wait for a
//! person, who can be in another app and miss the bounce of the icon.

#[derive(Default)]
pub struct Badge {
    seen: usize,
    shown: usize,
}

impl Badge {
    /// The number that the icon must show now, if it shows another one. A bell
    /// in a pane in view is gone at the next read, so a number counts only when
    /// a second look finds it too. Zero counts at once.
    pub fn look(&mut self, waiting: usize) -> Option<usize> {
        let settled = waiting == self.seen || waiting == 0;
        self.seen = waiting;
        if !settled || waiting == self.shown {
            return None;
        }
        self.shown = waiting;
        Some(waiting)
    }
}

#[test]
fn the_number_shows_when_it_holds_and_goes_when_nothing_waits() {
    let mut badge = Badge::default();
    assert_eq!(badge.look(0), None);
    // A bell that is gone at the next look shows nothing.
    assert_eq!(badge.look(1), None);
    assert_eq!(badge.look(0), None);
    assert_eq!(badge.look(2), None);
    assert_eq!(badge.look(2), Some(2));
    assert_eq!(badge.look(2), None);
    assert_eq!(badge.look(1), None);
    assert_eq!(badge.look(1), Some(1));
    assert_eq!(badge.look(0), Some(0));
}
