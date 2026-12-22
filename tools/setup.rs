//! Offline, per-user Windows setup. Build with rustc --edition=2021.
//! CANOPY_PAYLOAD is the absolute directory of the release binaries.
use std::{
    env, fs,
    io::{self, Read, Write},
    os::windows::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
    },
    path::{Component, Path},
};

const VERSION: &[u8] = env!("CANOPY_VERSION").as_bytes();
const FILES: [(&str, &[u8]); 3] = [
    (
        "canopy.exe",
        include_bytes!(concat!(env!("CANOPY_PAYLOAD"), "/canopy.exe")),
    ),
    (
        "WebView2Loader.dll",
        include_bytes!(concat!(env!("CANOPY_PAYLOAD"), "/WebView2Loader.dll")),
    ),
    ("version.txt", VERSION),
];
const MARKER: &str = ".canopy-install";
const REPARSE_POINT: u32 = 0x400;

fn check(path: &Path, directory: bool) -> io::Result<()> {
    let meta = fs::symlink_metadata(path)?;
    if meta.file_attributes() & REPARSE_POINT != 0
        || (directory && !meta.is_dir())
        || (!directory && (!meta.is_file() || meta.permissions().readonly()))
    {
        return Err(io::Error::other(format!("Unsafe path {}", path.display())));
    }
    Ok(())
}

// Detect accidental edits across upgrades. This receipt is not authentication.
fn receipt(dir: Option<&Path>) -> io::Result<Vec<u8>> {
    let mut result = String::from("Canopy Windows setup v1\n");
    for (name, bytes) in FILES {
        let mut file: Box<dyn Read> = if let Some(dir) = dir {
            let path = dir.join(name);
            check(&path, false)?;
            // Exclusive write access also fails on a mapped executable image.
            Box::new(
                fs::OpenOptions::new()
                    .read(true)
                    .write(true)
                    .share_mode(0)
                    .open(path)?,
            )
        } else {
            Box::new(bytes)
        };
        let mut hash = 0xcbf29ce484222325u64;
        let mut buf = [0; 65536];
        loop {
            let n = file.read(&mut buf)?;
            if n == 0 {
                break;
            }
            for &byte in &buf[..n] {
                hash = (hash ^ byte as u64).wrapping_mul(0x100000001b3);
            }
        }
        result.push_str(&format!("{name} {hash:016x}\n"));
    }
    Ok(result.into_bytes())
}

fn validate(dir: &Path) -> io::Result<()> {
    check(dir, true)?;
    let marker = dir.join(MARKER);
    check(&marker, false)?;
    let expected = receipt(Some(dir))?;
    if fs::read_dir(dir)?.collect::<io::Result<Vec<_>>>()?.len() != FILES.len() + 1
        || fs::metadata(&marker)?.len() != expected.len() as u64
        || fs::read(marker)? != expected
    {
        return Err(io::Error::other("Unrecognized or modified installation"));
    }
    Ok(())
}

fn write_new(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

fn stage(dir: &Path) -> io::Result<()> {
    for (name, bytes) in FILES {
        write_new(&dir.join(name), bytes)?;
    }
    write_new(&dir.join(MARKER), &receipt(None)?)?;
    validate(dir)
}

fn discard_stage(dir: &Path) -> io::Result<()> {
    check(dir, true)?;
    for name in FILES.iter().map(|f| f.0).chain([MARKER]) {
        let path = dir.join(name);
        match check(&path, false) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            result => result?,
        }
        fs::remove_file(path)?;
    }
    fs::remove_dir(dir)
}

// Never replace a destination created between validation and the move.
fn move_dir(from: &Path, to: &Path) -> io::Result<()> {
    #[link(name = "kernel32")]
    extern "system" {
        fn MoveFileW(from: *const u16, to: *const u16) -> i32;
    }
    let wide = |p: &Path| p.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
    let (src, dst) = (wide(from), wide(to));
    // SAFETY: both buffers are NUL-terminated and live through the call.
    if unsafe { MoveFileW(src.as_ptr(), dst.as_ptr()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

fn transaction(target: &Path, work: &Path, uninstall: bool) -> io::Result<()> {
    let old = work.join("previous");
    let new = work.join("new");
    let installed = match fs::symlink_metadata(target) {
        Ok(_) => {
            validate(target)?;
            true
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => false,
        Err(e) => return Err(e),
    };
    if !uninstall {
        stage(&new)?;
    }
    if installed {
        move_dir(target, &old)?;
    }
    let commit = || -> io::Result<()> {
        if installed {
            validate(&old)?;
        }
        if !uninstall {
            move_dir(&new, target)?;
        }
        Ok(())
    };
    if let Err(e) = commit() {
        if installed {
            move_dir(&old, target).map_err(|restore| {
                io::Error::other(format!(
                    "{e}. Restore failed ({restore}). Previous install retained at {}",
                    old.display()
                ))
            })?;
        }
        return Err(e);
    }
    // Commit completed. Never recursively delete unknown files or follow links.
    if installed {
        for name in FILES.iter().map(|f| f.0).chain([MARKER]) {
            fs::remove_file(old.join(name))?;
        }
        fs::remove_dir(old)?;
    }
    Ok(())
}

fn run() -> io::Result<()> {
    let args = env::args_os().skip(1).collect::<Vec<_>>();
    let uninstall = match args.as_slice() {
        [] => false,
        [a] if a == "install" => false,
        [a] if a == "uninstall" => true,
        _ => return Err(io::Error::other("Usage: setup.exe [install|uninstall]")),
    };
    let local =
        env::var_os("LOCALAPPDATA").ok_or_else(|| io::Error::other("Missing LOCALAPPDATA"))?;
    let root = Path::new(&local);
    if !root.is_absolute()
        || !matches!(root.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::Disk(_)))
        || root.components().any(|c| c == Component::ParentDir)
    {
        return Err(io::Error::other("Expected an absolute local profile path"));
    }
    for path in root.ancestors().filter(|p| p.is_absolute()) {
        check(path, true)?;
    }
    let programs = root.join("Programs");
    if !uninstall && !programs.try_exists()? {
        fs::create_dir(&programs)?;
    }
    match check(&programs, true) {
        Err(e) if uninstall && e.kind() == io::ErrorKind::NotFound => return Ok(()),
        result => result?,
    }
    let target = programs.join("Canopy");
    // Atomic creation serializes installers. Leave any interrupted transaction intact.
    let work = programs.join(".Canopy-setup");
    fs::create_dir(&work).map_err(|e| {
        io::Error::other(format!("Check {} for pending setup: {e}", work.display()))
    })?;
    let new = work.join("new");
    let result = if uninstall {
        transaction(&target, &work, true)
    } else {
        fs::create_dir(&new).and_then(|_| {
            let result = transaction(&target, &work, false);
            if result.is_err() && new.try_exists().unwrap_or(false) {
                let _ = discard_stage(&new);
            }
            result
        })
    };
    if let Err(e) = fs::remove_dir(&work) {
        eprintln!("Inspect retained setup files in {} ({e})", work.display());
        result?;
        return Err(e);
    }
    result?;
    println!(
        "{} {}",
        if uninstall { "Removed" } else { "Installed" },
        target.display()
    );
    Ok(())
}

fn main() {
    if let Err(e) = run() {
        eprintln!("Canopy setup failed. Close Canopy before changing the installation. {e}");
        std::process::exit(1);
    }
}
