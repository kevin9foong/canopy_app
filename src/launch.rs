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

    pub fn command(&self) -> CommandBuilder {
        let mut cmd = CommandBuilder::new(&self.shell);
        cmd.cwd(&self.cwd);
        #[cfg(debug_assertions)]
        if let Some(profile) = env::var_os("CANOPY_TEST") {
            // portable-pty also loads registry environment entries. Only
            // inherit what the debug launcher explicitly gave this process.
            cmd.env_clear();
            for (key, value) in env::vars_os() {
                cmd.env(key, value);
            }
            #[cfg(windows)]
            if env::var_os("CANOPY_ISOLATED").is_some() {
                cmd.env("USERPROFILE", profile);
            }
            #[cfg(target_os = "macos")]
            {
                cmd.env("HOME", profile);
                if self.shell == Path::new("/bin/bash") {
                    cmd.args(["--noprofile", "--norc", "-i"]);
                    cmd.env("PS1", "CNP>");
                    cmd.env("HISTFILE", "/dev/null");
                    cmd.env("HISTSIZE", "0");
                    cmd.env_remove("PROMPT_COMMAND");
                }
            }
        }
        #[cfg(target_os = "macos")]
        {
            cmd.env("SHELL", &self.shell);
            cmd.env("TERM", "xterm-256color");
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
