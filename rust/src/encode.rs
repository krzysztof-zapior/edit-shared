//! Encodes a stream of raw RGBA frames (and, optionally, a sound file) into a video file with
//! FFmpeg: start, one call per frame, finish. One encode at a time.

use std::io::Write;
use std::process::{Child, ChildStdin, Stdio};
use std::sync::Mutex;

use tauri::ipc::{InvokeBody, Request};
use tauri::State;

use crate::ffmpeg;

struct Session {
    child: Child,
    stdin: Option<ChildStdin>,
    frame_len: usize,
    /// Removed when the encode ends (the mixed sound, written just for it).
    temp_audio: Option<String>,
}

/// The app keeps one of these in its state (`.manage(EncodeState::default())`).
#[derive(Default)]
pub struct EncodeState(Mutex<Option<Session>>);

/// FFmpeg arguments for frames of `width`×`height` arriving on stdin at `fps`.
/// `bottom_up`: rows come last first, as read back from OpenGL.
fn encode_args(output: &str, width: u32, height: u32, fps: u32, audio: Option<&str>, bottom_up: bool) -> Vec<String> {
    let s = |x: &str| x.to_string();
    let mut a = vec![s("-hide_banner"), s("-loglevel"), s("error"), s("-y")];
    a.extend([s("-f"), s("rawvideo"), s("-pix_fmt"), s("rgba"), s("-s"), format!("{width}x{height}"), s("-r"), fps.to_string(), s("-i"), s("-")]);
    if let Some(path) = audio {
        a.extend([s("-i"), s(path)]);
    }
    // yuv420p needs even sides.
    let mut vf = String::from("scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p");
    if bottom_up {
        vf = format!("vflip,{vf}");
    }
    a.extend([s("-vf"), vf, s("-c:v"), s("libx264"), s("-preset"), s("medium"), s("-crf"), s("18"), s("-r"), fps.to_string()]);
    if audio.is_some() {
        a.extend([s("-c:a"), s("aac"), s("-b:a"), s("192k")]);
    }
    a.extend([s("-movflags"), s("+faststart"), s(output)]);
    a
}

fn end(mut session: Session, kill: bool) -> Result<(), String> {
    drop(session.stdin.take());
    if kill {
        let _ = session.child.kill();
    }
    let out = session.child.wait_with_output().map_err(|e| e.to_string());
    if let Some(path) = &session.temp_audio {
        let _ = std::fs::remove_file(path);
    }
    let out = out?;
    if kill || out.status.success() {
        Ok(())
    } else {
        Err(ffmpeg::stderr_tail(&out.stderr))
    }
}

/// Starts encoding to `output`. `audio`: a sound file to put under the picture; with
/// `remove_audio` it is deleted when the encode ends.
#[tauri::command]
pub fn encode_start(
    state: State<'_, EncodeState>,
    output: String,
    width: u32,
    height: u32,
    fps: u32,
    audio: Option<String>,
    remove_audio: Option<bool>,
    bottom_up: Option<bool>,
) -> Result<(), String> {
    let mut slot = state.0.lock().map_err(|e| e.to_string())?;
    if let Some(old) = slot.take() {
        let _ = end(old, true);
    }
    let mut cmd = ffmpeg::ffmpeg();
    cmd.args(encode_args(&output, width, height, fps, audio.as_deref(), bottom_up.unwrap_or(false)));
    cmd.stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("failed to start ffmpeg: {e}"))?;
    let stdin = child.stdin.take();
    *slot = Some(Session {
        child,
        stdin,
        frame_len: width as usize * height as usize * 4,
        temp_audio: if remove_audio.unwrap_or(false) { audio } else { None },
    });
    Ok(())
}

/// One RGBA frame, as the raw body of the call.
#[tauri::command]
pub async fn encode_frame(request: Request<'_>, state: State<'_, EncodeState>) -> Result<(), String> {
    let InvokeBody::Raw(data) = request.body() else {
        return Err("expected raw frame bytes".into());
    };
    let (mut stdin, frame_len) = {
        let mut slot = state.0.lock().map_err(|e| e.to_string())?;
        let session = slot.as_mut().ok_or("no encode is running")?;
        (session.stdin.take().ok_or("the encoder is busy")?, session.frame_len)
    };
    if data.len() != frame_len {
        state.0.lock().map_err(|e| e.to_string())?.as_mut().map(|s| s.stdin = Some(stdin));
        return Err(format!("frame of {} bytes, expected {frame_len}", data.len()));
    }
    let frame = data.clone();
    // Writing blocks while FFmpeg catches up.
    let (stdin, written) = tauri::async_runtime::spawn_blocking(move || {
        let r = stdin.write_all(&frame);
        (stdin, r)
    })
    .await
    .map_err(|e| e.to_string())?;
    let mut slot = state.0.lock().map_err(|e| e.to_string())?;
    match written {
        Ok(()) => {
            if let Some(session) = slot.as_mut() {
                session.stdin = Some(stdin);
            }
            Ok(())
        }
        Err(_) => {
            // FFmpeg has gone: say why.
            drop(stdin);
            match slot.take() {
                Some(session) => Err(end(session, false).err().unwrap_or_else(|| "ffmpeg stopped".into())),
                None => Err("ffmpeg stopped".into()),
            }
        }
    }
}

/// Ends the encode: waits for FFmpeg to finish the file, or with `cancel` stops it.
#[tauri::command]
pub async fn encode_finish(state: State<'_, EncodeState>, cancel: Option<bool>) -> Result<(), String> {
    let session = state.0.lock().map_err(|e| e.to_string())?.take();
    let Some(session) = session else { return Ok(()) };
    let kill = cancel.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || end(session, kill)).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arguments_for_picture_and_sound() {
        let a = encode_args("/tmp/out.mp4", 1920, 1080, 30, Some("/tmp/a.wav"), true);
        let joined = a.join(" ");
        assert!(joined.contains("-f rawvideo -pix_fmt rgba -s 1920x1080 -r 30 -i - -i /tmp/a.wav"));
        assert!(joined.contains("-vf vflip,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p"));
        assert!(joined.contains("-c:a aac"));
        assert_eq!(a.last().map(String::as_str), Some("/tmp/out.mp4"));
    }

    #[test]
    fn no_sound_no_audio_codec() {
        let a = encode_args("o.mp4", 640, 360, 25, None, false).join(" ");
        assert!(!a.contains("-c:a") && !a.contains("vflip"));
    }
}
