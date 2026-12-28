use anyhow::{bail, ensure, Context, Result};
use portable_pty::CommandBuilder;
use std::{
    env,
    ffi::OsString,
    path::{self, Path, PathBuf},
};

#[derive(Default, Debug)]
struct Options {
    shell: Option<PathBuf>,
    cwd: Option<PathBuf>,
}

fn parse(mut args: impl Iterator<Item = OsString>) -> Result<Options> {
    let mut options = Options::default();
    while let Some(flag) = args.next() {
        let slot = match flag.to_str() {
            #[cfg(target_os = "macos")]
            Some(arg) if arg.starts_with("-psn_") => continue,
            Some("--shell") => &mut options.shell,
            Some("--cwd") => &mut options.cwd,
            _ => bail!("Unknown option {flag:?}. Use --shell <executable> or --cwd <directory>"),
        };
        ensure!(slot.is_none(), "Duplicate option {flag:?}");
        let value = args
            .next()
            .filter(|v| !v.is_empty() && !v.to_string_lossy().starts_with("--"))
            .with_context(|| format!("Missing value for {flag:?}"))?;
        *slot = Some(value.into());
    }
    Ok(options)
}

#[cfg(windows)]
fn search_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(root) = env::var_os("ProgramFiles") {
        dirs.push(PathBuf::from(root).join(r"PowerShell\7"));
    }
    if let Some(root) = env::var_os("SystemRoot") {
        let system = PathBuf::from(root).join("System32");
        dirs.push(system.join(r"WindowsPowerShell\v1.0"));
        dirs.push(system);
    }
    dirs.extend(env::split_paths(&env::var_os("PATH").unwrap_or_default()));
    dirs
}

// Never search empty/relative PATH entries. Resolve relative paths supplied
// explicitly against the launching process, independently of --cwd.
fn resolve_shell(file: &Path, dirs: &[PathBuf], exists: impl Fn(&Path) -> bool) -> Result<PathBuf> {
    let selected = if file.file_name() == Some(file.as_os_str()) {
        dirs.iter()
            .filter(|dir| dir.is_absolute())
            .map(|dir| dir.join(file))
            .find(|candidate| exists(candidate))
    } else {
        let absolute = path::absolute(file)?;
        exists(&absolute).then_some(absolute)
    };
    selected.with_context(|| format!("Shell not found or not executable: {}", file.display()))
}

#[cfg(windows)]
fn select_shell(
    request: Option<PathBuf>,
    dirs: &[PathBuf],
    exists: impl Fn(&Path) -> bool,
) -> Result<PathBuf> {
    if let Some(mut file) = request {
        if file.extension().is_none() {
            file.set_extension("exe");
        }
        ensure!(
            file.extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("exe")),
            "Expected a shell executable (.exe), got {}",
            file.display()
        );
        return resolve_shell(&file, dirs, exists);
    }
    ["pwsh.exe", "powershell.exe", "cmd.exe"]
        .into_iter()
        .find_map(|name| resolve_shell(Path::new(name), dirs, &exists).ok())
        .context("No shell found. Install PowerShell or specify --shell <executable>")
}

#[cfg(target_os = "macos")]
fn select_shell(
    request: Option<PathBuf>,
    preferred: Option<PathBuf>,
    dirs: &[PathBuf],
) -> Result<PathBuf> {
    fn executable(path: &Path) -> bool {
        use std::{ffi::CString, os::unix::ffi::OsStrExt};
        path.is_file()
            && CString::new(path.as_os_str().as_bytes()).is_ok_and(|name| {
                // SAFETY: name owns the terminated path for the duration of access.
                unsafe { libc::access(name.as_ptr(), libc::X_OK) == 0 }
            })
    }
    if let Some(file) = request {
        return resolve_shell(&file, dirs, executable);
    }
    if let Some(file) = preferred.filter(|p| p.is_absolute() && executable(p)) {
        return Ok(file);
    }
    resolve_shell(Path::new("/bin/zsh"), dirs, executable)
}

#[cfg(target_os = "macos")]
fn accepts_login_flag(shell: &Path) -> bool {
    shell
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| {
            matches!(
                name,
                "zsh" | "bash" | "sh" | "dash" | "ksh" | "fish" | "tcsh" | "csh" | "nu"
            )
        })
}

#[cfg(target_os = "macos")]
fn terminal_env(current: impl Fn(&str) -> Option<OsString>) -> Vec<(&'static str, OsString)> {
    let mut vars: Vec<(&'static str, OsString)> = vec![
        ("TERM", "xterm-256color".into()),
        ("COLORTERM", "truecolor".into()),
        ("TERM_PROGRAM", "Canopy".into()),
        ("TERM_PROGRAM_VERSION", env!("CARGO_PKG_VERSION").into()),
    ];
    // Finder sets no locale, and shells then treat UTF-8 input as bytes.
    let unset = |name: &str| current(name).is_none_or(|value| value.is_empty());
    if ["LC_ALL", "LC_CTYPE", "LANG"].into_iter().all(unset) {
        vars.push(("LANG", "en_US.UTF-8".into()));
    }
    vars
}

#[cfg(target_os = "macos")]
static ZSH_MARKS: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

/// Writes the zsh startup files that mark each prompt into `profile`. Each
/// zsh that starts after this call reads them.
#[cfg(target_os = "macos")]
pub fn install_zsh_marks(profile: &Path) {
    if let Some(dir) = write_zsh_marks(&profile.join("shell/zsh")) {
        let _ = ZSH_MARKS.set(dir);
    }
}

#[cfg(target_os = "macos")]
fn write_zsh_marks(dir: &Path) -> Option<PathBuf> {
    let files = [
        (".zshenv", include_str!("shell/zsh/zshenv")),
        ("marks.zsh", include_str!("shell/zsh/marks.zsh")),
    ];
    std::fs::create_dir_all(dir).ok()?;
    for (name, text) in files {
        let file = dir.join(name);
        if std::fs::read_to_string(&file).is_ok_and(|old| old == text) {
            continue;
        }
        std::fs::write(file, text).ok()?;
    }
    Some(dir.to_path_buf())
}

/// zsh reads its first startup file from ZDOTDIR. That file gives the
/// person's own ZDOTDIR back before zsh reads their files.
#[cfg(target_os = "macos")]
fn mark_zsh_prompts(cmd: &mut CommandBuilder, dir: &Path, own: Option<OsString>) {
    match own {
        Some(own) => cmd.env("CANOPY_ZSH_ZDOTDIR", own),
        None => cmd.env_remove("CANOPY_ZSH_ZDOTDIR"),
    }
    cmd.env("ZDOTDIR", dir);
}

/// Starts a zsh that reads the startup files in `dir` before the person's.
#[cfg(target_os = "macos")]
pub fn zsh_reads(cmd: &mut CommandBuilder, dir: &Path) {
    mark_zsh_prompts(cmd, dir, env::var_os("ZDOTDIR"));
}

fn directory(request: Option<PathBuf>, home: Option<PathBuf>) -> Result<PathBuf> {
    let dir = match request {
        Some(dir) => path::absolute(dir)?,
        None => home
            .filter(|p| p.is_absolute())
            .context("Home directory unavailable. Specify --cwd <directory>")?,
    };
    ensure!(dir.is_dir(), "Invalid working directory: {}", dir.display());
    Ok(dir)
}

/// A program that a terminal runs before its shell.
#[cfg(target_os = "macos")]
#[derive(Clone, Debug)]
pub struct Program {
    pub args: Vec<OsString>,
    pub path: OsString,
}

// The marks say when the program starts and how it ends, as zsh does for a
// command that a person types. `aid` tells the last one from the marks of a
// shell that the program runs. Ctrl+C ends the program, not this script.
#[cfg(target_os = "macos")]
const THEN_SHELL: &str = r#"login=$1; shift; trap : INT
printf '\033]133;C\007'; "$@"; printf '\033]133;D;%d;aid=canopy\007' $?
exec "$0" $login"#;

pub struct Launch {
    pub shell: PathBuf,
    pub cwd: PathBuf,
}

impl Launch {
    pub fn from_env() -> Result<Self> {
        let options = parse(env::args_os().skip(1))?;
        Ok(Self {
            #[cfg(windows)]
            shell: select_shell(options.shell, &search_dirs(), Path::is_file)?,
            #[cfg(target_os = "macos")]
            shell: select_shell(
                options.shell,
                env::var_os("SHELL").map(PathBuf::from),
                &env::split_paths(&env::var_os("PATH").unwrap_or_default()).collect::<Vec<_>>(),
            )?,
            cwd: directory(options.cwd, env::home_dir())?,
        })
    }

    /// The program gets each argument as it is, whatever shell the person has.
    #[cfg(target_os = "macos")]
    pub fn command_with(&self, program: &Program) -> CommandBuilder {
        let mut cmd = self.command();
        let argv = cmd.get_argv_mut();
        let login = argv.contains(&"-l".into());
        *argv = ["/bin/sh", "-c", THEN_SHELL].map(OsString::from).to_vec();
        argv.push(self.shell.clone().into());
        argv.push(if login { "-l" } else { "" }.into());
        argv.extend(program.args.iter().cloned());
        cmd.env("PATH", &program.path);
        // A Canopy that an agent started must not pass on that agent's session.
        cmd.env_remove("CLAUDECODE");
        cmd.env_remove("CLAUDE_CODE_ENTRYPOINT");
        cmd
    }

    pub fn command(&self) -> CommandBuilder {
        // A release build does not read the names of the debug profile.
        #[cfg(debug_assertions)]
        let (profile, isolated) = (
            env::var_os("CANOPY_TEST"),
            env::var_os("CANOPY_ISOLATED").is_some(),
        );
        #[cfg(not(debug_assertions))]
        let (profile, isolated) = (None, false);
        self.command_for(profile, isolated)
    }

    /// `profile` is the folder of a debug run's state. An `isolated` run
    /// gives the shell that folder as its home.
    #[cfg_attr(not(debug_assertions), allow(unused_variables))]
    fn command_for(&self, profile: Option<OsString>, isolated: bool) -> CommandBuilder {
        let mut cmd = CommandBuilder::new(&self.shell);
        cmd.cwd(&self.cwd);
        #[cfg(debug_assertions)]
        if let Some(profile) = profile {
            // portable-pty also loads registry environment entries. Only
            // inherit what the debug launcher explicitly gave this process.
            cmd.env_clear();
            for (key, value) in env::vars_os() {
                cmd.env(key, value);
            }
            #[cfg(windows)]
            if isolated {
                cmd.env("USERPROFILE", profile);
            }
            // A run that is not isolated keeps only Canopy's own state in
            // the profile. The shell is the person's own, in their home.
            #[cfg(target_os = "macos")]
            if isolated {
                cmd.env("HOME", profile);
                if self.shell == Path::new("/bin/bash") {
                    cmd.args(["--noprofile", "--norc", "-i"]);
                    cmd.env("PS1", "CNP>");
                    cmd.env("HISTFILE", "/dev/null");
                    cmd.env("HISTSIZE", "0");
                    // Apple's bash says at each start that zsh is now the
                    // default shell.
                    cmd.env("BASH_SILENCE_DEPRECATION_WARNING", "1");
                    cmd.env_remove("PROMPT_COMMAND");
                }
            } else {
                cmd.env_remove("CANOPY_TEST");
            }
        }
        #[cfg(target_os = "macos")]
        {
            cmd.env("SHELL", &self.shell);
            for (name, value) in terminal_env(|name| env::var_os(name)) {
                cmd.env(name, value);
            }
            // An app opened from Finder inherits no shell profile. Start a
            // login shell, as Terminal does, so PATH matches the user's setup.
            if cmd.get_argv().len() == 1 && accepts_login_flag(&self.shell) {
                cmd.arg("-l");
            }
            if let Some(dir) = ZSH_MARKS
                .get()
                .filter(|_| self.shell.file_name() == Some("zsh".as_ref()))
            {
                mark_zsh_prompts(&mut cmd, dir, env::var_os("ZDOTDIR"));
            }
        }
        #[cfg(windows)]
        if self
            .shell
            .file_name()
            .is_some_and(|name| name.eq_ignore_ascii_case("cmd.exe"))
        {
            cmd.arg("/d");
            if cfg!(debug_assertions) && env::var_os("CANOPY_TEST").is_some() {
                cmd.env("PROMPT", "CNP$G");
            }
        }
        cmd
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn defaults_prefer_shell_version_over_path_order() {
        let dirs = [
            PathBuf::from(r"C:\Windows"),
            PathBuf::from(r"C:\Program Files"),
        ];
        let files = [
            dirs[1].join("pwsh.exe"),
            dirs[0].join("powershell.exe"),
            dirs[0].join("cmd.exe"),
        ];
        for (i, expected) in files.iter().enumerate() {
            let selected =
                select_shell(None, &dirs, |p| files[i..].iter().any(|f| f == p)).unwrap();
            assert_eq!(&selected, expected);
        }
        assert!(select_shell(None, &dirs, |_| false).is_err());
        assert!(select_shell(None, &[".".into(), "".into(), "bin".into()], |_| true).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn explicit_shell_never_falls_back() {
        let dirs = [PathBuf::from(r"C:\Windows")];
        assert_eq!(
            select_shell(Some("cmd".into()), &dirs, |_| true).unwrap(),
            dirs[0].join("cmd.exe")
        );
        let path = PathBuf::from(r"C:\My Tools\custom.exe");
        assert_eq!(
            select_shell(Some(path.clone()), &dirs, |_| true).unwrap(),
            path
        );
        let error =
            select_shell(Some("missing".into()), &dirs, |p| p.ends_with("cmd.exe")).unwrap_err();
        assert!(error.to_string().contains("missing.exe"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn mac_shell_defaults_and_overrides() {
        let bash = PathBuf::from("/bin/bash");
        let zsh = PathBuf::from("/bin/zsh");
        let dirs = [".".into(), "/bin".into()];
        for preferred in [
            None,
            Some("bash".into()),
            Some("/bin".into()),
            Some("/etc/hosts".into()),
        ] {
            assert_eq!(select_shell(None, preferred, &dirs).unwrap(), zsh);
        }
        assert_eq!(select_shell(None, Some(bash.clone()), &dirs).unwrap(), bash);
        assert_eq!(
            select_shell(Some("bash".into()), Some(zsh.clone()), &dirs).unwrap(),
            bash
        );
        assert_eq!(select_shell(Some(bash.clone()), None, &[]).unwrap(), bash);
        assert!(select_shell(Some("missing".into()), Some(zsh), &dirs).is_err());
        assert!(parse(["-psn_0_12345".into()].into_iter()).is_ok());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn mac_shell_starts_as_a_login_shell_with_terminal_env() {
        let launch = |shell: &str| Launch {
            shell: shell.into(),
            cwd: env::temp_dir(),
        };
        let zsh = launch("/bin/zsh").command();
        assert_eq!(zsh.get_argv(), &["/bin/zsh", "-l"]);
        assert_eq!(zsh.get_env("COLORTERM"), Some("truecolor".as_ref()));
        assert_eq!(zsh.get_env("TERM_PROGRAM"), Some("Canopy".as_ref()));
        assert_eq!(zsh.get_env("TERM"), Some("xterm-256color".as_ref()));
        let custom = launch("/opt/tools/my-repl").command();
        assert_eq!(custom.get_argv(), &["/opt/tools/my-repl"]);
    }

    #[cfg(all(target_os = "macos", debug_assertions))]
    #[test]
    fn only_an_isolated_debug_run_replaces_the_persons_shell_setup() {
        let launch = |shell: &str| Launch {
            shell: shell.into(),
            cwd: env::temp_dir(),
        };
        let profile = || Some(OsString::from("/profile"));
        let home = env::var_os("HOME");

        // `node dev.mjs run-isolated`: the person's login shell and home.
        for shell in ["/bin/zsh", "/bin/bash"] {
            let own = launch(shell).command_for(profile(), false);
            assert_eq!(own.get_argv(), &[shell, "-l"]);
            assert_eq!(own.get_env("HOME"), home.as_deref());
            assert_eq!(own.get_env("PS1"), env::var_os("PS1").as_deref());
            assert_eq!(own.get_env("CANOPY_TEST"), None);
        }

        // The test scenarios: a bare bash with a fixed prompt in the profile.
        let fixture = launch("/bin/bash").command_for(profile(), true);
        assert_eq!(
            fixture.get_argv(),
            &["/bin/bash", "--noprofile", "--norc", "-i"]
        );
        assert_eq!(fixture.get_env("HOME"), Some("/profile".as_ref()));
        assert_eq!(fixture.get_env("PS1"), Some("CNP>".as_ref()));
    }

    /// Runs `input` in an interactive zsh that reads Canopy's startup files
    /// first, with `home` as its home folder, and returns what zsh showed.
    #[cfg(target_os = "macos")]
    fn zsh_shows(home: &Path, own: Option<&Path>, input: &str) -> String {
        use portable_pty::{native_pty_system, PtySize};
        use std::io::{Read, Write};
        use std::time::{Duration, Instant};

        let marks = write_zsh_marks(&home.join("canopy/shell/zsh")).unwrap();
        let mut cmd = CommandBuilder::new("/bin/zsh");
        cmd.env_clear();
        cmd.env("HOME", home);
        cmd.env("TERM", "xterm-256color");
        cmd.env("PATH", "/usr/bin:/bin");
        cmd.cwd(home);
        cmd.arg("-i");
        mark_zsh_prompts(&mut cmd, &marks, own.map(Into::into));
        let pair = native_pty_system().openpty(PtySize::default()).unwrap();
        let mut shell = pair.slave.spawn_command(cmd).unwrap();
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().unwrap();
        let (send, shown) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut text = Vec::new();
            let _ = reader.read_to_end(&mut text);
            let _ = send.send(text);
        });
        let mut writer = pair.master.take_writer().unwrap();
        writer.write_all(input.as_bytes()).unwrap();
        let deadline = Instant::now() + Duration::from_secs(20);
        while shell.try_wait().unwrap().is_none() {
            assert!(Instant::now() < deadline, "zsh did not exit");
            std::thread::sleep(Duration::from_millis(20));
        }
        drop(writer);
        drop(pair.master);
        String::from_utf8_lossy(&shown.recv_timeout(Duration::from_secs(10)).unwrap()).into()
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn zsh_marks_each_prompt_and_reads_the_persons_own_files() {
        const MARK: &str = "\x1b]133;A\x07";
        const LEAK: &str = "[[ $PS1 == *133* ]] && print LEAK || print CLEAN\n";
        const SEEN: &str =
            "print -r -- \"Z=${ZDOTDIR-none} E=${FROM_ENV-} C=${CANOPY_ZSH_ZDOTDIR-none}\"\n";
        let root = env::temp_dir().join(format!("canopy-zsh-marks-{}", std::process::id()));
        let home = |name: &str, files: &[(&str, &str)]| {
            let home = root.join(name);
            for (file, text) in files {
                let file = home.join(file);
                std::fs::create_dir_all(file.parent().unwrap()).unwrap();
                std::fs::write(file, text).unwrap();
            }
            home
        };

        // A prompt that .zshrc sets one time.
        let fixed = home(
            "fixed",
            &[(".zshenv", "FROM_ENV=1\n"), (".zshrc", "PS1='P> '\n")],
        );
        let shown = zsh_shows(&fixed, None, &format!("print OUT\n{LEAK}{SEEN}exit\n"));
        assert!(shown.matches(MARK).count() >= 4, "{shown:?}");
        // The output of a command starts with its own mark, after the
        // command line and before the first thing the command prints.
        assert!(shown.contains("\x1b]133;C\x07OUT\r\n"), "{shown:?}");
        assert!(shown.contains("\x1b]133;C\x07CLEAN\r\n"), "{shown:?}");
        assert!(shown.contains("Z=none E=1 C=none"), "{shown:?}");

        // A theme that makes the prompt again before each prompt.
        let theme = home(
            "theme",
            &[(
                ".zshrc",
                "theme() { PS1='T> ' }\nprecmd_functions+=(theme)\n",
            )],
        );
        let first = zsh_shows(&theme, None, "exit\n");
        assert!(first.contains(MARK), "{first:?}");
        let shown = zsh_shows(&theme, None, &format!("true\n{LEAK}exit\n"));
        assert!(shown.matches(MARK).count() >= 3, "{shown:?}");
        assert!(shown.contains("\x1b]133;C\x07CLEAN\r\n"), "{shown:?}");

        // A person who keeps the zsh files in a folder of their own.
        let own = home("own", &[("zd/.zshrc", "PS1='Z> '\n")]);
        let zd = own.join("zd");
        let shown = zsh_shows(&own, Some(&zd), &format!("{SEEN}exit\n"));
        assert!(
            shown.contains(&format!("Z={} E= C=none", zd.display())),
            "{shown:?}"
        );
        assert!(shown.matches(MARK).count() >= 2, "{shown:?}");

        // A person who turns the marks off.
        let off = home("off", &[(".zshrc", "CANOPY_PROMPT_MARKS=off\n")]);
        let shown = zsh_shows(&off, None, "true\nexit\n");
        // The prompt shows the name of the computer, which can have a 133 in it.
        assert!(!shown.contains("\x1b]133"), "{shown:?}");

        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn zsh_reads_the_marks_and_other_shells_do_not() {
        let dir = Path::new("/profile/shell/zsh");
        let mut zsh = CommandBuilder::new("/bin/zsh");
        mark_zsh_prompts(&mut zsh, dir, Some("/own".into()));
        assert_eq!(zsh.get_env("ZDOTDIR"), Some(dir.as_os_str()));
        assert_eq!(zsh.get_env("CANOPY_ZSH_ZDOTDIR"), Some("/own".as_ref()));
        mark_zsh_prompts(&mut zsh, dir, None);
        assert_eq!(zsh.get_env("CANOPY_ZSH_ZDOTDIR"), None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn mac_locale_defaults_to_utf8_only_when_unset() {
        let lang = |vars: &[(&str, &str)]| {
            terminal_env(|name| {
                vars.iter()
                    .find(|(key, _)| *key == name)
                    .map(|(_, value)| OsString::from(value))
            })
            .into_iter()
            .find(|(name, _)| *name == "LANG")
            .map(|(_, value)| value)
        };
        assert_eq!(lang(&[]), Some("en_US.UTF-8".into()));
        assert_eq!(lang(&[("LANG", "")]), Some("en_US.UTF-8".into()));
        assert_eq!(lang(&[("LANG", "ja_JP.UTF-8")]), None);
        assert_eq!(lang(&[("LC_ALL", "en_SG.UTF-8")]), None);
        assert_eq!(lang(&[("LC_CTYPE", "UTF-8")]), None);
    }

    #[test]
    fn home_and_explicit_directory_with_spaces() {
        let home = env::temp_dir();
        assert_eq!(directory(None, Some(home.clone())).unwrap(), home);
        let folder = home.join(format!("Canopy launch {}", std::process::id()));
        std::fs::create_dir(&folder).unwrap();
        let opts = parse(
            [
                "--cwd".into(),
                folder.clone().into_os_string(),
                "--shell".into(),
                "cmd".into(),
            ]
            .into_iter(),
        )
        .unwrap();
        assert_eq!(directory(opts.cwd, Some(home.clone())).unwrap(), folder);
        std::fs::remove_dir(&folder).unwrap();
        assert!(directory(Some(folder), Some(home)).is_err());
    }

    #[test]
    fn rejects_bad_options() {
        for args in [
            vec!["--cwd"],
            vec!["--shell", "--cwd"],
            vec!["--shell", ""],
            vec!["--other"],
            vec!["--cwd", ".", "--cwd", "."],
        ] {
            assert!(parse(args.into_iter().map(OsString::from)).is_err());
        }
    }
}
