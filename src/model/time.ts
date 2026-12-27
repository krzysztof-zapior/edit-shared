import type { Clip } from "./project";

export const clipDuration = (c: Clip) => c.out - c.in;
/** Titles and shapes: clips drawn by the app, with no media file. */
export const isGenerated = (c: Clip) => !!(c.text || c.shape);
/** Playback speed of a clip (1 = normal). */
export const clipSpeed = (c: Clip) => c.speed ?? 1;
/** Source-file seconds at clip time `x` (an `in`/`out` point, or `in + (t - start)`). */
export const toSource = (c: Clip, x: number) => x * clipSpeed(c);
/** Length of a media file in a clip's own time (its `out` can go up to this). */
export const sourceSpan = (c: Clip, duration: number) => duration / clipSpeed(c);
export const clipEnd = (c: Clip) => c.start + c.out - c.in;

/** Snaps a time to the nearest frame boundary. */
export function frameRound(t: number, fps: number) {
  return Math.round(t * fps) / fps;
}

/** NTSC rates need an exact rational for FFmpeg. */
export function fpsRational(fps: number): [number, number] {
  for (const base of [24, 30, 60]) {
    if (Math.abs(fps - (base * 1000) / 1001) < 0.01) return [base * 1000, 1001];
  }
  return [Math.round(fps), 1];
}

/** HH:MM:SS:FF timecode. */
export function timecode(t: number, fps: number) {
  const base = Math.round(fps);
  const total = Math.max(0, Math.round(t * fps));
  const f = total % base;
  const s = Math.floor(total / base);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}:${pad(f)}`;
}

/** Compact ruler label: 0:05, 1:30, 1:02:00. */
export function shortTime(t: number) {
  const s = Math.round(t);
  const pad = (n: number) => String(n).padStart(2, "0");
  if (s >= 3600) return `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
  return `${Math.floor(s / 60)}:${pad(s % 60)}`;
}

export function formatDuration(t: number) {
  if (!isFinite(t) || t <= 0) return "—";
  const s = Math.round(t);
  const pad = (n: number) => String(n).padStart(2, "0");
  return s >= 3600
    ? `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`
    : `${Math.floor(s / 60)}:${pad(s % 60)}`;
}

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}
