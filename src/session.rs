use crate::catalog::BellV1;
use anyhow::{Context, Result};
use portable_pty::{native_pty_system, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
#[cfg(windows)]
use std::os::windows::io::{FromRawHandle, OwnedHandle};
use std::{
    collections::VecDeque,
    io::{Read, Write},
    sync::{Arc, Condvar, Mutex},
    thread,
    time::Duration,
};
use ts_rs::TS;
#[cfg(windows)]
use windows_sys::Win32::System::JobObjects::*;

mod control;
pub use control::local_name;
#[cfg(test)]
mod control_tests;
#[cfg(target_os = "macos")]
mod mac;
#[cfg(test)]
mod resize_tests;
mod status;
pub use status::Work;
#[cfg(target_os = "macos")]
pub use status::{End, Now};
#[cfg(test)]
mod wrap_tests;

#[derive(TS, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RequestV1 {
    Read { after: Option<u32> },
    Input { data: String },
    Resize { rows: u16, cols: u16 },
    Quit,
}

#[derive(TS, Serialize, Debug)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ReplyV1 {
    Frame {
        seq: u32,
        rows: u16,
        cols: u16,
        reset: bool,
        bytes: Vec<u8>,
    },
    Ended,
    Ok,
}

#[test]
fn bindings_match() {
    let source = format!(
        "// Generated from src/session.rs\nexport {}\nexport {}\n",
        RequestV1::decl(),
        ReplyV1::decl()
    );
    if std::env::var_os("UPDATE_BINDINGS").is_some() {
        std::fs::write("src/api.ts", &source).unwrap();
    }
    assert_eq!(
        std::fs::read_to_string("src/api.ts")
            .unwrap()
            .replace("\r\n", "\n"),
        source
    );
}

const LIMIT: usize = 65536;
// A pane gets no more of the output than this in one frame.
const FRAME: usize = 4 * LIMIT;
// A picture that the pane has not read stays, with the output after it, up
// to this much. The largest file that a pane shows is 20 MB, and a program
// sends it as 27 MB of text.
#[cfg(not(test))]
const PICTURES: usize = 32 * 1024 * 1024;
#[cfg(test)]
const PICTURES: usize = 16 * LIMIT;
const HISTORY_ROWS: usize = 10_000;
const HISTORY_BYTES: usize = 1024 * 1024;

fn underlying_screen(screen: &vt100::Screen) -> vt100::Parser {
    let mut copy = vt100::Parser::default();
    *copy.screen_mut() = screen.clone();
    copy.process(b"\x1b[?1049l");
    copy
}

#[derive(Default)]
struct History {
    cleared: Option<ClearBoundary>,
}

#[derive(Clone, Copy)]
struct ClearBoundary {
    depth: usize,
    // Newest first. vt100 leaves history rows unchanged even on resize.
    suffix: [u64; 8],
}

impl ClearBoundary {
    fn capture(screen: &mut vt100::Screen) -> Option<Self> {
        screen.set_scrollback(HISTORY_ROWS);
        let depth = screen.scrollback();
        let mut suffix = [0; 8];
        for (i, marker) in suffix.iter_mut().take(depth).enumerate() {
            screen.set_scrollback(i + 1);
            *marker = history_marker(screen);
        }
        screen.set_scrollback(0);
        (depth > 0).then_some(Self { depth, suffix })
    }

    fn reached(&self, screen: &mut vt100::Screen, count: usize, offset: usize) -> bool {
        // At least this many rows were added. Until the first possible
        // eviction, the depth alone gives the exact boundary.
        if offset <= count.saturating_sub(self.depth) {
            return false;
        }
        // RIS replaces the ring without calling History. Below capacity,
        // only the original depth can contain the erased suffix. Confirm
        // its identity before dropping rows in the replacement ring.
        if count < HISTORY_ROWS && count - offset + 1 != self.depth {
            return false;
        }
        // Only the older end can be evicted. Match every surviving marker,
        // stopping conservatively if the whole available suffix repeats.
        let matched =
            self.suffix
                .iter()
                .take(count - offset + 1)
                .enumerate()
                .all(|(i, &marker)| {
                    screen.set_scrollback(offset + i);
                    history_marker(screen) == marker
                });
        screen.set_scrollback(offset);
        matched
    }
}

fn history_marker(screen: &vt100::Screen) -> u64 {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut hash = DefaultHasher::new();
    screen
        .rows_formatted(0, u16::MAX)
        .next()
        .unwrap()
        .hash(&mut hash);
    hash.finish()
}

impl vt100::Callbacks for History {
    fn unhandled_csi(
        &mut self,
        screen: &mut vt100::Screen,
        _: Option<u8>,
        _: Option<u8>,
        params: &[&[u16]],
        command: char,
    ) {
        if command == 'J' && params.first().and_then(|p| p.first()) == Some(&3) {
            // Honor an erase even if the shell switched to a temporary screen.
            let mut copy;
            let screen = if screen.alternate_screen() {
                copy = underlying_screen(screen);
                copy.screen_mut()
            } else {
                screen
            };
            self.cleared = ClearBoundary::capture(screen);
        }
    }
}

// The character before the cursor, with its combining marks.
fn printed_character(screen: &vt100::Screen) -> Option<&str> {
    let (row, col) = screen.cursor_position();
    let mut cell = screen.cell(row, col.checked_sub(1)?)?;
    if cell.is_wide_continuation() {
        cell = screen.cell(row, col.checked_sub(2)?)?;
    }
    cell.has_contents().then(|| cell.contents())
}

// vt100 stores a wrap on the preceding row, xterm on the next one.
// Erasing the first visible row breaks that link in xterm even when the
// predecessor is immutable history. Track offsets from the newest row.
#[derive(Default)]
struct WrapBreaks(VecDeque<usize>);

impl WrapBreaks {
    fn process(&mut self, parser: &mut vt100::Parser<History>, data: &[u8]) {
        // A single CSI S scrolls at most 200 rows. Process ordinary
        // output in bounded blocks so the offset cannot saturate.
        let limit = if self.0.is_empty() {
            usize::MAX
        } else {
            HISTORY_ROWS / 2
        };
        for mut rest in data.chunks(limit) {
            if !self.0.is_empty() {
                parser.screen_mut().set_scrollback(1);
            }
            while let Some((byte, next)) = rest.split_first() {
                if byte & 0xc0 != 0x80 {
                    break;
                }
                parser.process(std::slice::from_ref(byte));
                rest = next;
            }
            parser.process(rest);
            if !self.0.is_empty() {
                self.advance(parser.screen_mut());
            }
        }
    }

    fn advance(&mut self, screen: &mut vt100::Screen) {
        // While scrolled back one row, vt100 increments the offset with
        // each scroll even at capacity. No row content or hashes needed.
        let added = screen.scrollback().saturating_sub(1);
        screen.set_scrollback(0);
        if added > 0 {
            for offset in &mut self.0 {
                *offset += added;
            }
            while self.0.back().is_some_and(|offset| *offset > HISTORY_ROWS) {
                self.0.pop_back();
            }
        }
    }

    fn erase(&mut self, screen: &mut vt100::Screen, command: u8, mode: u16) {
        if command == b'c' {
            self.0.clear();
            return;
        }
        if screen.alternate_screen() {
            return;
        }
        let (row, col) = screen.cursor_position();
        let touches_top = match (command, mode) {
            (b'J', 1 | 2) => true,
            (b'K', 2) => row == 0,
            (_, 0) => row == 0 && col == 0,
            _ => false,
        };
        if !touches_top {
            return;
        }
        screen.set_scrollback(1);
        if screen.scrollback() == 1 && screen.row_wrapped(0) && self.0.front() != Some(&1) {
            self.0.push_front(1);
        }
        screen.set_scrollback(0);
    }
}

fn history_bytes(
    screen: &mut vt100::Screen,
    cleared: Option<ClearBoundary>,
    breaks: &WrapBreaks,
) -> (Vec<u8>, bool) {
    let (rows, cols) = screen.size();
    screen.set_scrollback(HISTORY_ROWS);
    let count = screen.scrollback();
    let mut lines = Vec::new();
    let mut size = usize::from(rows - 1);
    let mut continues = false;
    // Draw two spaces starting at the right margin to mark the successor
    // as wrapped. Erase the second space and back up to paint the full row.
    // This also works when xterm and vt100 disagree on a glyph's width.
    let wrap = format!("\x1b[{cols}G  \r\x1b[X\x1b[A");
    for offset in 1..=count {
        screen.set_scrollback(offset);
        if cleared
            .as_ref()
            .is_some_and(|cut| cut.reached(screen, count, offset))
        {
            break;
        }
        // Format only the first physical row so wrapping cannot move the
        // cursor between rows. Never wrap a clipped wide glyph on resize.
        let clipped = screen.cell(0, cols - 1).is_some_and(|c| c.is_wide());
        let width = cols - u16::from(clipped);
        let line = screen.rows_formatted(0, width).next().unwrap();
        let wrapped = screen.row_wrapped(0)
            && !clipped
            && screen.cell(0, cols).is_none()
            && screen
                .cell(0, cols - 1)
                .is_some_and(|c| c.has_contents() || c.is_wide_continuation())
            && breaks.0.binary_search(&offset).is_err();
        let (before, after) = if wrapped {
            (wrap.as_bytes(), b"\x1b[0m\r\x1b[B".as_slice())
        } else {
            (&[][..], b"\x1b[0m\r\n".as_slice())
        };
        let length = before.len() + line.len() + after.len();
        if size + length > HISTORY_BYTES {
            break;
        }
        if offset == 1 {
            continues = wrapped;
        }
        size += length;
        lines.push((before, line, after));
    }
    screen.set_scrollback(0);
    if lines.is_empty() {
        return (Vec::new(), false);
    }
    let mut bytes = Vec::with_capacity(size);
    for (before, line, after) in lines.into_iter().rev() {
        bytes.extend_from_slice(before);
        bytes.extend(line);
        bytes.extend_from_slice(after);
    }
    // Push the last rows above the viewport before repainting it.
    bytes.resize(size, b'\n');
    (bytes, continues)
}

fn restore_screen(
    screen: &mut vt100::Screen,
    cleared: Option<ClearBoundary>,
    breaks: &WrapBreaks,
    modes: &[u8],
    paint: Vec<u8>,
) -> Vec<u8> {
    let (mut bytes, continues) = history_bytes(screen, cleared, breaks);
    bytes.extend_from_slice(modes);
    // The viewport is already blank after pushing history. vt100's initial
    // ED would erase the first row's continuation in xterm. Keep the cursor
    // and attribute reset, and omit only that exact leading erase.
    if continues {
        for prefix in [b"\x1b[?25h\x1b[m\x1b[H", b"\x1b[?25l\x1b[m\x1b[H"] {
            if let Some(rest) = paint
                .strip_prefix(prefix)
                .and_then(|s| s.strip_prefix(b"\x1b[J"))
            {
                bytes.extend_from_slice(prefix);
                bytes.extend_from_slice(rest);
                return bytes;
            }
        }
    }
    bytes.extend(paint);
    bytes
}

// Follows the pictures that a program draws: the inline image sequence of
// iTerm2, and sixel images. The start of one can come in two pieces. Each
// part of an inline image that comes in parts counts as a picture.
#[derive(Default)]
struct Pictures {
    // The end of the output so far, from an escape character that may
    // begin a picture.
    edge: Vec<u8>,
    // The output so far ends in the data of a picture.
    inside: bool,
    // How much output has come since the last picture ended.
    since: usize,
}

impl Pictures {
    // Longer than a sixel start with three parameters of many digits.
    const LONGEST: usize = 40;

    // True when a picture starts in the data.
    fn feed(&mut self, data: &[u8]) -> bool {
        let before = self.edge.len();
        self.edge.extend(&data[..data.len().min(Self::LONGEST)]);
        // The last picture that starts in the data, and where its data is.
        let mut last = Self::find(&self.edge).filter(|&at| at < before).map(|_| 0);
        let mut from = 0;
        while let Some(at) = Self::find(&data[from..]) {
            from += at + 1;
            last = Some(from);
        }
        // The data of a picture holds none of the characters that end it:
        // the bell, cancel, substitute and escape.
        let end = |bytes: &[u8]| {
            bytes
                .iter()
                .position(|byte| matches!(byte, 0x07 | 0x18 | 0x1a | 0x1b))
        };
        let rest = match last {
            Some(from) => Some(&data[from..]),
            None if self.inside => Some(data),
            None => None,
        };
        match rest.map(|rest| (rest.len(), end(rest))) {
            Some((_, None)) => (self.inside, self.since) = (true, 0),
            Some((length, Some(at))) => (self.inside, self.since) = (false, length - at - 1),
            None => self.since = self.since.saturating_add(data.len()),
        }
        // Keep an escape character near the end, with what follows it.
        let all = if data.len() >= Self::LONGEST {
            data
        } else {
            &self.edge[..]
        };
        let end = &all[all.len().saturating_sub(Self::LONGEST)..];
        self.edge = match end.iter().rposition(|&byte| byte == 0x1b) {
            Some(at) if Self::find(&end[at..]).is_none() => end[at..].to_vec(),
            _ => vec![],
        };
        last.is_some()
    }

    // The place of the first picture start in the bytes.
    fn find(bytes: &[u8]) -> Option<usize> {
        let mut from = 0;
        while let Some(at) = bytes[from..].iter().position(|&byte| byte == 0x1b) {
            let after = &bytes[from + at + 1..];
            let sixel = after.strip_prefix(b"P").is_some_and(|body| {
                let parameters = body
                    .iter()
                    .take_while(|byte| byte.is_ascii_digit() || **byte == b';')
                    .count();
                body.get(parameters) == Some(&b'q')
            });
            let inline = after.starts_with(b"]1337;File=") || after.starts_with(b"]1337;FilePart=");
            if sixel || inline {
                return Some(from + at);
            }
            from += at + 1;
        }
        None
    }
}

/// What the program of a task printed, as the terminal shows it: without
/// colors, and without the lines that it drew over.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Clone, Debug, PartialEq)]
pub struct Printed {
    /// Nothing while it still runs.
    pub code: Option<i32>,
    pub text: String,
    /// The start is missing.
    pub cut: bool,
}

impl Printed {
    fn read(screen: &mut vt100::Screen, code: Option<i32>) -> Self {
        let mut copy;
        let screen = if screen.alternate_screen() {
            copy = underlying_screen(screen);
            copy.screen_mut()
        } else {
            screen
        };
        let (_, cols) = screen.size();
        screen.set_scrollback(HISTORY_ROWS);
        let count = screen.scrollback();
        let mut text = String::new();
        for offset in (1..=count).rev() {
            screen.set_scrollback(offset);
            text.extend(screen.rows(0, cols).next());
            if !screen.row_wrapped(0) {
                text.push('\n');
            }
        }
        screen.set_scrollback(0);
        text.push_str(&screen.contents());
        let mut cut = count == HISTORY_ROWS;
        if text.len() > LIMIT {
            let from = text.ceil_char_boundary(text.len() - LIMIT);
            let line = text[from..].find('\n').map_or(from, |at| from + at + 1);
            text.drain(..line);
            cut = true;
        }
        Self { code, text, cut }
    }
}

struct Grid {
    // What the program of a task had printed when it ended.
    printed: Option<Printed>,
    #[cfg(target_os = "macos")]
    images: crate::codex_images::Images,
    parser: vt100::Parser<History>,
    control: control::Control,
    breaks: WrapBreaks,
    during_resize: Option<VecDeque<u8>>,
    tail: VecDeque<u8>,
    seq: u32,
    // Where the pane has read to, once a pane has read.
    read: u32,
    seen: bool,
    pictures: Pictures,
    // The pane has not read a picture yet. The snapshot that a pane gets
    // when it falls behind has no pictures, so the output stays for it.
    held: bool,
    // The program rang the bell and no view has read the output since.
    bell: bool,
    ended: bool,
}

impl Grid {
    fn new(rows: u16, cols: u16) -> Self {
        Self {
            printed: None,
            #[cfg(target_os = "macos")]
            images: Default::default(),
            parser: vt100::Parser::new_with_callbacks(rows, cols, HISTORY_ROWS, History::default()),
            control: control::Control::default(),
            breaks: WrapBreaks::default(),
            during_resize: None,
            tail: VecDeque::new(),
            seq: 0,
            read: 0,
            seen: false,
            pictures: Pictures::default(),
            held: false,
            bell: false,
            ended: false,
        }
    }
    // Keep draining the PTY during resize. A repaint for the new geometry
    // can arrive before the syscall returns. If a noisy process outruns
    // this window, process only the oldest excess at the confirmed size.
    fn receive(&mut self, data: &[u8]) {
        let Some(mut pending) = self.during_resize.take() else {
            self.push(data);
            return;
        };
        let excess = (pending.len() + data.len()).saturating_sub(LIMIT);
        let old = excess.min(pending.len());
        if old > 0 {
            let (a, b) = pending.as_slices();
            self.push(&a[..old.min(a.len())]);
            self.push(&b[..old.saturating_sub(a.len())]);
            pending.drain(..old);
        }
        if excess > old {
            self.push(&data[..excess - old]);
        }
        pending.extend(&data[excess - old..]);
        self.during_resize = Some(pending);
    }

    fn push(&mut self, data: &[u8]) {
        // vte's partial UTF-8 decoder can consume a following ASCII byte
        // when its four-byte lookahead ends inside another character.
        let parser = &mut self.parser;
        let printed = &mut self.printed;
        self.control.feed(data, |data, command| {
            self.breaks.process(parser, data);
            if let Some((b'b', count)) = command {
                // vt100 ignores this command, but xterm repeats the character.
                if let Some(text) = printed_character(parser.screen()) {
                    let text = text.repeat(count.max(1).into());
                    self.breaks.process(parser, text.as_bytes());
                }
            } else if let Some((control::ENDED, code)) = command {
                // The shell that comes next prints on the same screen.
                printed
                    .get_or_insert_with(|| Printed::read(parser.screen_mut(), Some(code.into())));
            } else if let Some((command, mode)) = command {
                self.breaks.erase(parser.screen_mut(), command, mode);
                // RIS creates a fresh vt100 screen with empty scrollback.
                // A prior ED3 marker could otherwise hide new, identical rows.
                if command == b'c' {
                    parser.callbacks_mut().cleared = None;
                }
            }
        });
        #[cfg(target_os = "macos")]
        self.images.observe(parser.screen());
        self.bell |= std::mem::take(&mut self.control.rang);
        // A pane that is already too far behind gets a snapshot anyway,
        // and so does the first pane to read.
        let behind = self.seq.wrapping_sub(self.read) as usize;
        self.held |= self.pictures.feed(data) && self.seen && behind <= self.tail.len();
        self.seq = self.seq.wrapping_add(data.len() as u32);
        self.tail.extend(data);
        let unread = self.seq.wrapping_sub(self.read) as usize;
        // The picture waits while no more text follows it than a session
        // keeps of text alone.
        self.held &= unread <= PICTURES && self.pictures.since <= LIMIT;
        let keep = if self.held { unread.max(LIMIT) } else { LIMIT };
        self.tail.drain(..self.tail.len().saturating_sub(keep));
        // The room that a picture took goes back.
        if self.tail.len() <= LIMIT && self.tail.capacity() > 4 * LIMIT {
            self.tail.shrink_to(2 * LIMIT);
        }
    }
    fn has_working(&self) -> bool {
        self.control.status.working() && !self.ended
    }
    fn has_done(&self) -> bool {
        self.control.status.done() && !self.ended
    }
    fn has_bell(&self) -> bool {
        let status = &self.control.status;
        (self.bell || status.blocked() || status.failed()) && !self.ended
    }
    /// The reason of a bell. A question comes first: it holds up the program.
    fn why(&self) -> BellV1 {
        let status = &self.control.status;
        if status.blocked() {
            BellV1::Asks
        } else if status.failed() {
            BellV1::Failed
        } else {
            BellV1::Rang
        }
    }
    /// Takes the question of a program that asks for its reports. A view
    /// answers it, so this is only for a session that no view has shown.
    fn asked(&mut self) -> bool {
        std::mem::take(&mut self.control.asked) && !self.seen
    }
    fn title(&self) -> (Option<String>, Option<String>) {
        (self.control.title.clone(), self.control.cwd.clone())
    }
    fn read(&mut self, after: Option<u32>) -> ReplyV1 {
        // A pane that is out of view, or slow, first gets the last output.
        if self.ended && after.is_none_or(|n| n == self.seq) {
            return ReplyV1::Ended;
        }
        let screen = self.parser.screen();
        let (rows, cols) = screen.size();
        let pending = after
            .map(|n| self.seq.wrapping_sub(n) as usize)
            .filter(|&n| n <= self.tail.len());
        let (bytes, seq) = match pending {
            // A picture that waited for the pane goes out in pieces.
            Some(n) => {
                let from = self.tail.len() - n;
                let size = n.min(FRAME);
                (
                    self.tail.range(from..from + size).copied().collect(),
                    self.seq.wrapping_sub((n - size) as u32),
                )
            }
            None => (self.snapshot(), self.seq),
        };
        self.read = seq;
        self.seen = true;
        let all = seq == self.seq;
        // In the middle of a picture, the rest can come faster than the
        // pane reads it.
        self.held &= !all || self.pictures.inside;
        // The frames of a picture that waited are one piece of news.
        if all {
            self.bell = false;
        }
        ReplyV1::Frame {
            seq,
            rows,
            cols,
            reset: pending.is_none(),
            bytes,
        }
    }

    /// The pane has the keyboard, so a person sees what it has read.
    fn look(&mut self) {
        if self.seen && self.read == self.seq {
            self.control.status.seen();
        }
    }

    fn snapshot(&mut self) -> Vec<u8> {
        let cleared = self.parser.callbacks().cleared;
        // Restore input modes before painting. A trailing mode sequence would
        // clear xterm's joining state between a base and a combining mark.
        let modes = self.parser.screen().input_mode_formatted();
        let mut bytes = if self.parser.screen().alternate_screen() {
            // contents_formatted only paints the visible grid. Exit on a copy to
            // recover the underlying prompt and save its cursor in the view.
            let mut copy = underlying_screen(self.parser.screen());
            let paint = copy.screen().contents_formatted();
            let mut bytes = restore_screen(copy.screen_mut(), cleared, &self.breaks, &[], paint);
            bytes.extend_from_slice(b"\x1b[?1049h");
            bytes.extend(modes);
            bytes.extend(self.parser.screen().contents_formatted());
            bytes
        } else {
            let paint = self.parser.screen().contents_formatted();
            restore_screen(
                self.parser.screen_mut(),
                cleared,
                &self.breaks,
                &modes,
                paint,
            )
        };
        // The next delta can start mid-character or mid-CSI. Reproduce
        // the unfinished prefix without replaying any completed commands.
        if self.control.resume(&mut bytes) {
            return bytes;
        }
        let mut suffix: Vec<_> = self.tail.iter().rev().take(128).copied().collect();
        suffix.reverse();
        // Either introducer can supersede an earlier escape. Use the same
        // seven-bit CSI as the grid and preserve a pending UTF-8 lead byte.
        if let Some(i) = suffix
            .windows(2)
            .rposition(|w| w == b"\x1b[" || w == b"\xc2\x9b")
        {
            let rest = &suffix[i + 2..];
            let params = rest.strip_suffix(&[0xc2]).unwrap_or(rest);
            if params.iter().all(|b| (0x20..=0x3f).contains(b)) {
                bytes.extend_from_slice(b"\x1b[");
                bytes.extend_from_slice(rest);
                return bytes;
            }
        }
        if let Some(i) = suffix.iter().rposition(|b| b & 0xc0 != 0x80) {
            if std::str::from_utf8(&suffix[i..]).is_err_and(|e| e.error_len().is_none()) {
                bytes.extend_from_slice(&suffix[i..]);
            }
        }
        bytes
    }
}

// Closing the runtime's sole job handle also terminates foreground descendants.
#[cfg(windows)]
fn own(child: &dyn portable_pty::Child) -> Result<OwnedHandle> {
    let process = child.as_raw_handle().context("missing ConPTY child")?;
    // SAFETY: the job is unnamed, non-inheritable and transferred once. The
    // borrowed child keeps process valid for AssignProcessToJobObject.
    unsafe {
        let raw = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if raw.is_null() {
            return Err(std::io::Error::last_os_error().into());
        }
        let job = OwnedHandle::from_raw_handle(raw);
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            raw,
            JobObjectExtendedLimitInformation,
            (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            std::mem::size_of_val(&limits) as u32,
        ) == 0
            || AssignProcessToJobObject(raw, process) == 0
        {
            return Err(std::io::Error::last_os_error().into());
        }
        Ok(job)
    }
}

#[derive(Default)]
struct OutputState {
    seq: u32,
    ended: bool,
    waiting: bool,
}

// A wait can outlive a pane. Keep no PTY, job or terminal contents here.
#[derive(Default)]
pub(crate) struct OutputWatch {
    state: Mutex<OutputState>,
    changed: Condvar,
}

impl OutputWatch {
    fn publish(&self, grid: &Grid) {
        let mut state = self.state.lock().unwrap();
        state.seq = grid.seq;
        state.ended = grid.ended;
        if state.waiting {
            self.changed.notify_one();
        }
    }

    pub(crate) fn wait(&self, after: u32) -> bool {
        self.wait_for(after, Duration::from_millis(250), || {})
            .is_some()
    }

    pub(crate) fn wait_for(
        &self,
        after: u32,
        timeout: Duration,
        registered: impl FnOnce(),
    ) -> Option<std::sync::WaitTimeoutResult> {
        let mut state = self.state.lock().unwrap();
        if state.waiting {
            return None;
        }
        state.waiting = true;
        registered();
        let (mut state, result) = self
            .changed
            .wait_timeout_while(state, timeout, |s| !s.ended && s.seq == after)
            .unwrap();
        state.waiting = false;
        Some(result)
    }
}

fn publish_output(grid: std::sync::MutexGuard<'_, Grid>, watch: &OutputWatch) {
    watch.publish(&grid);
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("CANOPY_TEST") {
        let contents = grid.parser.screen().contents();
        drop(grid);
        for i in 1..=3 {
            let marker = format!("DETACHED-{i}-3");
            if contents.lines().any(|s| s == marker) {
                let _ = std::fs::write(std::path::PathBuf::from(&dir).join(marker), []);
            }
        }
    }
}

fn resize_grid(
    grid: &Mutex<Grid>,
    watch: &OutputWatch,
    rows: u16,
    cols: u16,
    native: impl FnOnce() -> Result<()>,
) -> Result<()> {
    // The caller serializes this entire operation with the master lock.
    // Holding the grid across native I/O could deadlock the output reader.
    grid.lock().unwrap().during_resize = Some(VecDeque::new());
    let result = native();
    let mut grid = grid.lock().unwrap();
    if result.is_ok() {
        grid.parser.screen_mut().set_size(rows, cols);
    }
    let pending = grid.during_resize.take().unwrap();
    if !pending.is_empty() {
        let (a, b) = pending.as_slices();
        grid.push(a);
        grid.push(b);
        publish_output(grid, watch);
    }
    result
}

/// As src/program-status.ts answers it.
const STATUS_REPLY: &[u8] =
    b"\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\";

/// The rows and columns of a shell that has no pane beside it to start from.
pub const START: (u16, u16) = (30, 100);

pub struct Session {
    output_watch: Arc<OutputWatch>,
    #[cfg(windows)]
    job: Mutex<Option<OwnedHandle>>,
    #[cfg(target_os = "macos")]
    job: Arc<mac::Job>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    grid: Arc<Mutex<Grid>>,
    started: std::path::PathBuf,
    /// Canopy opened it for the agent of a task.
    #[cfg(target_os = "macos")]
    of_task: bool,
}

impl Session {
    pub(crate) fn output_watch(&self) -> Arc<OutputWatch> {
        self.output_watch.clone()
    }

    pub fn start(launch: &crate::launch::Launch) -> Result<Self> {
        Self::start_sized(launch, START)
    }

    /// Starts a shell that takes `(rows, columns)` as its first size. A view
    /// reports the real size of the pane after the shell starts.
    pub fn start_sized(launch: &crate::launch::Launch, size: (u16, u16)) -> Result<Self> {
        Self::spawn(launch, size, launch.command())
    }

    /// Starts a program that gives its place to the shell when it ends.
    #[cfg(target_os = "macos")]
    pub fn start_program(
        launch: &crate::launch::Launch,
        program: &crate::launch::Program,
    ) -> Result<Self> {
        let mut session = Self::spawn(launch, START, launch.command_with(program))?;
        session.of_task = true;
        session.job.expect(&launch.shell);
        Ok(session)
    }

    fn spawn(
        launch: &crate::launch::Launch,
        (rows, cols): (u16, u16),
        command: portable_pty::CommandBuilder,
    ) -> Result<Self> {
        let size = PtySize {
            rows,
            cols,
            ..Default::default()
        };
        let pair = native_pty_system().openpty(size)?;
        let mut reader = pair.master.try_clone_reader()?;
        let writer = pair.master.take_writer()?;
        let child = pair
            .slave
            .spawn_command(command)
            .with_context(|| {
                format!(
                    "Could not start {} in {}",
                    launch.shell.display(),
                    launch.cwd.display()
                )
            })
            .map_err(|error| {
                if launch.shell.exists() {
                    return error;
                }
                // Canopy chooses the shell when it starts.
                anyhow::anyhow!(
                    "The shell {} moved or is gone. Quit Canopy and open it again",
                    launch.shell.display()
                )
            })?;
        drop(pair.slave);
        #[cfg(windows)]
        let mut child = child;
        #[cfg(windows)]
        let job = own(&*child).inspect_err(|_| {
            let _ = child.kill();
        })?;
        #[cfg(target_os = "macos")]
        let job = Arc::new(mac::Job::new(child));
        #[cfg(windows)]
        let writer = {
            let mut writer = writer;
            // portable-pty requests an inherited cursor. Consume the startup DSR
            // before any view subscribes, so xterm cannot answer it twice.
            let mut query = [0; 4];
            reader.read_exact(&mut query)?;
            anyhow::ensure!(&query == b"\x1b[6n", "unexpected ConPTY handshake");
            writer.write_all(b"\x1b[1;1R")?;
            writer
        };
        let writer = Arc::new(Mutex::new(writer));
        let answers = Arc::downgrade(&writer);
        let grid = Arc::new(Mutex::new(Grid::new(size.rows, size.cols)));
        let output_watch = Arc::new(OutputWatch::default());
        let pushed = output_watch.clone();
        let output = grid.clone();
        #[cfg(target_os = "macos")]
        let shell = job.clone();
        thread::spawn(move || {
            let mut buf = [0; 8192];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 {
                    break;
                }
                #[cfg(target_os = "macos")]
                shell.shown();
                let mut g = output.lock().unwrap();
                g.receive(&buf[..n]);
                let asked = g.asked();
                publish_output(g, &pushed);
                if let Some(writer) = answers.upgrade().filter(|_| asked) {
                    let _ = writer.lock().unwrap().write_all(STATUS_REPLY);
                }
            }
        });
        let monitor = grid.clone();
        let exited = output_watch.clone();
        #[cfg(target_os = "macos")]
        let child = job.clone();
        thread::spawn(move || {
            #[cfg(windows)]
            let _ = child.wait();
            #[cfg(target_os = "macos")]
            child.wait();
            {
                let mut grid = monitor.lock().unwrap();
                grid.ended = true;
                exited.publish(&grid);
            }
            #[cfg(debug_assertions)]
            crate::notify("ended");
        });
        Ok(Self {
            started: launch.cwd.clone(),
            output_watch,
            #[cfg(windows)]
            job: Mutex::new(Some(job)),
            #[cfg(target_os = "macos")]
            job,
            master: Mutex::new(pair.master),
            writer,
            grid,
            #[cfg(target_os = "macos")]
            of_task: false,
        })
    }

    // Release the kill-on-close job even when a blocked write still owns
    // a reference to the session. Never wait on a terminal I/O lock here.
    #[cfg(windows)]
    pub fn shutdown(&self) {
        self.job.lock().unwrap().take();
    }

    /// Keeps each read of the screen waiting, as output that arrives does.
    #[cfg(all(test, target_os = "macos"))]
    pub(crate) fn hold_screen(&self) -> impl Drop + '_ {
        self.grid.lock().unwrap()
    }

    pub fn ended(&self) -> bool {
        self.grid.lock().unwrap().ended
    }

    /// What the programs in it do now, and how their last work ended.
    pub fn work(&self) -> Work {
        self.grid.lock().unwrap().control.status.work()
    }

    /// What the program of a task printed, up to its end.
    #[cfg(target_os = "macos")]
    pub fn printed(&self) -> Printed {
        let grid = &mut *self.grid.lock().unwrap();
        let ended = grid.printed.clone();
        ended.unwrap_or_else(|| Printed::read(grid.parser.screen_mut(), None))
    }

    /// How the program of a task ended.
    #[cfg(target_os = "macos")]
    pub fn code(&self) -> Option<i32> {
        self.grid.lock().unwrap().printed.as_ref()?.code
    }

    /// The text on the screen.
    #[cfg(target_os = "macos")]
    pub fn screen(&self) -> String {
        self.grid.lock().unwrap().parser.screen().contents()
    }

    /// The rows and columns of the screen.
    pub fn size(&self) -> (u16, u16) {
        self.grid.lock().unwrap().parser.screen().size()
    }

    /// The title and working folder that the shell last reported.
    pub fn title(&self) -> (Option<String>, Option<String>) {
        self.grid.lock().unwrap().title()
    }

    /// The folder the shell is in, if it still exists. On macOS it is the
    /// folder of the shell process. A report can be out of date there: a
    /// program that the shell ran can send one, and the shell then changes
    /// folder and sends none. Elsewhere, and for a shell that has gone, it
    /// is the folder the shell last reported.
    pub fn cwd(&self) -> Option<std::path::PathBuf> {
        let is_dir = |path: &std::path::PathBuf| path.is_absolute() && path.is_dir();
        #[cfg(target_os = "macos")]
        if let Some(process) = self.job.cwd().filter(is_dir) {
            return Some(process);
        }
        self.title().1.map(std::path::PathBuf::from).filter(is_dir)
    }

    /// The process group that has the terminal: the program that runs in the
    /// shell, or the shell at its prompt.
    #[cfg(target_os = "macos")]
    pub fn foreground(&self) -> Option<i32> {
        self.master.lock().unwrap().process_group_leader()
    }

    #[cfg(target_os = "macos")]
    pub fn codex_paste(&self, group: i32, number: u32) -> Option<crate::codex_images::Paste> {
        self.grid.lock().unwrap().images.get(group, number)
    }

    /// The folder that the shell started in.
    pub fn started(&self) -> &std::path::Path {
        &self.started
    }

    /// Work goes on in this live session, in view or not: a program says so,
    /// or the shell runs a command that is not a quick one.
    pub fn has_working(&self) -> bool {
        #[cfg(unix)]
        let command = self.runs_a_command();
        #[cfg(not(unix))]
        let command = false;
        command || self.grid.lock().unwrap().has_working()
    }

    /// The shell has run a command for a second, and the command leaves the
    /// keyboard to the terminal. A program that a person works in, such as an
    /// agent, an editor or a pager, reads each key itself, and a question for
    /// a password hides what is typed. Neither is work that goes on. Windows
    /// does not say how a program reads its keys.
    #[cfg(unix)]
    fn runs_a_command(&self) -> bool {
        let long = {
            let grid = self.grid.lock().unwrap();
            !grid.ended
                && grid
                    .control
                    .status
                    .command()
                    .is_some_and(|time| time >= Duration::from_secs(1))
        };
        let typed = libc::ICANON | libc::ECHO;
        long && self
            .master
            .lock()
            .unwrap()
            .get_termios()
            .is_some_and(|mode| mode.local_flags.bits() & typed == typed)
    }

    /// Work in this live session ended, and its pane did not have the keyboard
    /// since. Output alone is not news: a program prints all the time while it
    /// works.
    pub fn has_done(&self) -> bool {
        self.grid.lock().unwrap().has_done()
    }

    /// The pane of this session has the keyboard.
    pub fn look(&self) {
        self.grid.lock().unwrap().look();
    }

    /// A program waits for a person or stopped with an error, or rang the bell
    /// and no view has read the output since.
    pub fn bell(&self) -> Option<BellV1> {
        let grid = self.grid.lock().unwrap();
        grid.has_bell().then(|| grid.why())
    }

    /// Agents can sit at a prompt for days. Use their reported state when
    /// available, and count foreground and background jobs in other shells.
    #[cfg(target_os = "macos")]
    pub fn keeps_awake(&self) -> bool {
        let grid = self.grid.lock().unwrap();
        if grid.ended {
            return false;
        }
        // A permission prompt takes precedence in the UI, even while a
        // child is working. Check all reports before considering the shell.
        if grid.has_working() {
            return true;
        }
        let agent = grid.control.status.has_agent();
        drop(grid);
        if agent {
            // The agent can be idle while another shell job still runs.
            self.foreground()
                .is_some_and(|group| self.job.has_background_job(group))
        } else {
            self.runs_a_command() || self.busy()
        }
    }

    /// True when the end of this session can lose work. On macOS that is a
    /// shell that runs a program. Elsewhere Canopy cannot tell a shell that
    /// waits at its prompt from one that runs a program, so each live shell
    /// counts.
    pub fn busy(&self) -> bool {
        #[cfg(target_os = "macos")]
        let busy = self.job.busy();
        #[cfg(not(target_os = "macos"))]
        let busy = true;
        busy && !self.ended()
    }

    pub fn handle(&self, request: RequestV1) -> Result<ReplyV1> {
        match request {
            RequestV1::Read { after } => return Ok(self.grid.lock().unwrap().read(after)),
            RequestV1::Input { data } if data.len() <= LIMIT => {
                let mut w = self.writer.lock().unwrap();
                #[cfg(target_os = "macos")]
                if matches!(data.as_str(), "\x16" | "\x1b[118;5u" | "\x1b[200~\x1b[201~") {
                    if let Some(group) = self
                        .foreground()
                        .filter(|&g| crate::codex_images::is_codex(g))
                    {
                        let mut grid = self.grid.lock().unwrap();
                        let screen = grid.parser.screen().contents();
                        grid.images.begin(group, &screen);
                    }
                }
                w.write_all(data.as_bytes())?;
                w.flush()?;
            }
            RequestV1::Resize { rows, cols }
                if (2..=200).contains(&rows) && (2..=500).contains(&cols) =>
            {
                let master = self.master.lock().unwrap();
                resize_grid(&self.grid, &self.output_watch, rows, cols, || {
                    master.resize(PtySize {
                        rows,
                        cols,
                        ..Default::default()
                    })
                })?;
            }
            _ => anyhow::bail!("invalid terminal request"),
        }
        Ok(ReplyV1::Ok)
    }
}

#[test]
fn output_wait_handles_changes_before_and_during_registration() {
    for exit in [false, true] {
        let watch = OutputWatch::default();
        let mut grid = Grid::new(5, 20);
        let (ready, registered) = std::sync::mpsc::channel();
        thread::scope(|scope| {
            let waiter = scope
                .spawn(|| watch.wait_for(0, Duration::from_secs(5), || ready.send(()).unwrap()));
            registered.recv().unwrap();
            assert!(!watch.wait(0));
            if exit {
                grid.ended = true;
            } else {
                grid.push(b"abc");
            }
            watch.publish(&grid);
            assert!(!waiter.join().unwrap().unwrap().timed_out());
        });
        assert!(!watch
            .wait_for(0, Duration::ZERO, || {})
            .unwrap()
            .timed_out());
        if !exit {
            assert!(watch
                .wait_for(3, Duration::ZERO, || {})
                .unwrap()
                .timed_out());
            assert!(matches!(grid.read(Some(0)), ReplyV1::Frame { bytes, .. } if bytes == b"abc"));
        }
    }
}

#[test]
fn shell_reported_title_and_folder_are_kept() {
    let mut g = Grid::new(4, 20);
    assert_eq!(g.title(), (None, None));
    g.receive(b"\x1b]0;vim notes.md\x07");
    g.receive(b"\x1b]7;file://localhost/Users/me/my%20repo\x1b\\");
    assert_eq!(
        g.title(),
        (
            Some("vim notes.md".into()),
            Some("/Users/me/my repo".into())
        )
    );
    // Semicolons survive. An icon name or another OSC changes nothing.
    g.receive(b"\x1b]2;a;b\x1b\\\x1b]1;icon only\x07\x1b]133;A\x07");
    assert_eq!(g.title().0.as_deref(), Some("a;b"));
    // A title can arrive in pieces, and its tab character is dropped.
    for chunk in [&b"\x1b]2;make"[..], b"\ttest", b"\x1b", b"\\"] {
        g.receive(chunk);
    }
    assert_eq!(g.title().0.as_deref(), Some("maketest"));
    // A cancelled or oversized title is ignored.
    g.receive(b"\x1b]2;cancelled\x18");
    g.receive(&[&b"\x1b]2;"[..], &[b'x'; 5000], b"\x07"].concat());
    assert_eq!(g.title().0.as_deref(), Some("maketest"));
    // The grid still shows only printable output.
    g.receive(b"ok");
    assert_eq!(g.parser.screen().contents(), "ok");
    // An empty title clears it, so the tab falls back to the folder.
    g.receive(b"\x1b]2;\x07");
    assert_eq!(g.title(), (None, Some("/Users/me/my repo".into())));
    g.receive(b"\x1b]7;not-a-file-uri\x07");
    assert_eq!(g.title().1, None);
    // Windows shells use OSC 9;9 with an optional quoted path.
    g.receive(b"\x1b]9;9;\"C:\\Users\\me\\my repo\"\x1b\\");
    assert_eq!(g.title().1.as_deref(), Some("C:\\Users\\me\\my repo"));
    g.receive(b"\x1b]9;4;1;50\x07");
    assert_eq!(g.title().1.as_deref(), Some("C:\\Users\\me\\my repo"));
}

#[test]
fn a_reported_folder_is_a_whole_path_on_this_computer() {
    let mut g = Grid::new(4, 20);
    let mut folder = |report: &[u8]| {
        g.receive(b"\x1b]7;file:///known\x07");
        g.receive(report);
        g.title().1
    };
    // A path is kept whole. A title is cut at 256 characters and trimmed.
    let long = format!("/{}/ends in a space ", "d".repeat(400));
    let report = format!("\x1b]7;file://{}\x07", long.replace(' ', "%20"));
    assert_eq!(folder(report.as_bytes()), Some(long));
    // A path with a control character, or one that is not text, names no
    // folder. A shorter path would name another folder.
    assert_eq!(folder(b"\x1b]7;file:///tmp/a%0Ab\x07"), None);
    assert_eq!(folder(b"\x1b]7;file:///tmp/%FF\x07"), None);
    assert_eq!(folder(b"\x1b]9;9;C:\\a\tb\x1b\\"), None);
    // A network path is refused: a look at it would call the server.
    assert_eq!(folder(b"\x1b]9;9;\"\\\\server\\share\"\x1b\\"), None);
    assert_eq!(folder(b"\x1b]9;9;//server/share\x1b\\"), None);
    assert_eq!(folder(b"\x1b]7;file:////server/share\x07"), None);
    // A folder at the far end of ssh is not a folder here.
    assert_eq!(folder(b"\x1b]7;file://devbox/tmp\x07"), None);
    assert_eq!(
        folder(b"\x1b]7;file://LOCALHOST/tmp\x07").as_deref(),
        Some("/tmp")
    );
    assert_eq!(folder(b"\x1b]7;file:///tmp\x07").as_deref(), Some("/tmp"));
}

#[test]
fn only_this_computer_is_local() {
    use control::same_computer;
    assert!(same_computer(b"", None));
    assert!(same_computer(b"localhost", None));
    assert!(same_computer(b"Kite.local", Some("kite")));
    assert!(same_computer(b"kite", Some("Kite.local")));
    assert!(!same_computer(b"devbox", Some("kite.local")));
    assert!(!same_computer(b"devbox", None));
    assert!(!same_computer(b"\xff", Some("kite")));
}

#[test]
fn a_bell_stays_until_a_view_reads_the_output() {
    let mut g = Grid::new(10, 40);
    // The BEL that ends a title is no bell.
    g.push(b"\x1b]2;build\x07done");
    assert!(!g.has_bell());
    g.push(b"\x07");
    assert!(g.has_bell() && g.why() == BellV1::Rang);
    g.read(None);
    assert!(!g.has_bell());
    // A bell between the two bytes of an escape sequence still rings.
    g.push(b"\x1b\x07[0m");
    assert!(g.has_bell());
}

#[test]
fn output_alone_is_not_done() {
    let mut g = Grid::new(10, 40);
    // An agent draws its spinner and changes its title while it works.
    g.push(b"\x1b]7501;state=working\x1b\\prompt % \x1b]0;\xe2\x97\x90 agent\x07");
    assert!(g.has_working() && !g.has_done() && !g.has_bell());
    // A look at the terminal does not end the work.
    g.read(None);
    assert!(g.has_working());
    // A report can arrive in pieces.
    for chunk in [&b"\x1b]7501;state=do"[..], b"ne\x1b", b"\\"] {
        assert!(!g.has_done());
        g.push(chunk);
    }
    assert!(g.has_done() && !g.has_bell() && !g.has_working());
}

#[test]
fn a_program_that_waits_is_marked_until_it_has_its_answer() {
    let mut g = Grid::new(10, 40);
    g.push(b"\x1b]7501;state=blocked:kind=permission\x07");
    g.read(None);
    assert!(g.has_bell() && g.why() == BellV1::Asks);
    g.push(b"\x1b]7501;state=working\x07");
    assert!(!g.has_bell());
    // A full reset takes the reports away.
    g.push(b"\x1b]7501;state=blocked\x07\x1bc");
    assert!(!g.has_bell());
}

#[test]
fn a_program_that_failed_is_marked_until_a_person_looks() {
    let mut g = Grid::new(10, 40);
    g.push(b"\x1b]7501;state=working\x07\x1b]7501;state=error\x07");
    g.read(None);
    assert!(g.has_bell() && !g.has_done() && g.why() == BellV1::Failed);
    g.look();
    assert!(!g.has_bell() && !g.has_done());
}

// A real shell: it is busy while it runs a program, in front or behind the
// prompt, and after `exec` gives its process to another program.
#[cfg(target_os = "macos")]
#[test]
fn a_shell_is_busy_only_while_it_runs_a_program() -> Result<()> {
    let session = Session::start(&crate::launch::Launch {
        shell: "/bin/sh".into(),
        cwd: std::env::temp_dir(),
    })?;
    let wait = |what: &str, done: &dyn Fn() -> bool| {
        let start = std::time::Instant::now();
        while !done() {
            assert!(start.elapsed().as_secs() < 10, "{what}");
            thread::sleep(Duration::from_millis(10));
        }
    };
    let send = |data: &str| session.handle(RequestV1::Input { data: data.into() });
    // The shell at its first prompt.
    wait("the shell at its prompt stayed busy", &|| !session.busy());
    send("sleep 30\n")?;
    wait("a program in front did not count", &|| session.busy());
    // The first key can come before the program is in front.
    wait("the shell stayed busy after the program ended", &|| {
        send("\x03").unwrap();
        !session.busy()
    });
    send("sleep 30 &\n")?;
    wait("a program behind the prompt did not count", &|| {
        session.busy()
    });
    // The shell ignores a softer signal, and so does its copy that becomes
    // the program.
    send("kill -9 %1; wait\n")?;
    wait("the shell stayed busy after the job ended", &|| {
        !session.busy()
    });
    send("exec sleep 30\n")?;
    wait(
        "a program that took the place of the shell did not count",
        &|| session.busy(),
    );
    send("\x03")?;
    wait("the shell did not end", &|| session.ended());
    assert!(!session.busy());
    Ok(())
}

#[cfg(target_os = "macos")]
#[test]
fn a_shell_that_is_gone_says_how_to_get_another_one() {
    let shell = std::env::temp_dir().join("no such shell");
    let started = Session::start(&crate::launch::Launch {
        shell: shell.clone(),
        cwd: std::env::temp_dir(),
    });
    assert_eq!(
        format!("{:#}", started.err().unwrap()),
        format!(
            "The shell {} moved or is gone. Quit Canopy and open it again",
            shell.display()
        )
    );
}

// A real shell: what a command prints is not news, and its end is.
#[cfg(unix)]
#[test]
fn a_command_of_a_shell_is_done_at_the_next_prompt() -> Result<()> {
    let session = Session::start(&crate::launch::Launch {
        shell: "/bin/sh".into(),
        cwd: std::env::temp_dir(),
    })?;
    let wait = |what: &str, done: &dyn Fn() -> bool| {
        let start = std::time::Instant::now();
        while !done() {
            assert!(start.elapsed().as_secs() < 10, "{what}");
            thread::sleep(Duration::from_millis(10));
        }
    };
    let printed = |text: &str| {
        let grid = session.grid.lock().unwrap();
        grid.parser.screen().contents().contains(text)
    };
    // The marks that Canopy adds to zsh, sent by hand.
    session.handle(RequestV1::Input {
        data: "printf '\\033]133;C\\007out%s\\n' put; read x; printf '\\033]133;A\\007'\n".into(),
    })?;
    wait("the command printed nothing", &|| printed("output"));
    assert!(!session.has_done());
    session.handle(RequestV1::Input { data: "\n".into() })?;
    wait("the command did not end", &|| session.has_done());
    session.handle(RequestV1::Input {
        data: "exit\n".into(),
    })?;
    wait("the shell did not end", &|| session.ended());
    Ok(())
}

// A real shell: a command counts as work after a second, and a program that
// reads each key itself or asks for a password does not.
#[cfg(unix)]
#[test]
fn a_command_works_until_it_takes_the_keyboard() -> Result<()> {
    let session = Session::start(&crate::launch::Launch {
        shell: "/bin/sh".into(),
        cwd: std::env::temp_dir(),
    })?;
    let wait = |what: &str, done: &dyn Fn() -> bool| {
        let start = std::time::Instant::now();
        while !done() {
            assert!(start.elapsed().as_secs() < 10, "{what}");
            thread::sleep(Duration::from_millis(10));
        }
    };
    let ran = || session.grid.lock().unwrap().control.status.command();
    let send = |data: &str| session.handle(RequestV1::Input { data: data.into() });
    // The marks that Canopy adds to zsh, sent by hand.
    send(
        "printf '\\033]133;C\\007'; read a; stty -icanon; read b; stty icanon -echo; \
         read c; stty echo; read d; printf '\\033]133;A\\007'\n",
    )?;
    wait("the command did not start", &|| ran().is_some());
    if ran().is_some_and(|time| time < Duration::from_millis(500)) {
        assert!(!session.has_working(), "a quick command counts");
    }
    wait("a command did not count", &|| session.has_working());
    assert!(!session.has_done());
    send("\n")?;
    wait("a program that reads keys counts", &|| {
        !session.has_working()
    });
    send("\n")?;
    thread::sleep(Duration::from_millis(300));
    assert!(!session.has_working(), "a question for a password counts");
    send("\n")?;
    wait("the command did not go on", &|| session.has_working());
    send("\n")?;
    wait("the command did not end", &|| session.has_done());
    assert!(!session.has_working());
    Ok(())
}

// PowerShell prints an inline image of 200 KB through the Windows console
// while a pane reads. The console of Windows Server 2022 passes it whole. It
// drops a sixel image, so this test sends none.
#[cfg(windows)]
#[test]
fn a_pane_reads_a_whole_inline_image_from_the_windows_console() -> Result<()> {
    let session = Session::start(&crate::launch::Launch {
        shell: "powershell.exe".into(),
        cwd: std::env::temp_dir(),
    })?;
    let has = |read: &[u8], text: &[u8]| read.windows(text.len()).any(|bytes| bytes == text);
    let (mut after, mut read, mut resets) = (None, vec![], 0);
    let began = std::time::Instant::now();
    let mut typed = false;
    // The shell prints "end-2", and the line as typed has no such text.
    while !has(&read, b"end-2") {
        assert!(began.elapsed().as_secs() < 120, "the command did not end");
        let ReplyV1::Frame {
            seq, bytes, reset, ..
        } = session.handle(RequestV1::Read { after })?
        else {
            panic!()
        };
        resets += usize::from(reset);
        read.extend(bytes);
        after = Some(seq);
        // Type at the first prompt, or after a while if it has another form.
        if !typed && (has(&read, b"PS ") || began.elapsed().as_secs() >= 20) {
            typed = true;
            session.handle(RequestV1::Input {
                data: "[Console]::Write([char]27 + \"]1337;File=inline=1;size=9:\" + ('A'*200000) + [char]7); echo (\"end-\" + (1+1))\r"
                    .into(),
            })?;
        }
        thread::sleep(Duration::from_millis(2));
    }
    // The one snapshot is the first frame.
    assert_eq!(resets, 1);
    let mark = b"\x1b]1337;File=inline=1;size=9:A";
    let picture = read
        .windows(mark.len())
        .position(|bytes| bytes == mark)
        .expect("the start of the picture did not reach the pane");
    let data = &read[picture + mark.len() - 1..];
    assert_eq!(
        data.iter().take_while(|&&byte| byte == b'A').count(),
        200_000
    );
    assert_eq!(data[200_000], 0x07);
    Ok(())
}

// A real shell prints a picture of 400 KB while a pane reads.
#[cfg(unix)]
#[test]
fn a_pane_reads_a_whole_picture_from_a_real_shell() -> Result<()> {
    let session = Session::start(&crate::launch::Launch {
        shell: "/bin/sh".into(),
        cwd: std::env::temp_dir(),
    })?;
    let (mut after, mut read, mut resets) = (None, vec![], 0);
    let start = std::time::Instant::now();
    let mut typed = false;
    // The shell prints "end-2", and the line as typed has no such text.
    while !read.windows(5).any(|bytes| bytes == b"end-2") {
        assert!(start.elapsed().as_secs() < 20, "the command did not end");
        let ReplyV1::Frame {
            seq, bytes, reset, ..
        } = session.handle(RequestV1::Read { after })?
        else {
            panic!()
        };
        resets += usize::from(reset);
        read.extend(bytes);
        after = Some(seq);
        if !typed && seq > 0 {
            typed = true;
            session.handle(RequestV1::Input {
                data: "printf '\\033]1337;File=inline=1;size=9:'; \
                       head -c 400000 /dev/zero | tr '\\0' A; \
                       printf '\\a'; echo end-$((1+1))\n"
                    .into(),
            })?;
        }
        thread::sleep(Duration::from_millis(2));
    }
    // The one snapshot is the first frame.
    assert_eq!(resets, 1);
    let picture = read
        .windows(11)
        .position(|bytes| bytes == b"\x1b]1337;File")
        .expect("the start of the picture did not reach the pane");
    let data = &read[picture + b"\x1b]1337;File=inline=1;size=9:".len()..];
    assert_eq!(
        data.iter().take_while(|&&byte| byte == b'A').count(),
        400_000
    );
    assert_eq!(data[400_000], 0x07);
    session.handle(RequestV1::Input {
        data: "exit\n".into(),
    })?;
    Ok(())
}

#[test]
fn done_stays_until_its_pane_has_read_it_and_has_the_keyboard() {
    let done = b"\x1b]7501;state=done\x07";
    let mut g = Grid::new(10, 40);
    g.push(done);
    // The pane has the keyboard, but did not draw the news yet.
    g.look();
    assert!(g.has_done());
    let ReplyV1::Frame { seq, .. } = g.read(None) else {
        panic!()
    };
    // A pane beside the keyboard draws it, and a person can miss it there.
    assert!(g.has_done());
    g.look();
    assert!(!g.has_done());
    g.push(done);
    g.look();
    assert!(g.has_done());
    g.read(Some(seq));
    g.look();
    assert!(!g.has_done());
}

#[test]
fn ended_grid_is_not_marked_even_if_output_arrives_late() {
    let reports = b"\x1b]7501;state=done\x07\x1b]7501;state=blocked:id=a\x07";
    let mut g = Grid::new(10, 40);
    g.push(reports);
    g.ended = true;
    assert!(!g.has_done() && !g.has_bell());
    g.push(reports);
    assert!(!g.has_done() && !g.has_bell());
    assert!(matches!(g.read(None), ReplyV1::Ended));
}

#[test]
fn snapshot_then_deltas_and_overflow() {
    let mut g = Grid::new(10, 40);
    g.push(b"one\r\ntwo");
    let ReplyV1::Frame { seq, bytes, .. } = g.read(None) else {
        panic!()
    };
    let mut copy = vt100::Parser::new(10, 40, 0);
    copy.process(&bytes);
    assert_eq!(copy.screen().cursor_position(), (1, 3));
    assert_eq!(copy.screen().contents(), "one\ntwo");
    g.push(b"!");
    assert!(matches!(g.read(Some(seq)),ReplyV1::Frame{reset:false,bytes,..} if bytes==b"!"));
    for _ in 0..9 {
        g.push(&[b'x'; 8192]);
    }
    assert_eq!(g.tail.len(), LIMIT);
    assert!(matches!(
        g.read(Some(seq)),
        ReplyV1::Frame { reset: true, .. }
    ));
    g.ended = true;
    assert!(matches!(g.read(None), ReplyV1::Ended));
}

#[test]
fn a_pane_gets_the_last_output_before_it_hears_that_the_session_ended() {
    let mut g = Grid::new(10, 40);
    let ReplyV1::Frame { seq, .. } = g.read(None) else {
        panic!()
    };
    g.push(b"All tests pass.");
    g.ended = true;
    let ReplyV1::Frame { seq, bytes, .. } = g.read(Some(seq)) else {
        panic!()
    };
    assert_eq!(bytes, b"All tests pass.");
    assert!(matches!(g.read(Some(seq)), ReplyV1::Ended));
}

// Reads what the pane has not read, one frame after another.
#[cfg(test)]
fn read_all(g: &mut Grid, mut after: u32) -> (Vec<u8>, bool, usize) {
    let (mut all, mut reset, mut largest) = (vec![], false, 0);
    while after != g.seq {
        let ReplyV1::Frame {
            seq,
            bytes,
            reset: again,
            ..
        } = g.read(Some(after))
        else {
            panic!()
        };
        reset |= again;
        largest = largest.max(bytes.len());
        all.extend(bytes);
        after = seq;
    }
    (all, reset, largest)
}

#[test]
fn a_picture_waits_for_the_pane_to_read_it() {
    // An inline picture and a sixel picture, each far larger than the
    // output that a session keeps for a pane. The first arrives in pieces
    // that split its start.
    let data = vec![b'A'; 5 * LIMIT];
    for (start, end) in [
        (&b"\x1b]1337;File=inline=1;size=9:"[..], &b"\x07"[..]),
        (&b"\x1bP0;1;0q"[..], &b"\x1b\\"[..]),
        (&b"\x1bPq"[..], &b"\x1b\\"[..]),
    ] {
        for split in [start.len(), 1, 4, 9] {
            let mut g = Grid::new(10, 40);
            g.push(b"$ show\r\n");
            let ReplyV1::Frame { seq, .. } = g.read(None) else {
                panic!()
            };
            let mut sent = start.to_vec();
            sent.extend(&data);
            sent.extend(end);
            sent.extend(b"done\r\n");
            g.push(&sent[..split]);
            for piece in sent[split..].chunks(8192) {
                g.push(piece);
            }
            let (read, reset, largest) = read_all(&mut g, seq);
            assert!(!reset, "the pane got a snapshot in place of the picture");
            assert!(
                read == sent,
                "the pane got other bytes than the program sent"
            );
            assert!(largest <= FRAME);
            // Once the pane has read it, the session keeps the usual amount
            // and gives the room back.
            g.push(&vec![b'x'; 2 * LIMIT]);
            assert_eq!(g.tail.len(), LIMIT);
            assert!(g.tail.capacity() <= 4 * LIMIT);
        }
    }
}

#[test]
fn a_picture_waits_for_a_pane_that_reads_as_fast_as_it_comes() {
    // The pane reads all there is in the middle of the picture, and the
    // rest of the picture then comes faster than the pane reads.
    for end in [&b"\x07"[..], &b"\x1b\\"[..]] {
        let mut g = Grid::new(10, 40);
        let ReplyV1::Frame { seq, .. } = g.read(None) else {
            panic!()
        };
        let mut sent = b"\x1b]1337;File=inline=1;size=9:".to_vec();
        sent.extend(vec![b'A'; 4 * LIMIT]);
        sent.extend(end);
        sent.extend(b"done\r\n");
        let (first, rest) = sent.split_at(LIMIT / 2);
        g.push(first);
        let (mut read, reset, _) = read_all(&mut g, seq);
        assert!(!reset && read == first);
        for piece in rest.chunks(8192) {
            g.push(piece);
        }
        let middle = g.read;
        let (more, reset, _) = read_all(&mut g, middle);
        read.extend(more);
        assert!(
            !reset,
            "the pane got a snapshot in the middle of the picture"
        );
        assert!(read == sent);
        // After the end of the picture, output is kept as before.
        g.push(&vec![b'x'; 2 * LIMIT]);
        assert_eq!(g.tail.len(), LIMIT);
    }
}

#[test]
fn a_picture_in_parts_waits_for_the_pane_to_read_it() {
    // The imgcat of iTerm2 sends a picture as many short sequences.
    let part = [&b"\x1b]1337;FilePart="[..], &[b'A'; 200], b"\x07"].concat();
    let mut sent = b"\x1b]1337;MultipartFile=inline=1;size=9\x07".to_vec();
    let start = sent.len();
    sent.extend(part.repeat(5 * LIMIT / 200));
    sent.extend(b"\x1b]1337;FileEnd\x07done\r\n");
    // The pane reads all there is before the picture, inside its start,
    // between two parts and inside a part.
    for split in [0, 4, 15, start, start + part.len(), start + 90] {
        let mut g = Grid::new(10, 40);
        let ReplyV1::Frame { seq, .. } = g.read(None) else {
            panic!()
        };
        g.push(&sent[..split]);
        let (mut read, reset, _) = read_all(&mut g, seq);
        assert!(!reset);
        for piece in sent[split..].chunks(8192) {
            g.push(piece);
        }
        let middle = g.read;
        let (more, reset, _) = read_all(&mut g, middle);
        read.extend(more);
        assert!(!reset, "the pane got a snapshot in place of the picture");
        assert!(read == sent);
        g.push(&vec![b'x'; 2 * LIMIT]);
        assert_eq!(g.tail.len(), LIMIT);
    }
}

#[test]
fn a_picture_waits_no_longer_than_it_is_of_use() {
    let start = || {
        let mut g = Grid::new(10, 40);
        let ReplyV1::Frame { seq, .. } = g.read(None) else {
            panic!()
        };
        (g, seq)
    };
    let picture = |g: &mut Grid, size: usize| {
        g.push(b"\x1b]1337;File=inline=1;size=9:");
        g.push(&vec![b'A'; size]);
    };

    // Text follows a small picture that the pane has not read. The session
    // keeps as much of it as it keeps of text with no picture.
    let (mut g, seq) = start();
    picture(&mut g, 100);
    g.push(b"\x07");
    g.push(&vec![b'x'; LIMIT]);
    assert!(!read_all(&mut g, seq).1);
    let (mut g, seq) = start();
    picture(&mut g, 100);
    g.push(b"\x07");
    for _ in 0..3 {
        g.push(&vec![b'x'; LIMIT / 2]);
    }
    assert_eq!(g.tail.len(), LIMIT);
    assert!(read_all(&mut g, seq).1);

    // The pane got a snapshot in the middle of a picture. The terminal
    // drops the rest of that picture, so the session does not keep it.
    let (mut g, seq) = start();
    g.push(&vec![b'x'; LIMIT + 1]);
    picture(&mut g, 2 * LIMIT);
    assert!(matches!(
        g.read(Some(seq)),
        ReplyV1::Frame { reset: true, .. }
    ));
    g.push(&vec![b'A'; 4 * LIMIT]);
    assert_eq!(g.tail.len(), LIMIT);

    // No pane has read the session yet. Its first read is a snapshot.
    let mut g = Grid::new(10, 40);
    picture(&mut g, 4 * LIMIT);
    assert_eq!(g.tail.len(), LIMIT);

    // A picture that a program left unfinished ends at a cancel character.
    let (mut g, seq) = start();
    picture(&mut g, 100);
    g.push(b"\x18\r\n$ ");
    assert!(!read_all(&mut g, seq).1);
    g.push(&vec![b'x'; 2 * LIMIT]);
    assert_eq!(g.tail.len(), LIMIT);

    // A long sixel start that comes in two pieces.
    let (mut g, seq) = start();
    let long = b"\x1bP0000;0001;0000;0000;0000;0q";
    g.push(&long[..3]);
    g.push(&long[3..]);
    g.push(&vec![b'~'; 2 * LIMIT]);
    assert!(!read_all(&mut g, seq).1);
}

#[test]
fn a_picture_in_frames_is_news_until_its_last_frame() {
    let mut g = Grid::new(10, 40);
    let ReplyV1::Frame { seq, .. } = g.read(None) else {
        panic!()
    };
    g.push(b"\x1bPq");
    g.push(&vec![b'~'; FRAME]);
    g.push(b"\x1b\\\x07\x1b]7501;state=done\x07");
    assert!(g.has_done() && g.has_bell());
    let ReplyV1::Frame { seq, bytes, .. } = g.read(Some(seq)) else {
        panic!()
    };
    assert_eq!(bytes.len(), FRAME);
    assert!(g.has_done() && g.has_bell());
    g.read(Some(seq));
    g.look();
    assert!(!g.has_done() && !g.has_bell());
}

#[test]
fn a_picture_does_not_wait_for_a_pane_that_is_far_behind() {
    // The pane was more than the kept output behind when the picture came.
    let mut g = Grid::new(10, 40);
    let ReplyV1::Frame { seq, .. } = g.read(None) else {
        panic!()
    };
    g.push(&vec![b'x'; LIMIT + 1]);
    g.push(b"\x1b]1337;File=inline=1;size=9:");
    g.push(&vec![b'A'; 2 * LIMIT]);
    assert_eq!(g.tail.len(), LIMIT);
    assert!(read_all(&mut g, seq).1);

    // The picture and what follows it are more than a session holds.
    let mut g = Grid::new(10, 40);
    let ReplyV1::Frame { seq, .. } = g.read(None) else {
        panic!()
    };
    g.push(b"\x1b]1337;File=inline=1;size=9:");
    for _ in 1..PICTURES / 8192 {
        g.push(&[b'A'; 8192]);
    }
    assert!(g.tail.len() > PICTURES - 8192);
    g.push(&[b'A'; 8192]);
    assert_eq!(g.tail.len(), LIMIT);
    assert!(read_all(&mut g, seq).1);

    // Output with no picture in it is kept as before, also when it holds
    // the start of another sequence.
    let mut g = Grid::new(10, 40);
    let ReplyV1::Frame { seq, .. } = g.read(None) else {
        panic!()
    };
    g.push(b"\x1b]0;title\x07\x1b[1mbold\x1bP+q544e\x1b\\");
    g.push(&vec![b'x'; 2 * LIMIT]);
    assert_eq!(g.tail.len(), LIMIT);
    assert!(read_all(&mut g, seq).1);
}

#[test]
fn reattach_across_editor_and_prompt() {
    let prompt = include_bytes!("../tests/fixtures/prompt.vt");
    let editor = include_bytes!("../tests/fixtures/editor.vt");
    let exit = include_bytes!("../tests/fixtures/exit.vt");
    let stream = [prompt.as_slice(), editor, exit].concat();
    let mut grid = Grid::new(10, 40);
    let mut live = vt100::Parser::new(10, 40, 0);
    live.process(&stream);
    assert_eq!(live.screen().cursor_position(), (3, 8));
    assert_eq!(
        live.screen().cell(1, 2).unwrap().fgcolor(),
        vt100::Color::Rgb(12, 180, 90)
    );
    assert!(live.screen().contents().contains("界e\u{301} 🚀"));
    assert!(live.screen().contents().ends_with("> ok"));
    for split in 0..=stream.len() {
        let mut pair = Grid::new(10, 40);
        pair.push(&stream[..split]);
        pair.push(&stream[split..]);
        assert_same_grid(live.screen(), pair.parser.screen());

        let mut view = vt100::Parser::new(10, 40, 0);
        let ReplyV1::Frame {
            seq,
            reset: true,
            bytes,
            ..
        } = grid.read(None)
        else {
            panic!()
        };
        view.process(&bytes);
        assert_same_grid(grid.parser.screen(), view.screen());
        if split == prompt.len() + editor.len() {
            let screen = view.screen();
            assert!(screen.alternate_screen() && screen.bracketed_paste() && screen.hide_cursor());
            assert_eq!(screen.cell(0, 0).unwrap().bgcolor(), vt100::Color::Idx(123));
            assert_eq!(screen.cursor_position(), (2, 9));
        }
        if let Some(&next) = stream.get(split) {
            grid.push(&[next]);
            let ReplyV1::Frame {
                reset: false,
                bytes,
                ..
            } = grid.read(Some(seq))
            else {
                panic!()
            };
            assert_eq!(bytes, [next]);
            view.process(&bytes);
            assert_same_grid(grid.parser.screen(), view.screen());
            for byte in stream[split + 1..].chunks(1) {
                view.process(byte);
            }
        }
        assert_same_grid(live.screen(), view.screen());
    }
}

#[cfg(test)]
fn assert_same_grid(expected: &vt100::Screen, actual: &vt100::Screen) {
    assert_eq!(actual.alternate_screen(), expected.alternate_screen());
    assert_eq!(actual.cursor_position(), expected.cursor_position());
    assert_eq!(actual.contents(), expected.contents());
    assert_eq!(actual.state_formatted(), expected.state_formatted());
}

#[cfg(test)]
mod scrollback {
    use super::*;
    use vt100::Parser;

    fn reset_view(grid: &mut Grid, after: Option<u32>) -> (Parser, u32) {
        let ReplyV1::Frame {
            rows,
            cols,
            seq,
            reset: true,
            bytes,
        } = grid.read(after)
        else {
            panic!("expected a reset frame")
        };
        let mut view = Parser::new(rows, cols, 1000);
        view.process(&bytes);
        (view, seq)
    }

    fn compare(live: &Parser, view: &Parser, retained: usize) {
        assert_same_grid(live.screen(), view.screen());
        assert_eq!(live.screen().fgcolor(), view.screen().fgcolor());
        let mut expected = live.screen().clone();
        let mut actual = view.screen().clone();
        for screen in [&mut expected, &mut actual] {
            screen.set_scrollback(1001);
            assert_eq!(screen.scrollback(), retained);
        }
        let rows = usize::from(expected.size().0);
        for offset in (1..=retained).rev().step_by(rows) {
            expected.set_scrollback(offset);
            actual.set_scrollback(offset);
            assert_eq!(expected.contents(), actual.contents(), "offset {offset}");
            for row in 0..rows.min(offset) as u16 {
                assert_eq!(
                    expected.cell(row, 0).unwrap().fgcolor(),
                    actual.cell(row, 0).unwrap().fgcolor(),
                    "offset {offset}, row {row}"
                );
            }
        }
    }

    #[test]
    fn remount_during_editor_restores_normal_history_on_exit() {
        let mut grid = Grid::new(3, 24);
        let mut live = Parser::new(3, 24, 1000);
        let normal = b"\x1b[31mfirst\r\n\r\n\x1b[32mthird\r\nfourth\r\nfifth\r\n> \x1b[34m";
        grid.push(normal);
        live.process(normal);
        compare(&live, &reset_view(&mut grid, None).0, 3);

        let editor = b"\x1b[?1049h\x1b[H\x1b[35meditor\r\na\r\nb\r\nc\x1b[2;8H";
        grid.push(editor);
        live.process(editor);
        let (mut view, seq) = reset_view(&mut grid, None);
        compare(&live, &view, 0);

        let exit = b"\x1b[?1049lok";
        grid.push(exit);
        live.process(exit);
        let ReplyV1::Frame {
            reset: false,
            bytes,
            ..
        } = grid.read(Some(seq))
        else {
            panic!("expected editor exit delta")
        };
        view.process(&bytes);
        compare(&live, &view, 3);
        compare(&live, &reset_view(&mut grid, None).0, 3);
    }

    #[test]
    fn overflow_reset_keeps_last_thousand_rows_beyond_byte_tail() {
        let mut grid = Grid::new(4, 80);
        let mut live = Parser::new(4, 80, 1000);
        let (_, stale) = reset_view(&mut grid, None);
        for i in 0..1100 {
            let line = format!("\x1b[3{}m{i:04} {}\r\n", i % 7, "x".repeat(65));
            grid.push(line.as_bytes());
            live.process(line.as_bytes());
        }
        grid.push(b"> \x1b[36m");
        live.process(b"> \x1b[36m");
        let (view, _) = reset_view(&mut grid, Some(stale));
        compare(&live, &view, 1000);
    }
}

#[cfg(test)]
mod clear_history {
    use super::*;
    #[test]
    fn clear_split_across_reads() {
        for editor in [false, true] {
            let mut grid = Grid::new(3, 25);
            grid.push(b"discard_this\r\nsecond\r\nthird\r\nfourth\r\n");
            if editor {
                grid.push(b"\x1b[?1049h");
            }
            grid.push(b"\x1b[3");
            grid.push(b"J");
            if editor {
                grid.push(b"\x1b[?1049l");
            }
            grid.push(b"\x1b[2J\x1b[Hnext_visible\r\n2\r\n3\r\n4\r\n");
            let data = String::from_utf8(grid.snapshot()).unwrap();
            assert!(!data.contains("discard_this"), "cleared text restored");
            assert!(data.contains("next_visible"));
        }
    }
    #[test]
    fn grow_shrink() {
        let mut grid = Grid::new(4, 24);
        grid.push("A界 sample\r\nfirst\r\nsecond\r\nthird\r\nfourth\r\n".as_bytes());
        for cols in [70, 2, 1, 24] {
            grid.parser.screen_mut().set_size(4, cols);
            let _ = grid.snapshot();
            assert_eq!(grid.parser.screen().scrollback(), 0);
        }
    }
}
#[test]
fn cleared_full_ring_recovers_new_rows() {
    let mut grid = Grid::new(3, 24);
    for i in 0..1020 {
        grid.push(format!("old {i}\r\n").as_bytes());
    }
    grid.push(b"\x1b[3J\x1b[H\x1b[2Jnew-first\r\nsecond\r\nthird\r\nfourth\r\n");
    grid.parser.screen_mut().set_size(3, 16);
    let snapshot = String::from_utf8(grid.snapshot()).unwrap();
    assert!(snapshot.contains("new-first"));
    assert!(!snapshot.contains("old "));
}
#[test]
fn capped_history_drops_whole_rows() {
    let mut grid = Grid::new(4, 400);
    for _ in 0..1010 {
        grid.push(&[b'x'; 390]);
        grid.push(b"\r\n");
    }
    let (bytes, _) = history_bytes(grid.parser.screen_mut(), None, &grid.breaks);
    assert!(bytes.len() <= HISTORY_BYTES);
    assert_eq!(
        bytes.iter().filter(|&&b| b == 10).count(),
        3 + bytes.iter().filter(|&&b| b == 13).count()
    );
}
#[test]
fn completed_clipboard_instruction_is_never_replayed() {
    let mut grid = Grid::new(3, 24);
    grid.push(b"safe\x1b]52;c;Q0xJUEJPQVJE\x07\r\nsecond\r\nthird\r\nfourth\r\n");
    let data = String::from_utf8(grid.snapshot()).unwrap();
    assert!(data.contains("safe") && !data.contains("Q0xJUEJPQVJE") && !data.contains("\x1b]52"));
}

#[test]
fn mouse_modes_survive_reattach_and_gap_on_both_screens() {
    use vt100::{MouseProtocolEncoding as Encoding, MouseProtocolMode as Mode, Parser};

    let mut grid = Grid::new(6, 40);
    let mut view = Parser::new(6, 40, 0);
    let mut after = None;
    let mut check = |data: &[u8], expect_reset, alternate, mode, encoding, text: &str| {
        grid.push(data);
        let ReplyV1::Frame {
            seq,
            rows,
            cols,
            reset,
            bytes,
        } = grid.read(after)
        else {
            panic!("expected a terminal frame")
        };
        assert_eq!(reset, expect_reset);
        if reset {
            view = Parser::new(rows, cols, 0);
        } else {
            assert_eq!(bytes, data);
        }
        view.process(&bytes);
        after = Some(seq);
        for screen in [grid.parser.screen(), view.screen()] {
            assert_eq!(screen.alternate_screen(), alternate);
            assert_eq!(screen.mouse_protocol_mode(), mode);
            assert_eq!(screen.mouse_protocol_encoding(), encoding);
            assert_eq!(screen.contents(), text);
        }
    };

    // NULs force a sequence gap without moving the cursor or changing modes.
    let gap = vec![0; LIMIT + 1];
    let drag = Mode::ButtonMotion;
    let sgr = Encoding::Sgr;
    let off = Mode::None;
    let plain = Encoding::Default;
    check(
        b"prompt\x1b[?1002h\x1b[?1006h",
        true,
        false,
        drag,
        sgr,
        "prompt",
    );
    check(&gap, true, false, drag, sgr, "prompt");
    check(b"\x1b[?1049h\x1b[Heditor", false, true, drag, sgr, "editor");
    check(&gap, true, true, drag, sgr, "editor");
    check(b"\x1b[?1002l", false, true, off, sgr, "editor");
    check(b"\x1b[?1006l", false, true, off, plain, "editor");
    check(&gap, true, true, off, plain, "editor");
    check(b"\x1b[?1049l!", false, false, off, plain, "prompt!");
    check(&gap, true, false, off, plain, "prompt!");
}

#[cfg(test)]
mod duplicate_history {
    use super::*;
    #[test]
    fn duplicate_boundary_partial_ring() {
        check_duplicate_boundary(2, 3, false);
    }

    #[test]
    fn duplicate_boundary_full_ring() {
        check_duplicate_boundary(HISTORY_ROWS, 3, false);
    }

    #[test]
    fn duplicate_boundary_last_erased_row_survives() {
        check_duplicate_boundary(HISTORY_ROWS, HISTORY_ROWS - 1, false);
    }

    #[test]
    fn duplicate_boundary_after_eviction() {
        check_duplicate_boundary(HISTORY_ROWS, HISTORY_ROWS, false);
    }

    #[test]
    fn duplicate_boundary_editor_clear_and_remount_after_resize() {
        check_duplicate_boundary(HISTORY_ROWS, 3, true);
    }

    fn check_duplicate_boundary(old: usize, new: usize, editor: bool) {
        let mut grid = Grid::new(3, 24);
        grid.push(&b"secret\r\n".repeat(old - 1));
        // Two more line feeds place "prompt" at the newest history position.
        grid.push(b"prompt\r\nx\r\ny\r\n");
        if editor {
            grid.push(b"\x1b[?1049h");
        }
        grid.push(b"\x1b[3J");
        if editor {
            grid.push(b"\x1b[?1049l");
        }
        grid.push(b"\x1b[H\x1b[2Junique\r\nprompt\r\n");
        for i in 2..new {
            grid.push(format!("line {i}\r\n").as_bytes());
        }
        grid.push(b"a\r\nb\r\nc");
        if editor {
            grid.parser.screen_mut().set_size(4, 16);
            grid.push(b"\x1b[?1049h\x1b[Heditor");
        }

        let ReplyV1::Frame {
            rows,
            cols,
            reset: true,
            bytes,
            ..
        } = grid.read(None)
        else {
            panic!("expected reset");
        };
        assert!(!String::from_utf8_lossy(&bytes).contains("secret"));
        let mut view = vt100::Parser::new(rows, cols, HISTORY_ROWS + 1);
        view.process(&bytes);
        if editor {
            assert!(view.screen().alternate_screen());
            assert!(view.screen().contents().contains("editor"));
            view.process(b"\x1b[?1049l");
        }
        view.screen_mut().set_scrollback(HISTORY_ROWS + 1);
        assert_eq!(view.screen().scrollback(), new);
        assert!(view
            .screen()
            .contents()
            .starts_with("unique\nprompt\nline 2"));
    }

    #[test]
    fn reset_after_clear_preserves_fresh_history() {
        for depth in [1, 3, 50, HISTORY_ROWS] {
            let mut grid = Grid::new(3, 24);
            grid.push(&b"secret\r\n".repeat(depth + 2));
            grid.push(b"\x1b[3J\x1bcnew-first\r\nnew-second\r\nnew-third\r\na\r\nb\r\nc");
            let snapshot = String::from_utf8(grid.snapshot()).unwrap();
            assert!(!snapshot.contains("secret"));
            assert!(snapshot.contains("new-first") && snapshot.contains("new-third"));
        }
    }
}
