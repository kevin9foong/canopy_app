use anyhow::{Context, Result};
use std::process::Command;

// A terminal can print any text, so only a plain web address reaches the
// system opener.
fn web_address(url: &str) -> Option<&str> {
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))?;
    let plain = url.len() <= 2048
        && !rest.is_empty()
        && !rest.starts_with('/')
        && url
            .chars()
            .all(|c| !c.is_control() && !c.is_whitespace() && c != '"');
    plain.then_some(url)
}

/// Open a web address in the default browser.
pub fn open(url: &str) -> Result<()> {
    let url = web_address(url).context("Not a web address")?;
    #[cfg(target_os = "macos")]
    let mut command = Command::new("/usr/bin/open");
    #[cfg(windows)]
    let mut command = {
        let mut command = Command::new("rundll32.exe");
        command.arg("url.dll,FileProtocolHandler");
        command
    };
    #[cfg(not(any(target_os = "macos", windows)))]
    let mut command = Command::new("xdg-open");
    let status = command.arg(url).status().context("Could not open link")?;
    anyhow::ensure!(status.success(), "Could not open link");
    Ok(())
}

#[test]
fn only_plain_web_addresses_open() {
    for url in [
        "https://example.com",
        "http://localhost:5173/a?b=c&d=%20#e",
        "https://example.com/path(with)/[brackets]",
    ] {
        assert_eq!(web_address(url), Some(url));
    }
    let long = format!("https://example.com/{}", "a".repeat(2048));
    for url in [
        "",
        "example.com",
        "file:///etc/passwd",
        "javascript:alert(1)",
        "HTTPS://example.com",
        "https://",
        "https:///etc",
        "https://example.com/a b",
        "https://example.com/\"quoted",
        "https://example.com/\nnext",
        "-a Calculator",
        long.as_str(),
    ] {
        assert_eq!(web_address(url), None, "{url}");
    }
}
