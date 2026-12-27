// Retiming beyond a constant speed: freeze frames (a clip that holds one source frame)
// and speed ramps (the speed changing smoothly within a clip).
// A ramped clip keeps its average speed in `speed`, so its length, trims and the source
// span it covers work as for any clip; only where within that span each frame comes from changes.
import { uid } from "../id";
import { expandLinked, findMedia, findTrack, makeRoom, setClipSpeed } from "./ops";
import { clipDuration, clipSpeed, toSource } from "./time";
import type { Clip, Project, RampKind, SpeedRamp } from "./project";

export const RAMP_KINDS: RampKind[] = ["speedUp", "slowDown", "slowMid", "fastMid", "velocity"];
export const DEFAULT_RAMP: Omit<SpeedRamp, "kind"> = { fast: 3, slow: 0.3 };
export const DEFAULT_FREEZE = 2;

/** The ramp's speed profile: [fraction of the clip, speed] points, joined by straight lines. */
export function rampShape(r: SpeedRamp): [number, number][] {
  const { fast: F, slow: S } = r;
  switch (r.kind) {
    case "speedUp":
      return [[0, 1], [0.25, 1], [0.75, F], [1, F]];
    case "slowDown":
      return [[0, 1], [0.25, 1], [0.75, S], [1, S]];
    case "slowMid":
      return [[0, 1], [0.3, 1], [0.42, S], [0.58, S], [0.7, 1], [1, 1]];
    case "fastMid":
      return [[0, 1], [0.3, 1], [0.42, F], [0.58, F], [0.7, 1], [1, 1]];
    case "velocity":
      // Fast – slow-motion – fast, the "velocity edit" of short videos.
      return [[0, F], [0.3, F], [0.42, S], [0.58, S], [0.7, F], [1, F]];
  }
}

/** ∫₀ˣ of a shape (x in 0…1). */
function integral(shape: [number, number][], x: number): number {
  let sum = 0;
  for (let i = 1; i < shape.length; i++) {
    const [x0, v0] = shape[i - 1];
    const [x1, v1] = shape[i];
    if (x <= x0) break;
    const xe = Math.min(x, x1);
    const ve = v0 + ((v1 - v0) * (xe - x0)) / (x1 - x0);
    sum += ((v0 + ve) / 2) * (xe - x0);
  }
  return sum;
}

/** Average speed of a ramp over the clip. */
export const rampAverage = (r: SpeedRamp) => integral(rampShape(r), 1);

/** Fastest moment of a ramped clip, relative to its average (for decoding far enough ahead). */
export const rampPeak = (r: SpeedRamp) => Math.max(...rampShape(r).map(([, v]) => v)) / rampAverage(r);

/**
 * Source seconds a clip shows at timeline time `t`: a freeze frame's one moment, a
 * ramp's integral of its speed, or the constant-speed mapping. Outside the clip (in
 * transitions) it carries on at the edge speed.
 */
export function clipSourceAt(c: Clip, t: number): number {
  if (c.hold !== undefined) return c.hold;
  const lt = t - c.start;
  if (!c.ramp) return toSource(c, c.in + lt);
  const len = clipDuration(c);
  const shape = rampShape(c.ramp);
  // Scaled so the clip covers in…out at its average `speed`.
  const k = clipSpeed(c) / rampAverage(c.ramp);
  const x = Math.min(1, Math.max(0, lt / len));
  let s = integral(shape, x) * len * k;
  if (lt < 0) s += lt * shape[0][1] * k;
  if (lt > len) s += (lt - len) * shape[shape.length - 1][1] * k;
  return toSource(c, c.in) + s;
}

/** Speed (relative to the source) a clip plays at at timeline time `t`. */
export function clipSpeedAt(c: Clip, t: number): number {
  if (c.hold !== undefined) return 0;
  if (!c.ramp) return clipSpeed(c);
  const shape = rampShape(c.ramp);
  const x = Math.min(1, Math.max(0, (t - c.start) / clipDuration(c)));
  let i = 1;
  while (i < shape.length - 1 && shape[i][0] < x) i++;
  const [x0, v0] = shape[i - 1];
  const [x1, v1] = shape[i];
  return ((v0 + ((v1 - v0) * (x - x0)) / (x1 - x0)) * clipSpeed(c)) / rampAverage(c.ramp);
}

/** True when a clip's sound can't follow its picture's timing (it is left silent). */
export const isRetimed = (c: Clip) => c.hold !== undefined || !!c.ramp;

/**
 * Puts a speed ramp on a video clip (null takes it off). The clip keeps showing the
 * same footage, so it gets longer or shorter (later clips on its track follow). Linked
 * sound can't follow a ramp: it is switched off, and on again when the ramp goes.
 */
export function setSpeedRamp(p: Project, clipId: string, ramp: SpeedRamp | null) {
  const c = p.clips.find((x) => x.id === clipId);
  if (!c || findTrack(p, c.trackId)?.locked || c.hold !== undefined) return;
  const base = c.ramp ? clipSpeed(c) / rampAverage(c.ramp) : clipSpeed(c);
  if (ramp) {
    const r = { ...ramp, fast: Math.min(10, Math.max(1, ramp.fast)), slow: Math.min(1, Math.max(0.1, ramp.slow)) };
    setClipSpeed(p, [clipId], base * rampAverage(r));
    c.ramp = r;
  } else {
    setClipSpeed(p, [clipId], base);
    delete c.ramp;
  }
  for (const id of expandLinked(p, [clipId])) {
    const a = p.clips.find((x) => x.id === id);
    if (!a || a.id === c.id || findTrack(p, a.trackId)?.kind !== "audio") continue;
    if (ramp && !a.disabled) {
      a.disabled = true;
      a.rampMuted = true;
    } else if (!ramp && a.rampMuted) {
      a.disabled = false;
      delete a.rampMuted;
    }
  }
}

/**
 * Freeze frame: the frame of video clip `clipId` at timeline time `t` held for `duration`
 * seconds, inserted there; the rest of the clip, its linked sound and what follows on
 * those tracks move later (the sound has a gap under the freeze). Returns the new clip's id.
 */
export function insertFreeze(p: Project, clipId: string, t: number, duration = DEFAULT_FREEZE): string | null {
  const c = p.clips.find((x) => x.id === clipId);
  const media = c && findMedia(p, c.mediaId);
  if (!c || !media || media.kind !== "video" || findTrack(p, c.trackId)?.locked) return null;
  if (t < c.start - 1e-6 || t > c.start + clipDuration(c) + 1e-6) return null;
  const freeze: Clip = {
    ...structuredClone(c),
    id: uid(),
    linkId: undefined,
    start: t,
    in: 0,
    out: duration,
    hold: Math.min(Math.max(0, clipSourceAt(c, t)), Math.max(0, media.duration - 0.001)),
    name: `${c.name} ❄`,
  };
  // A still picture: no motion, fades or transitions of its own.
  for (const k of ["speed", "ramp", "keyframes", "fadeIn", "fadeOut", "transitionOut", "intro", "outro", "kenBurns", "notes"] as const) delete freeze[k];
  p.clips.push(freeze);
  makeRoom(p, new Set([freeze.id]), "insert");
  return freeze.id;
}
