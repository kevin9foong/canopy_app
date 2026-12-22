use anyhow::{ensure, Context, Result};
use serde_json::Value;
use std::{
    env, fs,
    io::{self, BufRead, BufReader, Read, Write},
    os::windows::{
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::{ChildExt, CommandExt},
    },
    path::{Path, PathBuf},
    process::{self, Child, Command, Stdio},
    sync::mpsc::{sync_channel, Receiver, RecvTimeoutError, SyncSender},
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use windows_sys::Win32::System::{
    JobObjects::*,
    Threading::{ResumeThread, WaitForSingleObject, CREATE_NO_WINDOW, CREATE_SUSPENDED},
};

const MAX_FRAME: usize = 1024 * 1024;
const WRITE_TIMEOUT: Duration = Duration::from_secs(3);

struct Home(PathBuf);

impl Home {
    fn create(port: u16) -> Result<Self> {
        let nonce = SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos();
        let dir = env::temp_dir().join(format!("canopy-codex-{}-{nonce}", process::id()));
        // Never reuse or remove an existing directory, including on collision.
        fs::create_dir(&dir)?;
        let home = Self(dir);
        fs::write(
            home.0.join("config.toml"),
            format!(
                r#"model_provider = "fixture"
model = "gpt-5"
sandbox_mode = "read-only"
approval_policy = "on-request"
cli_auth_credentials_store = "file"
check_for_update_on_startup = false
web_search = "disabled"
[analytics]
enabled = false
[model_providers.fixture]
name = "Offline fixture"
base_url = "http://127.0.0.1:{port}/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
"#
            ),
        )?;
        Ok(home)
    }
}

impl Drop for Home {
    fn drop(&mut self) {
        for _ in 0..10 {
            if fs::remove_dir_all(&self.0).is_ok() {
                return;
            }
            thread::sleep(Duration::from_millis(50));
        }
    }
}

struct Process {
    job: OwnedHandle,
    child: Child,
    _home: Home,
}

impl Process {
    fn start(exe: &Path, port: u16) -> Result<Self> {
        let home = Home::create(port)?;
        let root = PathBuf::from(env::var_os("SystemRoot").context("Missing SystemRoot")?);
        let system = root.join("System32");
        let mut command = Command::new(exe);
        command
            .args(["app-server", "--listen", "stdio://"])
            .current_dir(&home.0)
            .env_clear()
            .env("SystemRoot", &root)
            .env("ComSpec", system.join("cmd.exe"))
            .env("PATH", system)
            .env("NO_PROXY", "127.0.0.1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED);
        for key in [
            "CODEX_HOME",
            "HOME",
            "USERPROFILE",
            "APPDATA",
            "LOCALAPPDATA",
            "ProgramData",
            "TEMP",
            "TMP",
        ] {
            command.env(key, &home.0);
        }
        for key in ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"] {
            command.env(key, "http://127.0.0.1:1");
        }

        // SAFETY: the job is unnamed and non-inheritable. All borrowed handles
        // remain owned until after the corresponding calls. No child code can
        // run before assignment, even if the executable starts a helper.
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
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of_val(&limits) as u32,
            ) == 0
            {
                return Err(io::Error::last_os_error().into());
            }
            let mut child = command.spawn()?;
            if AssignProcessToJobObject(raw, child.as_raw_handle()) == 0 {
                let err = io::Error::last_os_error();
                let _ = child.kill();
                return Err(err.into());
            }
            let process = Self {
                job,
                child,
                _home: home,
            };
            if ResumeThread(process.child.main_thread_handle().as_raw_handle()) == u32::MAX {
                return Err(io::Error::last_os_error().into());
            }
            Ok(process)
        }
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        // SAFETY: both handles are owned through the bounded wait. Closing
        // the job is a second cleanup path if explicit termination fails.
        unsafe {
            TerminateJobObject(self.job.as_raw_handle(), 1);
            WaitForSingleObject(self.child.as_raw_handle(), 1500);
        }
    }
}

fn frame(input: &mut impl BufRead) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    let n = input
        .take(MAX_FRAME as u64 + 1)
        .read_until(b'\n', &mut bytes)?;
    ensure!(n != 0, "Codex stdout closed");
    ensure!(n <= MAX_FRAME, "Oversized Codex frame");
    ensure!(bytes.last() == Some(&b'\n'), "Truncated Codex frame");
    Ok(bytes)
}

fn decode(bytes: &[u8]) -> Result<Value> {
    let value: Value =
        serde_json::from_slice(bytes).map_err(|_| anyhow::anyhow!("Malformed Codex JSON"))?;
    ensure!(value.is_object(), "Expected Codex message object");
    Ok(value)
}

// Keep EOF distinct from a truncated record, an I/O error or a lost reader.
// Only a deliberate input close followed by clean shutdown seals a goal.
fn next_frame(input: &mut impl BufRead) -> Result<Option<Vec<u8>>> {
    if input.fill_buf()?.is_empty() {
        return Ok(None);
    }
    frame(input).map(Some)
}

type Request = (Vec<u8>, SyncSender<io::Result<()>>);

pub struct Server {
    process: Process,
    send: Option<SyncSender<Request>>,
    output: Receiver<Result<Option<Vec<u8>>>>,
}

impl Server {
    pub fn start(exe: &Path, port: u16, cwd: &Path) -> Result<Self> {
        ensure!(
            exe.is_absolute()
                && exe
                    .file_name()
                    .is_some_and(|n| n.eq_ignore_ascii_case("codex.exe"))
                && exe.is_file(),
            "Expected absolute Codex executable"
        );
        // The project is scoped to thread/start. Never trust it as a startup
        // configuration source or interpolate it into TOML or command arguments.
        ensure!(
            port != 0 && cwd.is_absolute() && cwd.is_dir(),
            "Invalid Codex target"
        );
        let mut process = Process::start(exe, port)?;
        let mut input = process.child.stdin.take().context("Missing Codex stdin")?;
        let mut reader = BufReader::new(
            process
                .child
                .stdout
                .take()
                .context("Missing Codex stdout")?,
        );
        let (send, requests) = sync_channel::<Request>(1);
        thread::Builder::new().spawn(move || {
            for (bytes, ack) in requests {
                let result = input.write_all(&bytes);
                let failed = result.is_err();
                if ack.send(result).is_err() || failed {
                    break;
                }
            }
        })?;
        // Queue wire bytes so JSON allocation cannot multiply the 8 MiB
        // pending-output limit. Backpressure eventually stalls the pipe.
        let (tx, output) = sync_channel(8);
        thread::Builder::new().spawn(move || loop {
            let next = next_frame(&mut reader);
            let finished = !matches!(next, Ok(Some(_)));
            if tx.send(next).is_err() || finished {
                break;
            }
        })?;
        Ok(Self {
            process,
            send: Some(send),
            output,
        })
    }

    pub fn write(&mut self, message: &Value) -> Result<()> {
        let mut bytes = serde_json::to_vec(message)?;
        ensure!(bytes.len() < MAX_FRAME, "Oversized Codex request");
        bytes.push(b'\n');
        let (ack, done) = sync_channel(1);
        self.send
            .as_ref()
            .context("Codex input closed")?
            .try_send((bytes, ack))
            .map_err(|_| anyhow::anyhow!("Codex stdin unavailable"))?;
        done.recv_timeout(WRITE_TIMEOUT)
            .context("Codex write unconfirmed")??;
        Ok(())
    }

    pub fn read(&mut self, timeout: Duration) -> Result<Option<Value>> {
        match self.output.recv_timeout(timeout) {
            Ok(bytes) => decode(&bytes?.context("Codex stdout closed")?).map(Some),
            Err(RecvTimeoutError::Timeout) => Ok(None),
            Err(RecvTimeoutError::Disconnected) => anyhow::bail!("Codex reader closed"),
        }
    }

    pub fn home(&self) -> PathBuf {
        self.process._home.0.clone()
    }

    pub fn close_input(&mut self) {
        self.send.take();
    }

    pub fn drain(&mut self, timeout: Duration) -> Result<Option<Value>> {
        ensure!(self.send.is_none(), "Codex input still open");
        let started = std::time::Instant::now();
        if let Some(bytes) = self
            .output
            .recv_timeout(timeout)
            .context("Incomplete Codex shutdown")??
        {
            return decode(&bytes).map(Some);
        }
        let remaining = timeout
            .saturating_sub(started.elapsed())
            .as_millis()
            .min(3000) as u32;
        // SAFETY: this process owns the child for the entire bounded wait.
        let status = unsafe { WaitForSingleObject(self.process.child.as_raw_handle(), remaining) };
        ensure!(
            status == 0 && self.process.child.wait()?.success(),
            "Codex shutdown failed"
        );
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn goal_shutdown_distinguishes_eof_and_partial_output() {
        let mut stream = b"{}\n".as_slice();
        assert_eq!(next_frame(&mut stream).unwrap().unwrap(), b"{}\n");
        assert!(next_frame(&mut stream).unwrap().is_none());
        assert!(next_frame(&mut b"{}".as_slice()).is_err());
    }

    #[test]
    fn isolated_fixture_configuration() {
        let home = Home::create(54321).unwrap();
        let path = home.0.clone();
        let config = fs::read_to_string(path.join("config.toml")).unwrap();
        assert!(config.contains(r#"base_url = "http://127.0.0.1:54321/v1""#));
        assert!(config.contains(r#"approval_policy = "on-request""#));
        assert!(config.contains(r#"sandbox_mode = "read-only""#));
        assert!(!config.contains("[projects."));
        assert!(!path.join("auth.json").exists());
        drop(home);
        assert!(!path.exists());
    }

    #[test]
    fn rejects_invalid_frames_and_partial_eof() {
        for mut bytes in [b"bad\n".as_slice(), b"[]\n", b"\xff\n", b"{}", b""] {
            assert!(frame(&mut bytes).and_then(|b| decode(&b)).is_err());
        }
        let mut input = b"{}\r\n{}\n".as_slice();
        for _ in 0..2 {
            assert!(decode(&frame(&mut input).unwrap()).unwrap().is_object());
        }
        assert!(frame(&mut input).is_err());
    }

    #[test]
    fn stops_at_limit_even_without_newline() {
        let bytes = vec![b'x'; MAX_FRAME * 2];
        let mut input = bytes.as_slice();
        assert!(frame(&mut input).is_err());
        assert_eq!(input.len(), MAX_FRAME - 1);
    }
}
