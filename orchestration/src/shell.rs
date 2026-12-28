//! One trusted task command per process tree. No predecessor data or PTY input.
use anyhow::{ensure, Context, Result};
use std::{
    ffi::OsStr,
    io::{self, Read},
    path::Path,
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};

const LIMIT: usize = 64 * 1024; // per stream

#[derive(Debug, Default)]
pub struct ShellReport {
    pub code: Option<i32>,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub truncated: bool,
    pub cancelled: bool,
    pub timed_out: bool,
    /// The person closed the terminal where it ran.
    pub closed: bool,
}

// Continue reading after the cap so the child never blocks on a full pipe.
pub(crate) fn capture(
    mut pipe: impl Read + Send + 'static,
) -> io::Result<mpsc::Receiver<io::Result<Vec<u8>>>> {
    let (tx, rx) = mpsc::channel();
    thread::Builder::new().spawn(move || {
        let result = (|| {
            let mut bytes = Vec::new();
            let mut chunk = [0; 8192];
            loop {
                match pipe.read(&mut chunk) {
                    Ok(0) => return Ok(bytes),
                    Ok(n) => bytes.extend_from_slice(&chunk[..n.min(LIMIT + 1 - bytes.len())]),
                    Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                    Err(e) => return Err(e),
                }
            }
        })();
        let _ = tx.send(result);
    })?;
    Ok(rx)
}

#[cfg(test)]
fn run(cwd: &Path, instruction: &str, timeout_ms: u64, cancel: &AtomicBool) -> Result<ShellReport> {
    run_checked(cwd, instruction, None, timeout_ms, cancel, || Ok(()))
}
pub fn run_checked(
    cwd: &Path,
    instruction: &str,
    path: Option<&OsStr>,
    timeout_ms: u64,
    cancel: &AtomicBool,
    check: impl FnOnce() -> Result<()>,
) -> Result<ShellReport> {
    run_with_launcher(
        cwd,
        instruction,
        path,
        timeout_ms,
        cancel,
        check,
        platform::launch,
    )
}

fn run_with_launcher(
    cwd: &Path,
    instruction: &str,
    path: Option<&OsStr>,
    timeout_ms: u64,
    cancel: &AtomicBool,
    check: impl FnOnce() -> Result<()>,
    launch: impl FnOnce(Command) -> Result<platform::Owned>,
) -> Result<ShellReport> {
    ensure!(
        cwd.is_absolute() && cwd.is_dir(),
        "expected an absolute working directory"
    );
    ensure!(
        !instruction.trim().is_empty() && !instruction.contains('\0'),
        "invalid command"
    );
    let cancelled = cancel.load(Ordering::Acquire);
    let mut report = ShellReport {
        cancelled,
        timed_out: !cancelled && timeout_ms == 0,
        ..Default::default()
    };
    if report.cancelled || report.timed_out {
        return Ok(report);
    }
    let start = Instant::now();
    let timeout = Duration::from_millis(timeout_ms);
    let mut cmd = platform::command(cwd, instruction)?;
    if let Some(path) = path {
        cmd.envs(std::env::vars_os())
            .env("PATH", path)
            .env_remove("CLAUDECODE")
            .env_remove("CLAUDE_CODE_ENTRYPOINT");
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    check()?;
    let should_stop = |report: &mut ShellReport| {
        report.cancelled = cancel.load(Ordering::Acquire);
        report.timed_out = !report.cancelled && start.elapsed() >= timeout;
        report.cancelled || report.timed_out
    };
    if should_stop(&mut report) {
        return Ok(report);
    }
    let mut owned = launch(cmd)?;
    #[cfg(windows)]
    {
        // Stop can arrive while the suspended child is assigned to its job.
        // Dropping Owned terminates and reaps it without executing user code.
        if should_stop(&mut report) {
            return Ok(report);
        }
        owned.resume()?;
    }
    let stdout = capture(owned.child.stdout.take().context("missing stdout")?)?;
    let stderr = capture(owned.child.stderr.take().context("missing stderr")?)?;
    loop {
        if should_stop(&mut report) || owned.finished().context("check task shell exit")? {
            break;
        }
        thread::sleep(Duration::from_millis(10).min(timeout.saturating_sub(start.elapsed())));
    }
    // Close descendants even on a normal exit before waiting for pipe EOF.
    owned.stop().context("stop task process tree")?;
    let status = owned.child.wait().context("wait for task shell")?;
    if !report.cancelled && !report.timed_out {
        report.code = status.code();
    }
    // An escaped Unix descendant retaining a pipe cannot hold dispatch open.
    let grace = Duration::from_secs(2);
    report.stdout = stdout
        .recv_timeout(grace)
        .context("stdout did not close")??;
    report.stderr = stderr
        .recv_timeout(grace)
        .context("stderr did not close")??;
    report.truncated = report.stdout.len() > LIMIT || report.stderr.len() > LIMIT;
    report.stdout.truncate(LIMIT);
    report.stderr.truncate(LIMIT);
    Ok(report)
}

impl Drop for platform::Owned {
    fn drop(&mut self) {
        let _ = self.stop();
        let _ = self.child.wait();
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::os::windows::{
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::{ChildExt, CommandExt},
    };
    use windows_sys::Win32::System::{
        JobObjects::*,
        Threading::{ResumeThread, CREATE_NO_WINDOW, CREATE_SUSPENDED},
    };

    pub struct Owned {
        pub child: Child,
        job: OwnedHandle,
        running: bool,
    }

    pub fn command(cwd: &Path, instruction: &str) -> Result<Command> {
        use std::path::{Component, Prefix};
        // cmd silently falls back to the Windows directory on UNC paths.
        let canonical = cwd.canonicalize()?;
        ensure!(
            matches!(canonical.components().next(), Some(Component::Prefix(p))
            if matches!(p.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_))),
            "cmd requires a local drive"
        );
        ensure!(
            !instruction.contains(['\r', '\n']) && instruction.encode_utf16().count() < 8100,
            "expected one cmd command line"
        );
        let root = std::env::var_os("SystemRoot").context("missing SystemRoot")?;
        let system = Path::new(&root).join("System32");
        ensure!(system.is_absolute(), "invalid SystemRoot");
        let exe = system.join("cmd.exe");
        let mut cmd = Command::new(&exe);
        cmd.current_dir(canonical)
            .env_clear()
            .env("SystemRoot", root)
            .env("ComSpec", &exe)
            .env("PATH", system)
            .env("PATHEXT", ".COM;.EXE;.BAT;.CMD")
            .env("NoDefaultCurrentDirectoryInExePath", "1")
            .creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED)
            .args(["/d", "/s", "/c"])
            .raw_arg(format!("\"{instruction}\""));
        Ok(cmd)
    }

    pub fn launch(mut cmd: Command) -> Result<Owned> {
        // SAFETY: unique unnamed job handle, non-inheritable. Child retains
        // both borrowed handles until assignment and resume have completed.
        unsafe {
            let raw = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if raw.is_null() {
                return Err(io::Error::last_os_error().into());
            }
            let job = OwnedHandle::from_raw_handle(raw);
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                raw,
                JobObjectExtendedLimitInformation,
                std::ptr::from_ref(&limits).cast(),
                std::mem::size_of_val(&limits) as u32,
            ) == 0
            {
                return Err(io::Error::last_os_error().into());
            }
            let mut child = cmd.spawn()?;
            if AssignProcessToJobObject(raw, child.as_raw_handle()) == 0 {
                let error = io::Error::last_os_error();
                let _ = child.kill();
                let _ = child.wait();
                return Err(error.into());
            }
            Ok(Owned {
                child,
                job,
                running: true,
            })
        }
    }

    impl Owned {
        pub fn resume(&mut self) -> io::Result<()> {
            // SAFETY: Child owns this thread handle until after resume returns.
            match unsafe { ResumeThread(self.child.main_thread_handle().as_raw_handle()) } {
                1 => Ok(()),
                u32::MAX => Err(io::Error::last_os_error()),
                _ => Err(io::Error::other("unexpected command suspend count")),
            }
        }

        pub fn finished(&mut self) -> io::Result<bool> {
            Ok(self.child.try_wait()?.is_some())
        }
        pub fn stop(&mut self) -> io::Result<()> {
            // SAFETY: job remains owned throughout the call.
            if self.running && unsafe { TerminateJobObject(self.job.as_raw_handle(), 1) } == 0 {
                let error = io::Error::last_os_error();
                let _ = self.child.kill();
                return Err(error);
            }
            self.running = false;
            Ok(())
        }
    }
}

#[cfg(unix)]
pub(crate) mod platform {
    use super::*;
    use std::os::unix::process::CommandExt;
    pub struct Owned {
        pub child: Child,
        group: Option<libc::pid_t>,
    }
    pub fn command(cwd: &Path, instruction: &str) -> Result<Command> {
        let mut cmd = Command::new("/bin/sh");
        cmd.current_dir(cwd)
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .process_group(0)
            .args(["-c", instruction]);
        Ok(cmd)
    }
    pub fn launch(mut cmd: Command) -> Result<Owned> {
        let child = cmd.spawn()?;
        Ok(Owned {
            group: Some(child.id() as libc::pid_t),
            child,
        })
    }
    const SKIPPED: Duration = Duration::from_secs(5);

    /// Waits until a group whose leader was reaped has no process. Its other
    /// processes stay in it after their end, until the system reaps them.
    fn gone(group: libc::pid_t, start: Instant) -> Result<()> {
        loop {
            // SAFETY: signal zero checks existence without signalling.
            if unsafe { libc::kill(-group, 0) } == 0 {
                anyhow::bail!("task process group still exists");
            }
            let probe = io::Error::last_os_error();
            if probe.raw_os_error() == Some(libc::ESRCH) {
                return Ok(());
            }
            if start.elapsed() > SKIPPED {
                return Err(probe).context("probe task process group after EPERM");
            }
            thread::sleep(Duration::from_millis(10));
        }
    }

    impl Owned {
        pub fn finished(&mut self) -> io::Result<bool> {
            // Keep the leader unreaped until group cleanup to prevent PID reuse.
            unsafe {
                let mut info: libc::siginfo_t = std::mem::zeroed();
                if libc::waitid(
                    libc::P_PID,
                    self.child.id(),
                    &mut info,
                    libc::WEXITED | libc::WNOHANG | libc::WNOWAIT,
                ) < 0
                {
                    return Err(io::Error::last_os_error());
                }
                Ok(info.si_pid() != 0)
            }
        }
        pub fn stop(&mut self) -> Result<()> {
            let Some(group) = self.group.take() else {
                return Ok(());
            };
            let start = Instant::now();
            let error = loop {
                // SAFETY: this child's group is owned until the first wait.
                if unsafe { libc::kill(-group, libc::SIGKILL) } == 0 {
                    return Ok(());
                }
                let error = io::Error::last_os_error();
                if error.raw_os_error() == Some(libc::ESRCH) {
                    return Ok(());
                }
                // Darwin skips a process that ended, or that starts another
                // program at this moment. It gives EPERM when it skips all.
                if !cfg!(target_os = "macos")
                    || error.raw_os_error() != Some(libc::EPERM)
                    || start.elapsed() > SKIPPED
                {
                    break error;
                }
                let exited = self
                    .finished()
                    .inspect_err(|_| {
                        let _ = self.child.kill();
                    })
                    .context("check task shell exit after group EPERM")?;
                if exited {
                    // Child caches the status. The group ID can now be reused,
                    // so only probe it, even on error or during Drop.
                    self.child.wait().context("reap exited task shell")?;
                    return gone(group, start);
                }
                thread::sleep(Duration::from_millis(10));
            };
            let _ = self.child.kill();
            Err(error.into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn execute(cmd: &str, timeout: u64, cancel: &AtomicBool) -> ShellReport {
        run(&std::env::current_dir().unwrap(), cmd, timeout, cancel).unwrap()
    }

    #[test]
    fn separates_streams_and_preserves_exit() {
        #[cfg(windows)]
        let cmd = "echo first&echo second 1>&2&exit /b 17";
        #[cfg(unix)]
        let cmd = "echo first; echo second >&2; exit 17";
        let report = execute(cmd, 5000, &AtomicBool::new(false));
        assert_eq!(report.code, Some(17));
        assert_eq!(report.stdout.trim_ascii(), b"first");
        assert_eq!(report.stderr.trim_ascii(), b"second");
        assert!(!report.truncated && !report.cancelled && !report.timed_out);
    }

    #[test]
    fn caps_both_streams_and_keeps_draining() {
        #[cfg(windows)]
        let cmd = "for /L %i in (1,1,5000) do @(echo abcdefghijklmnop&echo qrstuvwxyz123456 1>&2)";
        #[cfg(unix)]
        let cmd = "i=0; while [ $i -lt 5000 ]; do echo abcdefghijklmnop; echo qrstuvwxyz123456 >&2; i=$((i+1)); done";
        let report = execute(cmd, 15000, &AtomicBool::new(false));
        assert_eq!(report.code, Some(0));
        assert!(report.truncated);
        assert_eq!(report.stdout.len(), LIMIT);
        assert_eq!(report.stderr.len(), LIMIT);
    }

    #[test]
    fn rejects_relative_directories_and_skips_precancelled_runs() {
        let cancel = AtomicBool::new(true);
        assert!(run(Path::new("."), "echo test", 100, &cancel).is_err());
        let report = execute("echo test", 100, &cancel);
        assert!(report.cancelled && report.stdout.is_empty() && report.code.is_none());
    }

    #[cfg(windows)]
    #[test]
    fn job_assignment_leaves_command_suspended_for_final_stop_check() {
        use std::os::windows::{io::AsRawHandle, process::ChildExt};
        use windows_sys::Win32::System::Threading::ResumeThread;
        let cmd = platform::command(&std::env::current_dir().unwrap(), "echo test").unwrap();
        let owned = platform::launch(cmd).unwrap();
        // SAFETY: the job owns the child and the thread handle remains borrowed.
        let previous = unsafe { ResumeThread(owned.child.main_thread_handle().as_raw_handle()) };
        assert_eq!(
            previous, 1,
            "command already resumed before the final stop check"
        );
    }

    #[test]
    fn stop_during_setup_prevents_launch() {
        let cancel = AtomicBool::new(false);
        let mut launches = 0;
        let result = run_with_launcher(
            &std::env::current_dir().unwrap(),
            "echo test",
            None,
            u64::MAX,
            &cancel,
            || {
                cancel.store(true, Ordering::Release);
                Ok(())
            },
            |_| {
                launches += 1;
                anyhow::bail!("unexpected launch")
            },
        );
        assert_eq!(launches, 0);
        let report = result.unwrap();
        assert!(report.cancelled && !report.timed_out && report.code.is_none());
    }

    #[test]
    fn distinguishes_timeout_and_cancellation() {
        #[cfg(windows)]
        let cmd = "for /L %i in (1,1,100000000) do @rem wait";
        #[cfg(unix)]
        let cmd = "sleep 30; echo finished";
        let cancel = AtomicBool::new(false);
        let report = execute(cmd, 150, &cancel);
        assert!(report.timed_out && !report.cancelled && report.code.is_none());
        thread::scope(|s| {
            s.spawn(|| {
                thread::sleep(Duration::from_millis(150));
                cancel.store(true, Ordering::Release);
            });
            let report = execute(cmd, 5000, &cancel);
            assert!(report.cancelled && !report.timed_out && report.code.is_none());
        });
    }

    #[cfg(unix)]
    #[test]
    fn a_command_gets_the_environment_of_a_terminal_only_with_its_path() {
        let cwd = std::env::current_dir().unwrap();
        let go = |path: Option<&OsStr>| {
            let show = "echo \"$PATH ${HOME-none}\"";
            let never = AtomicBool::new(false);
            let report = run_checked(&cwd, show, path, 20_000, &never, || Ok(())).unwrap();
            String::from_utf8(report.stdout).unwrap()
        };
        let home = std::env::var("HOME").unwrap();
        assert_eq!(
            go(Some("/tools:/bin".as_ref())),
            format!("/tools:/bin {home}\n")
        );
        assert_eq!(go(None), "/usr/bin:/bin none\n");
    }
}
