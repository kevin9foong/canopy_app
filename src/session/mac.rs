use super::Session;
use portable_pty::{Child, MasterPty};
use std::{
    path::PathBuf,
    sync::{Mutex, OnceLock},
    thread,
    time::Duration,
};

type Shell = Box<dyn Child + Send + Sync>;

// The monitor and Quit must never race waitpid against a signal. Only the
// holder of this lock may reap the shell, and reaping consumes the handle.
// The second field is the program that the shell process ran at its first
// output.
pub(super) struct Job(Mutex<Option<Shell>>, OnceLock<Option<PathBuf>>);

impl Job {
    pub(super) fn new(child: Shell) -> Self {
        Self(Mutex::new(Some(child)), OnceLock::new())
    }

    fn pid(&self) -> Option<libc::c_int> {
        Some(self.0.lock().unwrap().as_ref()?.process_id()? as libc::c_int)
    }

    /// The program that the shell process runs now.
    fn program(&self) -> Option<PathBuf> {
        use std::os::unix::ffi::OsStrExt;
        let mut path = [0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
        // SAFETY: path is writable for the size passed.
        let len =
            unsafe { libc::proc_pidpath(self.pid()?, path.as_mut_ptr().cast(), path.len() as u32) };
        (len > 0).then(|| std::ffi::OsStr::from_bytes(&path[..len as usize]).into())
    }

    /// The shell that the process becomes when its first program ends.
    pub(super) fn expect(&self, shell: &std::path::Path) {
        let _ = self.1.set(shell.canonicalize().ok());
    }

    /// Call when output arrives. The first output comes from the shell
    /// itself: a launcher such as `/bin/sh` prints nothing before it gives
    /// its process to the real shell.
    pub(super) fn shown(&self) {
        self.1.get_or_init(|| self.program());
    }

    /// True when the shell runs a program: the shell process has a child, or
    /// `exec` gave the process to another program. A shell that waits at its
    /// prompt has neither. A shell that cannot be read counts as busy, and
    /// so does one that has shown nothing yet.
    pub(super) fn busy(&self) -> bool {
        let Some(pid) = self.pid() else {
            return false;
        };
        let mut children = [0 as libc::pid_t; 4];
        // SAFETY: children is writable for the size passed.
        let count = unsafe {
            libc::proc_listchildpids(
                pid,
                children.as_mut_ptr().cast(),
                size_of_val(&children) as libc::c_int,
            )
        };
        count != 0
            || match self.1.get() {
                Some(Some(first)) => self.program().as_ref() != Some(first),
                _ => true,
            }
    }

    /// A shell with job control puts each job in its own process group.
    /// Inspect only direct children so the agent's helpers do not count.
    pub(super) fn has_background_job(&self, foreground: libc::pid_t) -> bool {
        let Some(pid) = self.pid() else {
            return false;
        };
        let mut children = [0 as libc::pid_t; 64];
        // SAFETY: the buffer holds the byte count passed to libproc.
        let count = unsafe {
            libc::proc_listchildpids(
                pid,
                children.as_mut_ptr().cast(),
                size_of_val(&children) as i32,
            )
        };
        children
            .into_iter()
            .take(count.max(0) as usize)
            .any(|child| {
                // SAFETY: getpgid only reads the process group.
                let group = unsafe { libc::getpgid(child) };
                group > 0 && group != foreground
            })
    }

    fn running(slot: &mut Option<Shell>) -> bool {
        let Some(child) = slot.as_mut() else {
            return false;
        };
        loop {
            match child.try_wait() {
                Ok(None) => return true,
                Ok(Some(_)) => break,
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(e) => {
                    eprintln!("Shell wait failed: {e}");
                    break;
                }
            }
        }
        *slot = None;
        false
    }

    /// The folder the shell process is in. A shell that never reports its
    /// folder still has one.
    pub(super) fn cwd(&self) -> Option<std::path::PathBuf> {
        use std::os::unix::ffi::OsStrExt;
        let pid = self.pid()?;
        // SAFETY: proc_vnodepathinfo is plain data, so zeroes are valid.
        let mut info: libc::proc_vnodepathinfo = unsafe { std::mem::zeroed() };
        let size = std::mem::size_of::<libc::proc_vnodepathinfo>();
        // SAFETY: info is writable for the size passed, and the kernel
        // writes no more than that.
        let written = unsafe {
            libc::proc_pidinfo(
                pid,
                libc::PROC_PIDVNODEPATHINFO,
                0,
                std::ptr::from_mut(&mut info).cast(),
                size as libc::c_int,
            )
        };
        if written as usize != size {
            return None;
        }
        let path = &info.pvi_cdir.vip_path;
        // SAFETY: vip_path is MAXPATHLEN bytes in one allocation. libc
        // declares it as nested arrays only to derive traits.
        let bytes: &[u8] =
            unsafe { std::slice::from_raw_parts(path.as_ptr().cast(), size_of_val(path)) };
        let end = bytes.iter().position(|b| *b == 0)?;
        (end > 0).then(|| std::ffi::OsStr::from_bytes(&bytes[..end]).into())
    }

    pub(super) fn wait(&self) {
        while Self::running(&mut self.0.lock().unwrap()) {
            thread::sleep(Duration::from_millis(100));
        }
    }

    fn stop(&self, master: &dyn MasterPty) {
        let mut slot = self.0.lock().unwrap();
        // A foreground job can outlive a shell already reaped by the monitor.
        if let Some(fd) = master.as_raw_fd() {
            // Darwin sys/ttycom.h defines TIOCSIG as _IO('t', 95). XNU
            // tty_dev.c signals the current foreground group under the tty
            // lock, avoiding a stale tcgetpgrp/killpg pair during job changes.
            const TIOCSIG: libc::c_ulong = 0x2000_745f;
            // SAFETY: master keeps this fd live. _IO takes a scalar argument.
            if unsafe { libc::ioctl(fd, TIOCSIG, libc::SIGKILL as libc::c_ulong) } < 0 {
                eprintln!("PTY signal failed: {}", std::io::Error::last_os_error());
            }
        }
        if !Self::running(&mut slot) {
            return;
        }
        let mut child = slot.take().unwrap();
        if let Some(pid) = child.process_id().filter(|&pid| pid > 1) {
            // SAFETY: portable-pty calls setsid before exec. The shell's
            // group ID stays reserved until we reap this direct child.
            if unsafe { libc::killpg(pid as libc::pid_t, libc::SIGKILL) } < 0 {
                eprintln!(
                    "Shell group signal failed: {}",
                    std::io::Error::last_os_error()
                );
                let _ = child.kill();
            }
            let _ = child.wait();
        }
    }
}

/// The time that a process started, which tells it from a later one with the
/// same ID.
fn started(pid: libc::pid_t) -> Option<(u64, u64)> {
    // SAFETY: proc_bsdinfo is plain data, so zeroes are valid.
    let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
    let size = size_of::<libc::proc_bsdinfo>() as libc::c_int;
    // SAFETY: info is writable for the size passed.
    let written = unsafe {
        libc::proc_pidinfo(
            pid,
            libc::PROC_PIDTBSDINFO,
            0,
            std::ptr::from_mut(&mut info).cast(),
            size,
        )
    };
    (written == size).then_some((info.pbi_start_tvsec, info.pbi_start_tvusec))
}

/// All that a process started, and what they started.
fn family(pid: libc::pid_t) -> Vec<(libc::pid_t, (u64, u64))> {
    let mut found = vec![];
    let mut next = vec![pid];
    while let Some(parent) = next.pop() {
        let mut children = [0 as libc::pid_t; 512];
        // SAFETY: children is writable for the size passed.
        let count = unsafe {
            libc::proc_listchildpids(
                parent,
                children.as_mut_ptr().cast(),
                size_of_val(&children) as libc::c_int,
            )
        };
        for child in children.into_iter().take(count.max(0) as usize) {
            if let Some(at) = started(child) {
                found.push((child, at));
                next.push(child);
            }
        }
    }
    found
}

impl Session {
    pub fn shutdown(&self) {
        // Codex runs each command in a session of its own, where it goes on
        // without its terminal. The work of a task ends with it.
        let agent = self.of_task && self.work().agent.is_some();
        let pid = self.job.pid().filter(|_| agent);
        let family = pid.map(family).unwrap_or_default();
        self.job.stop(&**self.master.lock().unwrap());
        for (pid, at) in family {
            if started(pid) == Some(at) {
                // SAFETY: the start time says that this is the same process.
                unsafe { libc::kill(pid, libc::SIGKILL) };
            }
        }
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[test]
fn quit_reaps_shell_and_stops_separate_foreground_job() {
    use portable_pty::{native_pty_system, CommandBuilder, PtySize};
    use std::time::Instant;

    let pair = native_pty_system().openpty(PtySize::default()).unwrap();
    let mut command = CommandBuilder::new("/bin/zsh");
    let home = std::env::temp_dir().join(format!("canopy-pty-{}", std::process::id()));
    std::fs::create_dir(&home).unwrap();
    command.env_clear();
    command.env("HOME", &home);
    command.cwd(&home);
    command.args(["-f", "-i", "-c", "/bin/sleep 15; :"]);
    let shell = pair.slave.spawn_command(command).unwrap();
    drop(pair.slave);
    let pid = shell.process_id().unwrap() as libc::pid_t;
    let job = Job::new(shell);
    let deadline = Instant::now() + Duration::from_secs(5);
    let foreground = loop {
        if let Some(group) = pair
            .master
            .process_group_leader()
            .filter(|&g| g > 1 && g != pid)
        {
            break Some(group);
        }
        if Instant::now() >= deadline {
            break None;
        }
        thread::sleep(Duration::from_millis(20));
    };
    job.stop(&*pair.master);
    job.stop(&*pair.master);
    std::fs::remove_dir(&home).unwrap();
    for group in [pid, foreground.expect("missing foreground helper")] {
        let deadline = Instant::now() + Duration::from_secs(3);
        // Darwin reports EPERM while the killed group holds only zombies that
        // launchd has yet to reap. Only ESRCH proves that the group is gone.
        loop {
            // SAFETY: signal zero probes existence without delivering a signal.
            let result = unsafe { libc::killpg(group, 0) };
            let error = std::io::Error::last_os_error();
            if result < 0 && error.raw_os_error() == Some(libc::ESRCH) {
                break;
            }
            assert!(Instant::now() < deadline, "group {group} survived Quit");
            thread::sleep(Duration::from_millis(20));
        }
    }
}
