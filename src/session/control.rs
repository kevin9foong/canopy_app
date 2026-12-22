// Only track 7-bit control strings. An ESC always interrupts the previous
// string, so even a split ST (ESC followed by '\') leaves a fresh escape.
#[derive(Default)]
pub(super) struct Control(State);

#[derive(Default)]
enum State {
    #[default]
    Ground,
    Escape,
    Osc,
    UntilSt,
}

impl Control {
    // Only forward the delimiters to the grid. Passing the payload to vte
    // can allocate an entire title or mistake a UTF-8 continuation byte
    // for ST in a DCS. Active views still receive the original byte stream.
    pub(super) fn feed(&mut self, data: &[u8], mut emit: impl FnMut(&[u8])) {
        use State::*;
        if matches!(self.0, Ground) && !data.contains(&0x1b) {
            emit(data);
            return;
        }
        let mut start = 0;
        for (i, &b) in data.iter().enumerate() {
            match (&self.0, b) {
                (Osc | UntilSt, 0x1b | 0x18 | 0x1a) | (Osc, 7) => {
                    start = i;
                    self.0 = if b == 0x1b { Escape } else { Ground };
                }
                (Osc | UntilSt, _) => {}
                (_, 0x1b) => self.0 = Escape,
                (Escape, b']' | b'P' | b'X' | b'^' | b'_') => {
                    emit(&data[start..=i]);
                    self.0 = if b == b']' { Osc } else { UntilSt };
                }
                (Escape, 0x18 | 0x1a | 0x20..=0x7e) => self.0 = Ground,
                _ => {}
            }
        }
        if !matches!(self.0, Osc | UntilSt) && start < data.len() {
            emit(&data[start..]);
        }
    }

    pub(super) fn resume(&self) -> Option<&'static [u8]> {
        match self.0 {
            // A nonnumeric OSC id aborts xterm's handler selection. DCS
            // parameter '0' followed by '?' forces DCS_IGNORE even if the
            // original header hasn't reached its final byte yet.
            State::Osc => Some(b"\x1b]x"),
            State::UntilSt => Some(b"\x1bP0?"),
            State::Escape => Some(b"\x1b"),
            State::Ground => None,
        }
    }
}
