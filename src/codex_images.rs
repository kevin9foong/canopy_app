//! Codex numbers images in the prompt but gives clipboard files random names.
//! Keep the interval from the paste to its new marker in the pane's grid.
//! Only look at the temporary directory on a click, outside the grid lock.
use anyhow::{ensure, Context, Result};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};

pub fn is_codex(group: i32) -> bool {
    fn codex(pid: i32) -> bool {
        let mut name = [0u8; 64];
        // SAFETY: name is writable for the supplied size.
        let len = unsafe { libc::proc_name(pid, name.as_mut_ptr().cast(), name.len() as u32) };
        len > 0 && &name[..len as usize] == b"codex"
    }
    if codex(group) {
        return true;
    }
    // The npm launcher can be the process group leader.
    let mut children = [0i32; 16];
    // SAFETY: children is writable for the supplied byte count.
    let count = unsafe {
        libc::proc_listchildpids(
            group,
            children.as_mut_ptr().cast(),
            size_of_val(&children) as i32,
        )
    };
    children.into_iter().take(count.max(0) as usize).any(|pid| {
        // SAFETY: getpgid only reads the process group.
        (unsafe { libc::getpgid(pid) == group }) && codex(pid)
    })
}

#[derive(Clone, Copy)]
pub struct Paste {
    start: SystemTime,
    end: SystemTime,
}

impl Paste {
    pub fn find(self, folder: &Path) -> Result<PathBuf> {
        let mut matches = fs::read_dir(folder)?.flatten().filter_map(|entry| {
            let name = entry.file_name();
            let name = name.to_str()?;
            if !name.starts_with("codex-clipboard-") || !name.ends_with(".png") {
                return None;
            }
            let meta = entry.metadata().ok()?;
            let created = meta.created().ok()?;
            (meta.is_file() && (self.start..=self.end).contains(&created)).then(|| entry.path())
        });
        let path = matches.next().context("Codex image not found")?;
        ensure!(matches.next().is_none(), "ambiguous Codex image");
        Ok(path)
    }
}

#[derive(Default)]
pub struct Images {
    group: i32,
    pending: Option<(SystemTime, HashMap<u32, usize>)>,
    pastes: HashMap<u32, Paste>,
}

fn markers(text: &str) -> HashMap<u32, usize> {
    let mut counts = HashMap::new();
    for tail in text.split("[Image").skip(1) {
        if let Some(number) = tail
            .trim_start()
            .strip_prefix('#')
            .and_then(|s| s.split_once(']'))
            .and_then(|(n, _)| n.parse::<u32>().ok())
        {
            *counts.entry(number).or_default() += 1;
        }
    }
    counts
}

impl Images {
    pub fn begin(&mut self, group: i32, screen: &str) {
        if self.group != group {
            self.group = group;
            self.pastes.clear();
        }
        self.pending = Some((SystemTime::now(), markers(screen)));
    }

    pub fn observe(&mut self, screen: &vt100::Screen) {
        let Some((start, before)) = &self.pending else {
            return;
        };
        let end = SystemTime::now();
        if end.duration_since(*start).unwrap_or_default() > Duration::from_secs(3) {
            self.pending = None;
            return;
        }
        let mut added = markers(&screen.contents())
            .into_iter()
            .filter(|(n, count)| *count > before.get(n).copied().unwrap_or_default());
        if let Some((number, _)) = added.next() {
            if added.next().is_none() {
                self.pastes.insert(number, Paste { start: *start, end });
            }
            self.pending = None;
        }
    }

    pub fn get(&self, group: i32, number: u32) -> Option<Paste> {
        self.pastes
            .get(&number)
            .copied()
            .filter(|_| group == self.group)
    }
}

#[test]
fn a_paste_matches_only_the_new_marker_and_a_single_new_file() {
    let folder = std::env::temp_dir().join(format!("canopy-codex-{}", std::process::id()));
    fs::create_dir_all(&folder).unwrap();
    let file = |name: &str| {
        let path = folder.join(name);
        fs::write(&path, []).unwrap();
        path
    };
    file("codex-clipboard-old.png");
    let mut images = Images::default();
    let mut parser = vt100::Parser::new(10, 60, 0);
    parser.process(b"[Image #1]");
    images.begin(42, &parser.screen().contents());
    file("other.png");
    let image = file("codex-clipboard-new.png");
    parser.process(b" [Image");
    images.observe(parser.screen());
    parser.process(b" #3]");
    images.observe(parser.screen());
    assert!(images.get(42, 1).is_none());
    assert!(images.get(43, 3).is_none());
    let paste = images.get(42, 3).unwrap();
    file("codex-clipboard-later.png");
    assert_eq!(paste.find(&folder).unwrap(), image);

    // A new prompt can reuse a number from a previous message.
    images.begin(42, &parser.screen().contents());
    file("codex-clipboard-one.png");
    file("codex-clipboard-two.png");
    parser.process(b"\r\n[Image #3]");
    images.observe(parser.screen());
    assert_eq!(
        images
            .get(42, 3)
            .unwrap()
            .find(&folder)
            .unwrap_err()
            .to_string(),
        "ambiguous Codex image"
    );
    fs::remove_dir_all(folder).unwrap();
}

#[test]
fn a_codex_terminal_paste_resolves_in_its_foreground_group() -> Result<()> {
    use crate::{
        launch::Launch,
        session::{RequestV1, Session},
    };
    let cwd = std::env::temp_dir().join(format!("canopy-codex-pty-{}", std::process::id()));
    fs::create_dir_all(&cwd)?;
    // Give a real foreground process the same name and paste protocol as Codex.
    fs::copy(std::env::current_exe()?, cwd.join("codex"))?;
    let session = Session::start(&Launch {
        shell: "/bin/sh".into(),
        cwd: cwd.clone(),
    })?;
    let send = |data: &str| session.handle(RequestV1::Input { data: data.into() });
    let wait = |text: &str| {
        let start = std::time::Instant::now();
        while !session.screen().contains(text) {
            assert!(start.elapsed().as_secs() < 5, "{}", session.screen());
            std::thread::sleep(Duration::from_millis(10));
        }
    };
    send("exec ./codex --exact codex_images::prompt --nocapture\n")?;
    wait("READY");
    let group = session.foreground().unwrap();
    assert!(is_codex(group));
    let paste = "\x1b[200~\x1b[201~";
    send(paste)?;
    wait("[Image #1]");
    assert_eq!(fs::read_to_string(cwd.join("input"))?, paste);
    assert_eq!(
        session.codex_paste(group, 1).unwrap().find(&cwd)?,
        cwd.join("codex-clipboard-example.png")
    );
    send("\n")?;
    fs::remove_dir_all(cwd)?;
    Ok(())
}

#[test]
fn prompt() -> Result<()> {
    use std::io::Read;
    if std::env::current_exe()?.file_name().unwrap() != "codex" {
        return Ok(());
    }
    ensure!(std::process::Command::new("/bin/stty")
        .args(["raw", "-echo"])
        .status()?
        .success());
    println!("\x1b[?2004hREADY");
    let mut input = [0; 12];
    std::io::stdin().read_exact(&mut input)?;
    fs::write("input", input)?;
    fs::write("codex-clipboard-example.png", [])?;
    println!("[Image #1]");
    std::io::stdin().read_exact(&mut [0])?;
    Ok(())
}
