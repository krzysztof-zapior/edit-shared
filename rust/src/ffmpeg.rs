//! Locating and invoking the FFmpeg / FFprobe binaries.

use std::path::PathBuf;
use std::process::{Command, Output};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn binary(env_var: &str, name: &str) -> PathBuf {
    match std::env::var_os(env_var) {
        Some(p) if !p.is_empty() => PathBuf::from(p),
        _ => PathBuf::from(name),
    }
}

/// `VIDEOEDIT_FFMPEG` overrides the binary found on PATH.
pub fn ffmpeg() -> Command {
    command(binary("VIDEOEDIT_FFMPEG", "ffmpeg"))
}

/// `VIDEOEDIT_FFPROBE` overrides the binary found on PATH.
pub fn ffprobe() -> Command {
    command(binary("VIDEOEDIT_FFPROBE", "ffprobe"))
}

fn command(bin: PathBuf) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(bin);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

/// Runs a command to completion and turns a non-zero exit into an error carrying stderr.
pub fn run(mut cmd: Command) -> Result<Output, String> {
    let out = cmd
        .output()
        .map_err(|e| format!("failed to start {:?}: {e}", cmd.get_program()))?;
    if out.status.success() {
        Ok(out)
    } else {
        Err(stderr_tail(&out.stderr))
    }
}

/// Last few lines of an FFmpeg error log — the useful part.
pub fn stderr_tail(stderr: &[u8]) -> String {
    let text = String::from_utf8_lossy(stderr);
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    let start = lines.len().saturating_sub(8);
    lines[start..].join("\n")
}

/// Parses rational strings such as "30000/1001" or "25".
pub fn parse_rational(s: &str) -> Option<f64> {
    match s.split_once('/') {
        Some((n, d)) => {
            let n: f64 = n.trim().parse().ok()?;
            let d: f64 = d.trim().parse().ok()?;
            (d != 0.0).then(|| n / d)
        }
        None => s.trim().parse().ok(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rationals() {
        assert_eq!(parse_rational("25"), Some(25.0));
        assert!((parse_rational("30000/1001").unwrap() - 29.97).abs() < 0.001);
        assert_eq!(parse_rational("0/0"), None);
    }
}
