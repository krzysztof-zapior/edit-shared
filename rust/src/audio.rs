//! Decoded sound of a media file, for playing it with Web Audio.

use crate::ffmpeg;

/// Sample rate of the decoded sound, Hz.
pub const RATE: u32 = 48_000;
/// Longest stretch decoded in one go, seconds (stereo float at 48 kHz is 23 MB a minute).
const MAX_SECONDS: f64 = 480.0;

/// Arguments decoding the sound of `path` to interleaved stereo float32 at 48 kHz on stdout.
fn decode_args(path: &str) -> Vec<String> {
    let mut a: Vec<String> = ["-hide_banner", "-loglevel", "error", "-nostdin", "-i"].iter().map(|s| s.to_string()).collect();
    a.push(path.to_string());
    a.extend(["-vn", "-sn", "-dn", "-t"].iter().map(|s| s.to_string()));
    a.push(MAX_SECONDS.to_string());
    a.extend(["-ac", "2", "-ar"].iter().map(|s| s.to_string()));
    a.push(RATE.to_string());
    a.extend(["-f", "f32le", "-acodec", "pcm_f32le", "-"].iter().map(|s| s.to_string()));
    a
}

/// The sound of a file as interleaved stereo float32 samples at 48 kHz (its first 8 minutes at
/// most). Empty when the file has no sound.
#[tauri::command]
pub async fn audio_pcm(path: String) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = ffmpeg::ffmpeg();
        cmd.args(decode_args(&path));
        // A file without an audio stream makes FFmpeg fail ("Output file does not contain any stream"):
        // that is not an error here, just no sound.
        let bytes = match ffmpeg::run(cmd) {
            Ok(out) => out.stdout,
            Err(_) => Vec::new(),
        };
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_to_stereo_float_at_the_fixed_rate() {
        let a = decode_args("/tmp/a b.mp4");
        assert!(a.windows(2).any(|w| w[0] == "-i" && w[1] == "/tmp/a b.mp4"));
        assert!(a.windows(2).any(|w| w[0] == "-ac" && w[1] == "2"));
        assert!(a.windows(2).any(|w| w[0] == "-ar" && w[1] == "48000"));
        assert!(a.windows(2).any(|w| w[0] == "-f" && w[1] == "f32le"));
        assert_eq!(a.last().map(String::as_str), Some("-"));
    }
}
