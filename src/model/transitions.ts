// Transitions between abutting clips. A transition stored on clip A blends A into
// the clip B that starts exactly where A ends, over a window centred on the cut.
// Material beyond A's out point and before B's in point (handles) fills the window;
// where a source has no handle its first/last frame is held.
import { expandLinked, findClip, findMedia, findTrack, isStill } from "./ops";
import { clipEnd, sourceSpan } from "./time";
import type { Clip, Project, Track, Transition } from "./project";

export const DEFAULT_TRANSITION: Transition = { kind: "dissolve", duration: 1 };

/** The clip starting exactly where `c` ends on the same track, if any. */
export function nextAbutting(p: Project, c: Clip): Clip | undefined {
  const end = clipEnd(c);
  return p.clips.find((o) => o.trackId === c.trackId && o.id !== c.id && Math.abs(o.start - end) < 1e-6);
}

/**
 * Clips whose transition lost its cut (the next clip was moved, trimmed away or
 * deleted) drop it, so it never comes back with some other clip later.
 * Returns the clips unchanged when nothing needed dropping.
 */
export function pruneTransitions(p: Project): Clip[] {
  const stale = p.clips.filter((c) => c.transitionOut && !nextAbutting(p, c));
  if (!stale.length) return p.clips;
  const ids = new Set(stale.map((c) => c.id));
  return p.clips.map((c) => {
    if (!ids.has(c.id)) return c;
    const { transitionOut: _, ...rest } = c;
    return rest;
  });
}

/** Effective transition window, shortened so it never exceeds either clip. */
export function transitionWindow(a: Clip, b: Clip, tr: Transition) {
  const d = Math.max(0, Math.min(tr.duration, a.out - a.in, b.out - b.in));
  const cut = clipEnd(a);
  return { from: cut - d / 2, to: cut + d / 2, duration: d, cut };
}

export type TrackLayer =
  | { kind: "clip"; clip: Clip }
  | { kind: "transition"; from: Clip; to: Clip; transition: Transition; progress: number };

/** What a track shows at time `t`: one clip, a transition between two, or nothing. */
export function trackLayerAt(p: Project, track: Track, t: number): TrackLayer | null {
  const clips = p.clips.filter((c) => c.trackId === track.id && !c.disabled);
  for (const a of clips) {
    if (!a.transitionOut) continue;
    const b = nextAbutting(p, a);
    if (!b || b.disabled) continue;
    const w = transitionWindow(a, b, a.transitionOut);
    if (w.duration > 0 && t >= w.from - 1e-9 && t < w.to - 1e-9) {
      return { kind: "transition", from: a, to: b, transition: a.transitionOut, progress: (t - w.from) / w.duration };
    }
  }
  const clip = clips.find((c) => t >= c.start - 1e-9 && t < clipEnd(c) - 1e-9);
  return clip ? { kind: "clip", clip } : null;
}

/** How much material a clip has beyond its out point and before its in point. */
export function handles(p: Project, c: Clip) {
  if (isStill(p, c)) return { head: Infinity, tail: Infinity };
  const m = findMedia(p, c.mediaId);
  return { head: c.in, tail: m ? Math.max(0, sourceSpan(c, m.duration) - c.out) : 0 };
}

/**
 * Audio clips as they should actually play: clips with an outgoing transition are
 * extended into the next clip and both sides get matching equal-power fades,
 * which add up to a constant-power crossfade.
 */
export function effectiveAudioClips(p: Project): Clip[] {
  const out = new Map<string, Clip>();
  for (const c of p.clips) out.set(c.id, c);
  for (const a of p.clips) {
    if (!a.transitionOut || a.disabled || findTrack(p, a.trackId)?.kind !== "audio") continue;
    const b = nextAbutting(p, a);
    if (!b || b.disabled) continue;
    const w = transitionWindow(a, b, a.transitionOut);
    if (w.duration <= 0) continue;
    const half = w.duration / 2;
    const ea = { ...(out.get(a.id) ?? a) };
    const eb = { ...(out.get(b.id) ?? b) };
    // Without enough handle the overlap shrinks to what the media allows.
    const tail = Math.min(half, handles(p, a).tail);
    const head = Math.min(half, handles(p, b).head);
    ea.out += tail;
    ea.fadeOut = Math.max(ea.fadeOut ?? 0, tail + half);
    eb.start -= head;
    eb.in -= head;
    eb.fadeIn = Math.max(eb.fadeIn ?? 0, head + half);
    out.set(a.id, ea);
    out.set(b.id, eb);
  }
  return [...out.values()];
}

/**
 * Sets (or with null removes) the transition after `clipId`, and on the linked
 * partner's cut too when the next clips are linked to each other as well.
 */
export function setTransition(p: Project, clipId: string, tr: Transition | null) {
  const a = findClip(p, clipId);
  if (!a) return;
  const b = nextAbutting(p, a);
  const targets = [a];
  if (b && a.linkId && b.linkId) {
    const partnersB = expandLinked(p, [b.id]);
    for (const id of expandLinked(p, [a.id])) {
      if (id === a.id) continue;
      const pa = findClip(p, id)!;
      const pb = nextAbutting(p, pa);
      if (pb && partnersB.has(pb.id)) targets.push(pa);
    }
  }
  for (const c of targets) {
    if (tr) c.transitionOut = { ...tr };
    else delete c.transitionOut;
  }
}

/** Cuts (abutting pairs) on unlocked tracks, as left-clip ids with the cut time. */
export function cuts(p: Project): { clip: Clip; time: number }[] {
  const out: { clip: Clip; time: number }[] = [];
  for (const c of p.clips) {
    if (findTrack(p, c.trackId)?.locked) continue;
    if (nextAbutting(p, c)) out.push({ clip: c, time: clipEnd(c) });
  }
  return out;
}

/** Nearest cut to `t` (optionally on one track) within `maxDistance` seconds. */
export function nearestCut(p: Project, t: number, maxDistance: number, trackId?: string) {
  let best: { clip: Clip; time: number } | null = null;
  for (const cut of cuts(p)) {
    if (trackId && cut.clip.trackId !== trackId) continue;
    const d = Math.abs(cut.time - t);
    if (d <= maxDistance && (!best || d < Math.abs(best.time - t))) best = cut;
  }
  return best;
}
