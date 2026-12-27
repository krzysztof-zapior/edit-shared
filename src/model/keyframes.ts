// Keyframed values: a list of { t, value, ease } sorted by time.
import { ease } from "./easing";
import type { Easing } from "./types";

export interface Keyframe {
  /** Seconds from the item's start, so keyframes move with the item on the timeline. */
  t: number;
  v: number;
  /** Interpolation from this keyframe to the next. */
  ease: Easing;
}

export const lerp = (a: number, b: number, u: number) => a + (b - a) * u;

export function evalKeyframes(kfs: Keyframe[], s: number): number {
  if (s <= kfs[0].t) return kfs[0].v;
  for (let i = 0; i < kfs.length - 1; i++) {
    const a = kfs[i];
    const b = kfs[i + 1];
    if (s < b.t) return lerp(a.v, b.v, ease(a.ease, (s - a.t) / (b.t - a.t)));
  }
  return kfs[kfs.length - 1].v;
}

export function insertKeyframe(kfs: Keyframe[], k: Keyframe) {
  const at = kfs.findIndex((x) => x.t > k.t);
  if (at < 0) kfs.push(k);
  else kfs.splice(at, 0, k);
}
