// Frame indexes for frame-accurate preview decoding (WebCodecs). The backend
// lists every packet of a video once; packets are then read straight from the
// original file and decoded on the GPU. The video_index and read_file_span commands are in this
// package's Rust half (rust/src/video_index.rs).
import { invoke } from "@tauri-apps/api/core";

export interface VideoIndex {
  codec: string;
  /** WebCodecs codec string, e.g. "avc1.64002a". */
  codecString: string | null;
  /** Decoder configuration record (avcC / hvcC). */
  description: number[];
  width: number;
  height: number;
  /** Display rotation from the file's metadata (phones, degrees counter-clockwise); the compositor applies it. */
  rotation: number;
  /** Packets in decode order; presentation times in seconds. */
  pts: number[];
  offset: number[];
  size: number[];
  /** Indices of keyframes, ascending. */
  keyframes: number[];
}

const indexes = new Map<string, Promise<VideoIndex | null>>();

/** The frame index of a file (built once per file version by the backend). */
export function videoIndex(path: string): Promise<VideoIndex | null> {
  let p = indexes.get(path);
  if (!p) {
    p = invoke<VideoIndex>("video_index", { path }).catch(() => null);
    indexes.set(path, p);
  }
  return p;
}

export function decoderConfig(idx: VideoIndex): VideoDecoderConfig | null {
  if (!idx.codecString) return null;
  return {
    codec: idx.codecString,
    description: new Uint8Array(idx.description),
    codedWidth: idx.width,
    codedHeight: idx.height,
    hardwareAcceleration: "prefer-hardware",
    optimizeForLatency: true,
  };
}

const support = new Map<string, Promise<boolean>>();

/** Whether this WebView can decode the file with WebCodecs (otherwise the <video> path is used). */
export function canDecode(path: string): Promise<boolean> {
  let p = support.get(path);
  if (!p) {
    p = (async () => {
      if (typeof VideoDecoder === "undefined") return false;
      const idx = await videoIndex(path);
      const config = idx && decoderConfig(idx);
      if (!config) return false;
      try {
        return (await VideoDecoder.isConfigSupported(config)).supported === true;
      } catch {
        return false;
      }
    })();
    support.set(path, p);
  }
  return p;
}

/** Index of the last keyframe at or before packet `i`. */
export function keyframeBefore(idx: VideoIndex, i: number): number {
  let lo = 0;
  let hi = idx.keyframes.length - 1;
  let best = idx.keyframes[0] ?? 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (idx.keyframes[mid] <= i) {
      best = idx.keyframes[mid];
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return best;
}

/** Reads packets [from, to) in one span of the file; returns each packet's bytes. */
export async function readPackets(path: string, idx: VideoIndex, from: number, to: number): Promise<Uint8Array[]> {
  let start = Infinity;
  let end = 0;
  for (let i = from; i < to; i++) {
    start = Math.min(start, idx.offset[i]);
    end = Math.max(end, idx.offset[i] + idx.size[i]);
  }
  if (start >= end) return [];
  const span = new Uint8Array(await invoke<ArrayBuffer>("read_file_span", { path, offset: start, len: end - start }));
  const out: Uint8Array[] = [];
  for (let i = from; i < to; i++) out.push(span.subarray(idx.offset[i] - start, idx.offset[i] - start + idx.size[i]));
  return out;
}
