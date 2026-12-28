use super::status::Status;

// Track the parser state and at most one pending UTF-8 lead byte.
#[derive(Default)]
pub(super) struct Control {
    state: State,
    pending_c2: bool,
    // The last byte belongs to a printed character, so CSI b can repeat it.
    printed: bool,
    // The current OSC payload, up to OSC_LIMIT bytes, and whether its
    // terminator has started with ESC.
    osc: Vec<u8>,
    osc_ending: bool,
    // What the shell last reported about itself: its title in OSC 0 or 2,
    // and its folder in OSC 7 or OSC 9;9.
    pub(super) title: Option<String>,
    pub(super) cwd: Option<String>,
    // The program rang the bell. A BEL that ends an OSC string is no bell.
    pub(super) rang: bool,
    // The program asked whether this terminal reads its reports.
    pub(super) asked: bool,
    pub(super) status: Status,
}

/// Takes the place of an erase command: the program of a task ended.
pub(super) const ENDED: u8 = b'D';

// The longest report of OSC 7501.
const OSC_LIMIT: usize = 4096;

// Titles come from the program in the terminal. Keep them short and free of
// control characters before they reach the window chrome.
pub(super) fn label(bytes: &[u8]) -> Option<String> {
    let text: String = String::from_utf8_lossy(bytes)
        .chars()
        .filter(|c| !c.is_control())
        .take(256)
        .collect();
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_owned())
}

// A folder comes from the program in the terminal too, and new shells
// start in it. It is a path, so it is kept whole or not at all: a shorter
// or trimmed path names another folder. A network path is refused, because
// a look at it sends this computer to a server that the output chose.
fn folder(bytes: &[u8]) -> Option<String> {
    let path = std::str::from_utf8(bytes).ok()?;
    let network = path.starts_with("\\\\") || path.starts_with("//");
    (!path.is_empty() && !network && !path.contains(char::is_control)).then(|| path.to_owned())
}

// The name of this computer, as shells write it in OSC 7.
pub fn local_name() -> Option<&'static str> {
    static NAME: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    NAME.get_or_init(|| {
        #[cfg(target_os = "macos")]
        {
            let mut name = [0u8; 256];
            // SAFETY: the buffer is writable for the length passed, less
            // one byte so that the name always ends inside it.
            let failed =
                unsafe { libc::gethostname(name.as_mut_ptr().cast(), name.len() - 1) } != 0;
            let end = name.iter().position(|b| *b == 0)?;
            (!failed && end > 0).then(|| String::from_utf8_lossy(&name[..end]).into_owned())
        }
        #[cfg(windows)]
        {
            std::env::var("COMPUTERNAME").ok()
        }
        #[cfg(not(any(target_os = "macos", windows)))]
        {
            None
        }
    })
    .as_deref()
}

// A folder on another computer, such as the one at the far end of ssh, is
// not a folder here, even when this computer has one with the same path.
pub(super) fn same_computer(host: &[u8], local: Option<&str>) -> bool {
    let short = |name: &str| {
        name.split('.')
            .next()
            .unwrap_or_default()
            .to_ascii_lowercase()
    };
    let Ok(host) = std::str::from_utf8(host) else {
        return false;
    };
    host.is_empty()
        || host.eq_ignore_ascii_case("localhost")
        || local.is_some_and(|local| short(host) == short(local))
}

// OSC 7 carries file://host/path with percent-encoded bytes.
fn osc7_path(uri: &[u8], local: Option<&str>) -> Option<String> {
    let rest = uri.strip_prefix(b"file://")?;
    let slash = rest.iter().position(|b| *b == b'/')?;
    if !same_computer(&rest[..slash], local) {
        return None;
    }
    let path = &rest[slash..];
    let hex = |b: Option<&u8>| b.and_then(|b| (*b as char).to_digit(16));
    let mut bytes = Vec::with_capacity(path.len());
    let mut i = 0;
    while i < path.len() {
        match (path[i], hex(path.get(i + 1)), hex(path.get(i + 2))) {
            (b'%', Some(high), Some(low)) => {
                bytes.push((high * 16 + low) as u8);
                i += 3;
            }
            (byte, ..) => {
                bytes.push(byte);
                i += 1;
            }
        }
    }
    folder(&bytes)
}

#[derive(Default)]
enum State {
    #[default]
    Ground,
    Escape,
    Csi(u16),
    Osc,
    UntilSt,
}

fn printable(byte: u8) -> bool {
    byte >= 0x20 && byte != 0x7f
}

impl Control {
    // xterm decodes UTF-8 before recognizing C1 controls. Normalize just
    // CSI and string delimiters for the grid, never the live stream or sequence.
    pub(super) fn feed(&mut self, mut data: &[u8], mut emit: impl FnMut(&[u8], Option<(u8, u16)>)) {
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
    fn scan(&mut self, data: &[u8], mut emit: impl FnMut(&[u8], Option<(u8, u16)>)) {
        use State::*;
        if matches!(self.state, Ground) && !data.contains(&0x1b) {
            self.rang |= data.contains(&7);
            self.printed = data.last().map_or(self.printed, |&b| printable(b));
            emit(data, None);
            return;
        }
        let mut start = 0;
        for (i, &b) in data.iter().enumerate() {
            let ground = matches!(self.state, Ground);
            match (&self.state, b) {
                (Osc | UntilSt, 0x1b | 0x18 | 0x1a) | (Osc, 7) => {
                    start = i;
                    match (&self.state, b) {
                        (Osc, 7) => {
                            if let Some(code) = self.report() {
                                emit(&[], Some((ENDED, code)));
                            }
                        }
                        (Osc, 0x1b) => self.osc_ending = true,
                        _ => {}
                    }
                    self.state = if b == 0x1b { Escape } else { Ground };
                }
                (Osc, _) => {
                    // Keep one byte past the limit to mark it as oversized.
                    if self.osc.len() <= OSC_LIMIT {
                        self.osc.push(b);
                    }
                }
                (UntilSt, _) => {}
                (_, 7) => self.rang = true,
                (_, 0x1b) => {
                    self.osc_ending = false;
                    self.state = Escape;
                }
                (Escape, b']' | b'P' | b'X' | b'^' | b'_') => {
                    emit(&data[start..=i], None);
                    self.osc_ending = false;
                    self.osc.clear();
                    self.state = if b == b']' { Osc } else { UntilSt };
                }
                // ESC \ ends the string. Any other byte abandons it.
                (Escape, b'\\') if self.osc_ending => {
                    self.osc_ending = false;
                    if let Some(code) = self.report() {
                        emit(&[], Some((ENDED, code)));
                    }
                    self.state = Ground;
                }
                // Split the stream at ordinary ED and EL so the caller can
                // inspect the cursor before later output changes the viewport.
                (Escape, b'[') => self.state = Csi(0),
                (Escape, b'c') => {
                    self.status.reset();
                    emit(&data[start..=i], Some((b, 0)));
                    start = i + 1;
                    self.state = Ground;
                }
                (Csi(_), 0x20..=0x2f | 0x3a..=0x3f) => self.state = Csi(u16::MAX),
                (Csi(n), b'0'..=b'9') => {
                    self.state = Csi(n.saturating_mul(10).saturating_add((b - b'0').into()))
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
                (Csi(n), b'b') => {
                    emit(&data[start..i], None);
                    let repeat = self.printed && *n != u16::MAX;
                    emit(&data[i..=i], repeat.then_some((b, *n)));
                    start = i + 1;
                    self.state = Ground;
                }
                (Csi(_), _) => self.state = Ground,
                (Escape, 0x18 | 0x1a | 0x20..=0x7e) => self.state = Ground,
                _ => {}
            }
            // Any finished sequence ends the chance to repeat, as in xterm.
            if matches!(self.state, Ground) {
                self.printed = ground && printable(b);
            }
        }
        if !matches!(self.state, Osc | UntilSt) && start < data.len() {
            emit(&data[start..], None);
        }
    }

    // Act on a complete OSC payload such as "2;title". Returns the exit code
    // of the program that Canopy started here, when it ended.
    fn report(&mut self) -> Option<u16> {
        let mut ended = None;
        if self.osc.len() <= OSC_LIMIT {
            let mut parts = self.osc.splitn(2, |b| *b == b';');
            match (parts.next(), parts.next().unwrap_or_default()) {
                (Some(b"0" | b"2"), text) => self.title = label(text),
                (Some(b"133"), text) => {
                    self.status.mark(text);
                    ended = text
                        .strip_prefix(b"D;")
                        .and_then(|text| text.strip_suffix(b";aid=canopy"))
                        .and_then(|code| std::str::from_utf8(code).ok()?.parse().ok());
                }
                (Some(b"7501"), b"?") => self.asked = true,
                (Some(b"7501"), text) => self.status.report(text),
                (Some(b"7"), uri) => self.cwd = osc7_path(uri, local_name()),
                // Windows shells report their folder as OSC 9;9;"path".
                (Some(b"9"), rest) => {
                    if let Some(path) = rest.strip_prefix(b"9;") {
                        let quoted = path
                            .strip_prefix(b"\"")
                            .and_then(|path| path.strip_suffix(b"\""));
                        self.cwd = folder(quoted.unwrap_or(path));
                    }
                }
                _ => {}
            }
        }
        self.osc.clear();
        ended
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
