// Track the parser state and at most one pending UTF-8 lead byte.
#[derive(Default)]
pub(super) struct Control {
    state: State,
    pending_c2: bool,
}

#[derive(Default)]
enum State {
    #[default]
    Ground,
    Escape,
    Csi(u8),
    Osc,
    UntilSt,
}

impl Control {
    // xterm decodes UTF-8 before recognizing C1 controls. Normalize just
    // CSI and string delimiters for the grid, never the live stream or sequence.
    pub(super) fn feed(&mut self, mut data: &[u8], mut emit: impl FnMut(&[u8], Option<(u8, u8)>)) {
        if !self.pending_c2 && !data.contains(&0xc2) {
            self.scan(data, emit);
            return;
        }
        while !data.is_empty() {
            if self.pending_c2 {
                self.pending_c2 = false;
                let second = data[0];
                let escape = match second {
                    0x90 => b'P',
                    0x98 => b'X',
                    0x9b => b'[',
                    0x9c => b'\\',
                    0x9d => b']',
                    0x9e => b'^',
                    0x9f => b'_',
                    _ => {
                        self.scan(&[0xc2], &mut emit);
                        continue;
                    }
                };
                self.scan(&[0x1b, escape], &mut emit);
                data = &data[1..];
            } else if let Some(i) = data.iter().position(|&b| b == 0xc2) {
                self.scan(&data[..i], &mut emit);
                self.pending_c2 = true;
                data = &data[i + 1..];
            } else {
                self.scan(data, &mut emit);
                break;
            }
        }
    }

    // Only forward the delimiters to the grid. Passing the payload to vte
    // can allocate an entire title or mistake a UTF-8 continuation byte
    // for ST in a DCS. Active views still receive the original byte stream.
    fn scan(&mut self, data: &[u8], mut emit: impl FnMut(&[u8], Option<(u8, u8)>)) {
        use State::*;
        if matches!(self.state, Ground) && !data.contains(&0x1b) {
            emit(data, None);
            return;
        }
        let mut start = 0;
        for (i, &b) in data.iter().enumerate() {
            match (&self.state, b) {
                (Osc | UntilSt, 0x1b | 0x18 | 0x1a) | (Osc, 7) => {
                    start = i;
                    self.state = if b == 0x1b { Escape } else { Ground };
                }
                (Osc | UntilSt, _) => {}
                (_, 0x1b) => self.state = Escape,
                (Escape, b']' | b'P' | b'X' | b'^' | b'_') => {
                    emit(&data[start..=i], None);
                    self.state = if b == b']' { Osc } else { UntilSt };
                }
                // Split the stream at ordinary ED and EL so the caller can
                // inspect the cursor before later output changes the viewport.
                (Escape, b'[') => self.state = Csi(0),
                (Escape, b'c') => {
                    emit(&data[start..=i], Some((b, 0)));
                    start = i + 1;
                    self.state = Ground;
                }
                (Csi(_), b'?' | b';' | b':') => self.state = Csi(u8::MAX),
                (Csi(n), b'0'..=b'9') => {
                    self.state = Csi(n.saturating_mul(10).saturating_add(b - b'0'))
                }
                (Csi(n), b'J' | b'K' | b'h' | b'l' | b'S') => {
                    // Mode switches and history clears can reset vt100's
                    // scrollback offset. Account for preceding output first.
                    if start < i {
                        emit(&data[start..i], None);
                    }
                    let erase = matches!(b, b'J' | b'K').then_some((b, *n));
                    emit(&data[i..=i], erase);
                    start = i + 1;
                    self.state = Ground;
                }
                (Csi(_), _) => self.state = Ground,
                (Escape, 0x18 | 0x1a | 0x20..=0x7e) => self.state = Ground,
                _ => {}
            }
        }
        if !matches!(self.state, Osc | UntilSt) && start < data.len() {
            emit(&data[start..], None);
        }
    }

    pub(super) fn resume(&self, bytes: &mut Vec<u8>) -> bool {
        let prefix: &[u8] = match self.state {
            // A nonnumeric OSC id aborts xterm's handler selection. DCS
            // parameter '0' followed by '?' forces DCS_IGNORE even if the
            // original header hasn't reached its final byte yet.
            State::Osc => b"\x1b]x",
            State::UntilSt => b"\x1bP0?",
            State::Escape => b"\x1b",
            State::Ground | State::Csi(_) => return false,
        };
        bytes.extend_from_slice(prefix);
        if self.pending_c2 {
            bytes.push(0xc2);
        }
        true
    }
}
