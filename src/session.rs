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

#[cfg(target_os = "macos")]
mod mac;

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
struct Grid {
    parser: vt100::Parser,
    tail: VecDeque<u8>,
    seq: u32,
    unread: bool,
    ended: bool,
}

impl Grid {
    fn new(rows: u16, cols: u16) -> Self {
        Self {
            parser: vt100::Parser::new(rows, cols, 1000),
            tail: VecDeque::new(),
            seq: 0,
            unread: false,
            ended: false,
        }
    }
    fn push(&mut self, data: &[u8]) {
        self.unread |= !data.is_empty();
        // vte's partial UTF-8 decoder can consume a following ASCII byte
        // when its four-byte lookahead ends inside another character.
        let mut rest = data;
        while let Some((byte, next)) = rest.split_first() {
            if byte & 0xc0 != 0x80 {
                break;
            }
            self.parser.process(std::slice::from_ref(byte));
            rest = next;
        }
        self.parser.process(rest);
        self.seq = self.seq.wrapping_add(data.len() as u32);
        self.tail.extend(data);
        self.tail.drain(..self.tail.len().saturating_sub(LIMIT));
    }
    fn has_unread(&self) -> bool {
        self.unread && !self.ended
    }
    fn read(&mut self, after: Option<u32>) -> ReplyV1 {
        if self.ended {
            return ReplyV1::Ended;
        }
        let screen = self.parser.screen();
        let (rows, cols) = screen.size();
        let pending = after
            .map(|n| self.seq.wrapping_sub(n) as usize)
            .filter(|&n| n <= self.tail.len());
        let bytes = match pending {
            Some(n) => self.tail.range(self.tail.len() - n..).copied().collect(),
            None => self.snapshot(),
        };
        self.unread = false;
        ReplyV1::Frame {
            seq: self.seq,
            rows,
            cols,
            reset: pending.is_none(),
            bytes,
        }
    }

    fn snapshot(&self) -> Vec<u8> {
        let screen = self.parser.screen();
        let mut bytes = Vec::new();
        if screen.alternate_screen() {
            // state_formatted only paints the visible grid. Exit on a copy to
            // recover the underlying prompt and save its cursor in the view.
            let mut copy = vt100::Parser::default();
            *copy.screen_mut() = screen.clone();
            copy.process(b"\x1b[?1049l");
            bytes = copy.screen().contents_formatted();
            bytes.extend_from_slice(b"\x1b[?1049h");
        }
        bytes.extend(screen.state_formatted());
        // The next delta can start mid-character or mid-CSI. Reproduce
        // the unfinished prefix without replaying any completed commands.
        let mut suffix: Vec<_> = self.tail.iter().rev().take(128).copied().collect();
        suffix.reverse();
        if let Some(i) = suffix.iter().rposition(|&b| b == 0x1b) {
            let esc = &suffix[i..];
            if esc == b"\x1b"
                || (esc.starts_with(b"\x1b[") && esc[2..].iter().all(|b| (0x20..=0x3f).contains(b)))
            {
                bytes.extend_from_slice(esc);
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

pub struct Session {
    output_watch: Arc<OutputWatch>,
    #[cfg(windows)]
    job: Mutex<Option<OwnedHandle>>,
    #[cfg(target_os = "macos")]
    job: Arc<mac::Job>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    writer: Mutex<Box<dyn Write + Send>>,
    grid: Arc<Mutex<Grid>>,
}

impl Session {
    pub(crate) fn output_watch(&self) -> Arc<OutputWatch> {
        self.output_watch.clone()
    }

    pub fn start(launch: &crate::launch::Launch) -> Result<Self> {
        let size = PtySize {
            rows: 30,
            cols: 100,
            ..Default::default()
        };
        let pair = native_pty_system().openpty(size)?;
        let mut reader = pair.master.try_clone_reader()?;
        let writer = pair.master.take_writer()?;
        let child = pair
            .slave
            .spawn_command(launch.command())
            .with_context(|| {
                format!(
                    "Could not start {} in {}",
                    launch.shell.display(),
                    launch.cwd.display()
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
        let grid = Arc::new(Mutex::new(Grid::new(size.rows, size.cols)));
        let output_watch = Arc::new(OutputWatch::default());
        let pushed = output_watch.clone();
        let output = grid.clone();
        thread::spawn(move || {
            let mut buf = [0; 8192];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 {
                    break;
                }
                let mut g = output.lock().unwrap();
                g.push(&buf[..n]);
                pushed.publish(&g);
                #[cfg(debug_assertions)]
                if let Some(dir) = std::env::var_os("CANOPY_TEST") {
                    for i in 1..=3 {
                        let marker = format!("DETACHED-{i}-3");
                        if g.parser.screen().contents().lines().any(|s| s == marker) {
                            let _ = std::fs::write(std::path::PathBuf::from(&dir).join(marker), []);
                        }
                    }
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
            output_watch,
            #[cfg(windows)]
            job: Mutex::new(Some(job)),
            #[cfg(target_os = "macos")]
            job,
            master: Mutex::new(pair.master),
            writer: Mutex::new(writer),
            grid,
        })
    }

    // Release the kill-on-close job even when a blocked write still owns
    // a reference to the session. Never wait on a terminal I/O lock here.
    #[cfg(windows)]
    pub fn shutdown(&self) {
        self.job.lock().unwrap().take();
    }

    pub fn ended(&self) -> bool {
        self.grid.lock().unwrap().ended
    }

    /// Output since the last frame read by any view of this live session.
    pub fn has_unread(&self) -> bool {
        self.grid.lock().unwrap().has_unread()
    }

    pub fn handle(&self, request: RequestV1) -> Result<ReplyV1> {
        match request {
            RequestV1::Read { after } => return Ok(self.grid.lock().unwrap().read(after)),
            RequestV1::Input { data } if data.len() <= LIMIT => {
                let mut w = self.writer.lock().unwrap();
                w.write_all(data.as_bytes())?;
                w.flush()?;
            }
            RequestV1::Resize { rows, cols }
                if (2..=200).contains(&rows) && (2..=500).contains(&cols) =>
            {
                self.master.lock().unwrap().resize(PtySize {
                    rows,
                    cols,
                    ..Default::default()
                })?;
                self.grid
                    .lock()
                    .unwrap()
                    .parser
                    .screen_mut()
                    .set_size(rows, cols);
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
            assert!(grid.has_unread());
            assert!(matches!(grid.read(Some(0)), ReplyV1::Frame { bytes, .. } if bytes == b"abc"));
        }
    }
}

#[test]
fn unread_tracks_nonempty_output_until_a_frame_is_read() {
    let mut g = Grid::new(10, 40);
    g.push(b"");
    assert!(!g.has_unread());
    g.push(b"hello");
    g.push(b"");
    assert!(g.has_unread());
    assert!(matches!(
        g.read(Some(0)),
        ReplyV1::Frame { reset: false, .. }
    ));
    assert!(!g.has_unread());
    g.push(b"\x1b[2J");
    assert!(g.has_unread());
    assert!(matches!(g.read(None), ReplyV1::Frame { reset: true, .. }));
    assert!(!g.has_unread());
}

#[test]
fn ended_grid_hides_unread_even_if_output_arrives_late() {
    let mut g = Grid::new(10, 40);
    g.push(b"last");
    g.ended = true;
    assert!(!g.has_unread());
    g.push(b" bytes");
    assert!(!g.has_unread());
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
    assert!(g.has_unread());
    assert!(matches!(
        g.read(Some(seq)),
        ReplyV1::Frame { reset: true, .. }
    ));
    assert!(!g.has_unread());
    g.ended = true;
    assert!(matches!(g.read(None), ReplyV1::Ended));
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
