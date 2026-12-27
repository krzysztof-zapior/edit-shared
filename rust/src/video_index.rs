//! Frame index of a video file for frame-accurate preview decoding (WebCodecs).
//!
//! FFprobe lists every video packet once (time, size, position, keyframe flag);
//! the frontend then reads packets straight from the original file and feeds a
//! hardware VideoDecoder. Nothing is copied or re-encoded.

use serde::{Deserialize, Serialize};
use std::io::{Read, Seek, SeekFrom};

use crate::ffmpeg;

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct VideoIndex {
    /// FFmpeg codec name (h264, hevc, …).
    pub codec: String,
    /// WebCodecs codec string (e.g. "avc1.64002a"), when it can be derived.
    pub codec_string: Option<String>,
    /// Decoder configuration record (avcC / hvcC) for `VideoDecoder.configure`.
    pub description: Vec<u8>,
    pub width: u32,
    pub height: u32,
    /// Display rotation in degrees from the file's metadata (phones), 0 when none.
    #[serde(default)]
    pub rotation: i32,
    /// Packets in decode (file) order; times in seconds.
    pub pts: Vec<f64>,
    /// Byte offset of each packet's data in the file.
    pub offset: Vec<u64>,
    pub size: Vec<u32>,
    /// Indices (into the arrays above) of keyframes.
    pub keyframes: Vec<u32>,
}

/// Parses an FFprobe hex dump ("00000000: 0164 002a ffe1 …  .d.*") into bytes.
fn parse_hexdump(dump: &str) -> Vec<u8> {
    let mut out = Vec::new();
    for line in dump.lines() {
        let Some((_, rest)) = line.split_once(": ") else { continue };
        // Hex groups end where the two-space gap before the ASCII column starts.
        let hex = rest.split("  ").next().unwrap_or("");
        for group in hex.split_whitespace() {
            let mut chars = group.as_bytes().chunks(2);
            for pair in &mut chars {
                if let Ok(s) = std::str::from_utf8(pair) {
                    if let Ok(b) = u8::from_str_radix(s, 16) {
                        out.push(b);
                    }
                }
            }
        }
    }
    out
}

/// WebCodecs codec string from a decoder configuration record.
fn codec_string(codec: &str, desc: &[u8]) -> Option<String> {
    match codec {
        // avcC: version, profile, compatibility, level.
        "h264" if desc.len() >= 4 => Some(format!("avc1.{:02x}{:02x}{:02x}", desc[1], desc[2], desc[3])),
        // hvcC: profile space/tier/idc, compatibility flags (bit-reversed), constraint bytes, level.
        "hevc" if desc.len() >= 13 => {
            let space = ["", "A", "B", "C"][(desc[1] >> 6) as usize];
            let tier = if desc[1] & 0x20 != 0 { "H" } else { "L" };
            let idc = desc[1] & 0x1f;
            let compat = u32::from_be_bytes([desc[2], desc[3], desc[4], desc[5]]).reverse_bits();
            let level = desc[12];
            Some(format!("hvc1.{space}{idc}.{compat:x}.{tier}{level}.B0"))
        }
        _ => None,
    }
}

/// Matroska positions point at the block header (track number, timecode, flags), not the frame.
fn matroska_header_len(file: &mut std::fs::File, pos: u64) -> Option<u64> {
    let mut first = [0u8; 1];
    file.seek(SeekFrom::Start(pos)).ok()?;
    file.read_exact(&mut first).ok()?;
    let vint = first[0].leading_zeros() as u64 + 1;
    (vint <= 8).then_some(vint + 3)
}

pub fn build_index(path: &str) -> Result<VideoIndex, String> {
    // Stream facts and the decoder configuration record.
    let mut cmd = ffmpeg::ffprobe();
    cmd.args(["-v", "error", "-select_streams", "v:0", "-show_data", "-show_entries"])
        .arg("stream=codec_name,width,height,time_base,extradata:stream_side_data=rotation:format=format_name")
        .args(["-of", "json"])
        .arg(path);
    let out = ffmpeg::run(cmd)?;
    let info: serde_json::Value = serde_json::from_slice(&out.stdout).map_err(|e| e.to_string())?;
    let stream = info["streams"].get(0).ok_or("no video stream")?;
    let codec = stream["codec_name"].as_str().unwrap_or("").to_string();
    let width = stream["width"].as_u64().unwrap_or(0) as u32;
    let height = stream["height"].as_u64().unwrap_or(0) as u32;
    let description = parse_hexdump(stream["extradata"].as_str().unwrap_or(""));
    let format = info["format"]["format_name"].as_str().unwrap_or("");
    let rotation = stream["side_data_list"]
        .as_array()
        .and_then(|l| l.iter().find_map(|d| d["rotation"].as_i64()))
        .unwrap_or(0) as i32;
    let matroska = format.contains("matroska") || format.contains("webm");

    // Every packet, in decode order.
    let mut cmd = ffmpeg::ffprobe();
    cmd.args(["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time,size,pos,flags", "-of", "csv=p=0"])
        .arg(path);
    let out = ffmpeg::run(cmd)?;
    let text = String::from_utf8_lossy(&out.stdout);
    let mut file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut header = None;
    let mut idx = VideoIndex {
        codec_string: codec_string(&codec, &description),
        codec,
        description,
        width,
        height,
        rotation,
        pts: Vec::new(),
        offset: Vec::new(),
        size: Vec::new(),
        keyframes: Vec::new(),
    };
    for line in text.lines() {
        // pts_time,size,pos,flags
        let f: Vec<&str> = line.split(',').collect();
        if f.len() < 4 {
            continue;
        }
        let (Ok(size), Ok(pos)) = (f[1].parse::<u32>(), f[2].parse::<u64>()) else { continue };
        let pts = f[0].parse::<f64>().unwrap_or_else(|_| idx.pts.last().copied().unwrap_or(0.0));
        let offset = if matroska {
            // Same track throughout, so the header length is the same for every block.
            let h = match header {
                Some(h) => h,
                None => {
                    let h = matroska_header_len(&mut file, pos).ok_or("unreadable Matroska block")?;
                    header = Some(h);
                    h
                }
            };
            pos + h
        } else {
            pos
        };
        if f[3].starts_with('K') {
            idx.keyframes.push(idx.pts.len() as u32);
        }
        idx.pts.push(pts);
        idx.offset.push(offset);
        idx.size.push(size);
    }
    if idx.pts.is_empty() {
        return Err("no video packets".into());
    }
    Ok(idx)
}

/// Reads `len` bytes at `offset` (packets of one stretch of video).
pub fn read_span(path: &str, offset: u64, len: u64) -> Result<Vec<u8>, String> {
    let mut file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    file.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; len as usize];
    let n = file.read(&mut buf).map_err(|e| e.to_string())?;
    let mut got = n;
    // read() may return less than asked; keep going until the span or the file ends.
    while got < buf.len() {
        let n = file.read(&mut buf[got..]).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        got += n;
    }
    buf.truncate(got);
    Ok(buf)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hexdump_and_codec_strings() {
        let dump = "\n00000000: 0164 002a ffe1 001e 6764 002a acd9 4044  .d.*....gd.*..@D\n00000010: 03                                       .\n";
        let bytes = parse_hexdump(dump);
        assert_eq!(&bytes[..4], &[0x01, 0x64, 0x00, 0x2a]);
        assert_eq!(bytes.len(), 17);
        assert_eq!(codec_string("h264", &bytes).as_deref(), Some("avc1.64002a"));
    }
}

/// Frame index of a video, cached on disk next to thumbnails (rebuilt when the file changes).
#[tauri::command]
pub async fn video_index(app: tauri::AppHandle, path: String) -> Result<VideoIndex, String> {
    let dir = crate::cache::cache_dir(&app, "index")?;
    tauri::async_runtime::spawn_blocking(move || {
        // The version in the name drops indexes written before a field was added.
        let cached = dir.join(format!("{}.v2.json", crate::cache::cache_key(&path)));
        if let Ok(bytes) = std::fs::read(&cached) {
            if let Ok(idx) = serde_json::from_slice::<VideoIndex>(&bytes) {
                return Ok(idx);
            }
        }
        let idx = build_index(&path)?;
        if let Ok(json) = serde_json::to_vec(&idx) {
            let tmp = cached.with_extension("tmp");
            if std::fs::write(&tmp, json).is_ok() {
                let _ = std::fs::rename(&tmp, &cached);
            }
        }
        Ok(idx)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Raw bytes of a stretch of a file, for feeding packets to the preview decoder.
#[tauri::command]
pub async fn read_file_span(path: String, offset: u64, len: u64) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || read_span(&path, offset, len).map(tauri::ipc::Response::new))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod file_tests {
    use super::*;

    /// Set VIDEOEDIT_TEST_VIDEOS to ;-separated files to check the index against real data.
    #[test]
    fn packets_start_with_a_length_prefixed_nal() {
        let Ok(list) = std::env::var("VIDEOEDIT_TEST_VIDEOS") else { return };
        for path in list.split(';').filter(|p| !p.is_empty()) {
            let idx = build_index(path).unwrap();
            assert!(!idx.keyframes.is_empty() && idx.keyframes[0] == 0, "{path}: first packet must be a keyframe");
            for i in (0..idx.pts.len()).step_by((idx.pts.len() / 200).max(1)) {
                let data = read_span(path, idx.offset[i], idx.size[i] as u64).unwrap();
                let nal = u32::from_be_bytes([data[0], data[1], data[2], data[3]]) as usize;
                assert!(nal + 4 <= data.len(), "{path}: packet {i} length prefix {nal} exceeds {}", data.len());
                assert_eq!(data[4] & 0x80, 0, "{path}: packet {i} forbidden bit set");
            }
            println!("{path}: {} packets, {} keyframes, {}, {}x{}", idx.pts.len(), idx.keyframes.len(), idx.codec_string.clone().unwrap_or_default(), idx.width, idx.height);
        }
    }
}
