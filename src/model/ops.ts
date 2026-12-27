// Pure edit operations. Each takes a mutable draft of the project.
import { uid } from "../id";
import { clipEnd, clipSpeed, isGenerated, sourceSpan } from "./time";
import type { Clip, MediaItem, Project, Track, TrackKind } from "./project";

export const DEFAULT_IMAGE_DURATION = 5;

export function newProject(name = "Untitled Project"): Project {
  const p: Project = {
    version: 1,
    name,
    settings: { width: 1920, height: 1080, fps: 30 },
    media: [],
    tracks: [],
    clips: [],
  };
  addTrack(p, "video");
  addTrack(p, "video");
  addTrack(p, "audio");
  addTrack(p, "audio");
  return p;
}

export const tracksOf = (p: Project, kind: TrackKind) => p.tracks.filter((t) => t.kind === kind);
export const findMedia = (p: Project, id: string) => p.media.find((m) => m.id === id);
export const findTrack = (p: Project, id: string) => p.tracks.find((t) => t.id === id);
export const findClip = (p: Project, id: string) => p.clips.find((c) => c.id === id);

/** Longest the source allows; still images can be stretched indefinitely. */
export const maxSourceOut = (m: MediaItem | undefined) =>
  !m || m.kind === "image" ? Infinity : m.duration;

/** Stills and titles have no source limits: they can be stretched freely. */
export const isStill = (p: Project, c: Clip): boolean => isGenerated(c) || findMedia(p, c.mediaId)?.kind === "image";

export const projectDuration = (p: Project) => p.clips.reduce((d, c) => Math.max(d, clipEnd(c)), 0);

export function addTrack(p: Project, kind: TrackKind): Track {
  const n = tracksOf(p, kind).length + 1;
  const track: Track = {
    id: uid(),
    kind,
    name: `${kind === "video" ? "V" : "A"}${n}`,
    muted: false,
    locked: false,
    hidden: false,
    volume: 1,
  };
  p.tracks.push(track);
  return track;
}

export function removeTrack(p: Project, trackId: string) {
  const track = findTrack(p, trackId);
  if (!track || tracksOf(p, track.kind).length <= 1) return;
  p.clips = p.clips.filter((c) => c.trackId !== trackId);
  p.tracks = p.tracks.filter((t) => t.id !== trackId);
  tracksOf(p, track.kind).forEach((t, i) => {
    if (/^[VA]\d+$/.test(t.name)) t.name = `${track.kind === "video" ? "V" : "A"}${i + 1}`;
  });
}

/** Clips sharing a link group with any of `ids`, plus the ids themselves. */
export function expandLinked(p: Project, ids: Iterable<string>): Set<string> {
  const out = new Set(ids);
  const links = new Set(p.clips.filter((c) => out.has(c.id) && c.linkId).map((c) => c.linkId));
  for (const c of p.clips) if (c.linkId && links.has(c.linkId)) out.add(c.id);
  return out;
}

/**
 * Overwrite edit: clears [from, to) on a track, trimming or splitting clips that
 * overlap it. Clips in `keep` are left untouched.
 */
export function clearRange(p: Project, trackId: string, from: number, to: number, keep: Set<string>) {
  const added: Clip[] = [];
  p.clips = p.clips.filter((c) => {
    if (c.trackId !== trackId || keep.has(c.id)) return true;
    const s = c.start;
    const e = clipEnd(c);
    if (e <= from + 1e-9 || s >= to - 1e-9) return true;
    if (s >= from && e <= to) return false;
    if (s < from && e > to) {
      added.push({ ...structuredClone(c), id: uid(), linkId: undefined, start: to, in: c.in + (to - s) });
      c.out = c.in + (from - s);
      // The transition stays at the original end, on the right-hand part.
      delete c.transitionOut;
    } else if (s < from) {
      c.out -= e - from;
      // Its cut is gone: the new material is not what the transition was for.
      delete c.transitionOut;
    } else {
      c.in += to - s;
      c.start = to;
    }
    return true;
  });
  p.clips.push(...added);
}

/**
 * How placed clips treat what they land on: `overwrite` trims it away; `push` ("Rozsuwaj")
 * moves it aside just far enough; `insert` moves everything after the
 * insertion point on the involved tracks by the full length of what was placed.
 */
export type PlaceMode = "overwrite" | "push" | "insert";

/**
 * Makes room for the clips `ids`, already placed (modes `push` and `insert`).
 * A clip that a placed clip starts inside is split there (with its linked partners).
 * `push`: its second part and whatever it would run into on that track moves right just
 * far enough, so clips joined end to end move together and gaps absorb the push.
 * `insert`: everything from the insertion point on moves by the placed length.
 * Linked clips on other tracks move with their partners, and tracks marked `sync`
 * ("move together") are split at the insertion point and shifted by the same amount.
 */
export function makeRoom(p: Project, ids: Set<string>, mode: "push" | "insert" = "push") {
  const placed = p.clips.filter((c) => ids.has(c.id));
  if (!placed.length) return;
  const isLocked = (trackId: string) => !!findTrack(p, trackId)?.locked;
  for (const c of placed) {
    const cut = p.clips.find((x) => !ids.has(x.id) && x.trackId === c.trackId && x.start < c.start - 1e-6 && clipEnd(x) > c.start + 1e-6);
    if (cut) splitClips(p, c.start, expandLinked(p, [cut.id]));
  }
  const at = Math.min(...placed.map((c) => c.start));
  const targets = new Set(placed.map((c) => c.trackId));
  // How far the material at the insertion point moves.
  let push = 0;
  if (mode === "insert") push = Math.max(...placed.map(clipEnd)) - at;
  else {
    for (const c of placed) {
      const next = Math.min(Infinity, ...p.clips.filter((x) => !ids.has(x.id) && x.trackId === c.trackId && x.start >= c.start - 1e-6).map((x) => x.start));
      push = Math.max(push, clipEnd(c) - next);
    }
  }
  const shift = new Map<string, number>();
  const seeded = p.tracks.filter((t) => !t.locked && (t.sync || (mode === "insert" && targets.has(t.id))));
  if (push > 1e-9 && seeded.length) {
    const seededIds = new Set(seeded.map((t) => t.id));
    const crossing = p.clips.filter((x) => seededIds.has(x.trackId) && !ids.has(x.id) && x.start < at - 1e-6 && clipEnd(x) > at + 1e-6);
    if (crossing.length) splitClips(p, at, expandLinked(p, crossing.map((x) => x.id)));
    for (const x of p.clips) if (seededIds.has(x.trackId) && !ids.has(x.id) && x.start >= at - 1e-6) shift.set(x.id, push);
  }
  const pos = (c: Clip) => c.start + (shift.get(c.id) ?? 0);
  for (let pass = 0; pass < 100; pass++) {
    let changed = false;
    // On each track, a clip that runs into the one before it is pushed to its end.
    for (const track of p.tracks) {
      if (track.locked) continue;
      const lane = p.clips
        .filter((c) => c.trackId === track.id)
        .sort((a, b) => pos(a) - pos(b) || Number(ids.has(b.id)) - Number(ids.has(a.id)));
      let end = -Infinity;
      for (const c of lane) {
        if (pos(c) < end - 1e-6 && !ids.has(c.id)) {
          shift.set(c.id, end - c.start);
          changed = true;
        }
        end = Math.max(end, pos(c) + (c.out - c.in));
      }
    }
    // Linked clips keep together: the group moves as far as its furthest-pushed member.
    const groups = new Map<string, number>();
    for (const c of p.clips) if (c.linkId && shift.has(c.id)) groups.set(c.linkId, Math.max(groups.get(c.linkId) ?? 0, shift.get(c.id)!));
    for (const c of p.clips) {
      const g = c.linkId ? groups.get(c.linkId) : undefined;
      if (g !== undefined && !ids.has(c.id) && !isLocked(c.trackId) && (shift.get(c.id) ?? 0) < g - 1e-9) {
        shift.set(c.id, g);
        changed = true;
      }
    }
    if (!changed) break;
  }
  for (const c of p.clips) c.start += shift.get(c.id) ?? 0;
}

function makeClip(media: MediaItem, trackId: string, start: number, linkId: string | undefined, fit: "fit" | "fill"): Clip {
  return {
    id: uid(),
    mediaId: media.id,
    trackId,
    start,
    in: 0,
    out: media.kind === "image" ? DEFAULT_IMAGE_DURATION : media.duration,
    linkId,
    name: media.name,
    transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, ...(fit === "fill" ? { fit } : {}) },
    volume: 1,
  };
}

/** Track a media item should land on when dropped onto `trackId`, if compatible. */
export function compatibleTrack(p: Project, media: MediaItem, trackId: string): Track | undefined {
  const track = findTrack(p, trackId);
  if (!track || track.locked) return undefined;
  return (track.kind === "audio") === (media.kind === "audio") ? track : undefined;
}

/**
 * Places media on a track (see PlaceMode for what happens to what is there). Video with
 * sound also gets a linked audio clip on the matching audio track (created if needed),
 * or on `audioTrackId`. Returns the new clip ids.
 */
export function insertMedia(p: Project, media: MediaItem, trackId: string, start: number, mode: PlaceMode = "overwrite", audioTrackId?: string): string[] {
  const track = compatibleTrack(p, media, trackId);
  if (!track) return [];

  let audioTrack: Track | undefined;
  if (media.kind === "video" && media.hasAudio) {
    audioTrack = audioTrackId ? findTrack(p, audioTrackId) : undefined;
    if (!audioTrack) {
      const index = tracksOf(p, "video").indexOf(track);
      while (tracksOf(p, "audio").length <= index) addTrack(p, "audio");
      audioTrack = tracksOf(p, "audio")[index];
    }
    if (audioTrack.locked) audioTrack = undefined;
  }

  const linkId = audioTrack ? uid() : undefined;
  const fit = p.settings.defaultFit ?? "fit";
  const main = makeClip(media, trackId, Math.max(0, start), linkId, fit);
  const ripple = mode !== "overwrite";
  if (!ripple) clearRange(p, trackId, main.start, clipEnd(main), new Set());
  p.clips.push(main);
  const ids = [main.id];

  if (audioTrack) {
    const audio = makeClip(media, audioTrack.id, main.start, linkId, fit);
    if (!ripple) clearRange(p, audioTrack.id, audio.start, clipEnd(audio), new Set());
    p.clips.push(audio);
    ids.push(audio.id);
  }
  if (mode !== "overwrite") makeRoom(p, new Set(ids), mode);
  return ids;
}

/**
 * Puts other media into a clip, keeping its place, length (as far as the media allows)
 * and look. Its linked sound takes the new media's sound, or goes when there is none.
 */
export function replaceClipMedia(p: Project, clipId: string, media: MediaItem) {
  const c = findClip(p, clipId);
  if (!c) return;
  const len = c.out - c.in;
  const refill = (x: Clip) => {
    // Keyframes are on source time: they stay where they were within the clip.
    for (const kfs of Object.values(x.keyframes ?? {})) for (const k of kfs) k.t -= x.in;
    x.mediaId = media.id;
    x.name = media.name;
    x.in = 0;
    x.out = media.kind === "image" ? len : Math.min(len, sourceSpan(x, media.duration));
  };
  const partners = c.linkId ? p.clips.filter((x) => x.id !== c.id && x.linkId === c.linkId) : [];
  refill(c);
  for (const x of partners) {
    if (findTrack(p, x.trackId)?.kind !== "audio") continue;
    if (media.kind === "video" && media.hasAudio) refill(x);
    else p.clips = p.clips.filter((y) => y.id !== x.id);
  }
  if (c.linkId && !p.clips.some((x) => x.id !== c.id && x.linkId === c.linkId)) c.linkId = undefined;
}

/** Speed limits: 10 % (slow motion) to 1000 %. */
export const MIN_SPEED = 0.1;
export const MAX_SPEED = 10;

/**
 * Changes the speed of clips (with their linked partners). They keep showing the same
 * part of the footage, so they get longer or shorter on the timeline, and what follows
 * on their tracks moves along (ripple). Keyframes and fades stay on the same moments of
 * the footage. Titles and stills have no speed.
 */
export function setClipSpeed(p: Project, ids: Iterable<string>, speed: number) {
  speed = Math.min(MAX_SPEED, Math.max(MIN_SPEED, speed));
  const all = expandLinked(p, ids);
  const targets = p.clips
    .filter((c) => all.has(c.id) && !isStill(p, c) && !findTrack(p, c.trackId)?.locked)
    .sort((a, b) => a.start - b.start);
  for (const c of targets) {
    const k = clipSpeed(c) / speed;
    if (Math.abs(k - 1) < 1e-9) continue;
    const oldEnd = clipEnd(c);
    c.in *= k;
    c.out *= k;
    for (const kfs of Object.values(c.keyframes ?? {})) for (const kf of kfs) kf.t *= k;
    for (const e of c.effects ?? []) e.at *= k;
    if (c.fadeIn) c.fadeIn *= k;
    if (c.fadeOut) c.fadeOut *= k;
    c.speed = Math.abs(speed - 1) < 1e-9 ? undefined : speed;
    const delta = clipEnd(c) - oldEnd;
    for (const f of p.clips) if (f.id !== c.id && f.trackId === c.trackId && f.start >= oldEnd - 1e-6) f.start += delta;
  }
}

/** Length a new clip of this media gets. */
export const defaultClipLength = (m: MediaItem) => (m.kind === "image" ? DEFAULT_IMAGE_DURATION : m.duration);

export interface ClipPlacement {
  start: number;
  trackId: string;
}

/**
 * Moves clips relative to their original placement. `trackShift` moves clips on
 * `shiftKind` tracks up/down that many lanes; other clips keep their track.
 */
export function moveClips(
  p: Project,
  originals: Map<string, ClipPlacement>,
  delta: number,
  trackShift: number,
  shiftKind: TrackKind,
) {
  const minStart = Math.min(...[...originals.values()].map((o) => o.start));
  delta = Math.max(delta, -minStart);

  const lanes = tracksOf(p, shiftKind);
  const laneOf = (trackId: string) => lanes.findIndex((t) => t.id === trackId);
  const indices = [...originals.values()].map((o) => laneOf(o.trackId)).filter((i) => i >= 0);
  if (indices.length) {
    trackShift = Math.max(trackShift, -Math.min(...indices));
    trackShift = Math.min(trackShift, lanes.length - 1 - Math.max(...indices));
  } else {
    trackShift = 0;
  }

  for (const [id, o] of originals) {
    const c = findClip(p, id);
    if (!c) continue;
    c.start = o.start + delta;
    const i = laneOf(o.trackId);
    c.trackId = i >= 0 && trackShift ? lanes[i + trackShift].id : o.trackId;
  }
}

/** After a move, moved clips overwrite whatever they landed on, or with `ripple` push it aside. */
export function settleClips(p: Project, ids: Set<string>, ripple = false) {
  if (ripple) return makeRoom(p, ids, "push");
  for (const id of ids) {
    const c = findClip(p, id);
    if (c) clearRange(p, c.trackId, c.start, clipEnd(c), ids);
  }
}

export interface TrimOrigin {
  start: number;
  in: number;
  out: number;
}

/**
 * Trims one edge of clips (a clip and its linked partners) by `delta` seconds
 * relative to their original values, clamped to source limits and neighbours.
 */
export function trimClips(
  p: Project,
  originals: Map<string, TrimOrigin>,
  edge: "left" | "right",
  delta: number,
  minDuration: number,
) {
  let lo = -Infinity;
  let hi = Infinity;
  for (const [id, o] of originals) {
    const c = findClip(p, id);
    if (!c) continue;
    const media = findMedia(p, c.mediaId);
    const neighbours = p.clips.filter((n) => n.trackId === c.trackId && !originals.has(n.id));
    const len = o.out - o.in;
    const origEnd = o.start + len;
    if (edge === "left") {
      const prevEnd = Math.max(0, ...neighbours.map(clipEnd).filter((e) => e <= o.start + 1e-9));
      lo = Math.max(lo, prevEnd - o.start);
      // Stills have no source limit; footage cannot reach before its first frame.
      if (!isStill(p, c)) lo = Math.max(lo, -o.in);
      hi = Math.min(hi, len - minDuration);
    } else {
      const nextStart = Math.min(
        Infinity,
        ...neighbours.map((n) => n.start).filter((s) => s >= origEnd - 1e-9),
      );
      lo = Math.max(lo, minDuration - len);
      hi = Math.min(hi, sourceSpan(c, maxSourceOut(media)) - o.out, nextStart - origEnd);
    }
  }
  if (lo > hi) return;
  const d = Math.min(Math.max(delta, lo), hi);
  for (const [id, o] of originals) {
    const c = findClip(p, id);
    if (!c) continue;
    if (edge === "right") {
      c.out = o.out + d;
    } else if (isStill(p, c)) {
      c.start = o.start + d;
      c.in = o.in;
      c.out = o.out - d;
    } else {
      c.start = o.start + d;
      c.in = o.in + d;
    }
  }
}

/**
 * Clips that a ripple edit of `ids` shifts: everything starting at or after each
 * edited clip's end on its track. Returns their original start times.
 */
export function rippleFollowers(p: Project, ids: Set<string>): Map<string, number> {
  const followers = new Map<string, number>();
  for (const id of ids) {
    const c = findClip(p, id);
    if (!c) continue;
    const end = clipEnd(c);
    for (const f of p.clips) {
      if (f.trackId === c.trackId && !ids.has(f.id) && f.start >= end - 1e-9) followers.set(f.id, f.start);
    }
  }
  return followers;
}

/**
 * Ripple trim: changes one edge's source point and shifts the following clips so
 * no gap opens or overlap forms. Trimming the head keeps the clip's start in place.
 */
export function rippleTrim(
  p: Project,
  originals: Map<string, TrimOrigin>,
  edge: "left" | "right",
  delta: number,
  minDuration: number,
  followers: Map<string, number>,
) {
  let lo = -Infinity;
  let hi = Infinity;
  for (const [id, o] of originals) {
    const c = findClip(p, id);
    if (!c) continue;
    const media = findMedia(p, c.mediaId);
    const len = o.out - o.in;
    if (edge === "right") {
      lo = Math.max(lo, minDuration - len);
      hi = Math.min(hi, sourceSpan(c, maxSourceOut(media)) - o.out);
    } else {
      hi = Math.min(hi, len - minDuration);
      if (!isStill(p, c)) lo = Math.max(lo, -o.in);
    }
  }
  if (lo > hi) return;
  const d = Math.min(Math.max(delta, lo), hi);
  for (const [id, o] of originals) {
    const c = findClip(p, id);
    if (!c) continue;
    c.start = o.start;
    if (edge === "right") c.out = o.out + d;
    else if (isStill(p, c)) {
      c.in = o.in;
      c.out = o.out - d;
    } else {
      c.in = o.in + d;
      c.out = o.out;
    }
  }
  const shift = edge === "right" ? d : -d;
  for (const [id, start] of followers) {
    const c = findClip(p, id);
    if (c) c.start = start + shift;
  }
}

export interface RollPair {
  left: string;
  right: string;
}

/**
 * Pairs of abutting clips at the edit point on `edge` of `clipId`, including the
 * same cut on linked tracks. Null when nothing touches that edge.
 */
export function findRollPairs(p: Project, clipId: string, edge: "left" | "right"): RollPair[] | null {
  const pairs: RollPair[] = [];
  for (const id of expandLinked(p, [clipId])) {
    const c = findClip(p, id)!;
    const cut = edge === "right" ? clipEnd(c) : c.start;
    const other = p.clips.find(
      (o) =>
        o.trackId === c.trackId &&
        o.id !== c.id &&
        Math.abs((edge === "right" ? o.start : clipEnd(o)) - cut) < 1e-6,
    );
    if (other) pairs.push(edge === "right" ? { left: c.id, right: other.id } : { left: other.id, right: c.id });
    else if (id === clipId) return null;
  }
  return pairs;
}

/** Roll edit: moves a cut point, lengthening one side as the other shortens. */
export function rollEdit(p: Project, pairs: RollPair[], originals: Map<string, TrimOrigin>, delta: number, minDuration: number) {
  let lo = -Infinity;
  let hi = Infinity;
  for (const { left, right } of pairs) {
    const l = originals.get(left);
    const r = originals.get(right);
    const lc = findClip(p, left);
    const lm = findMedia(p, lc?.mediaId ?? "");
    if (!l || !r || !lc) continue;
    lo = Math.max(lo, minDuration - (l.out - l.in));
    hi = Math.min(hi, sourceSpan(lc, maxSourceOut(lm)) - l.out, r.out - r.in - minDuration);
    if (!isStill(p, findClip(p, right)!)) lo = Math.max(lo, -r.in);
  }
  if (lo > hi) return;
  const d = Math.min(Math.max(delta, lo), hi);
  for (const { left, right } of pairs) {
    const l = findClip(p, left);
    const r = findClip(p, right);
    const lo_ = originals.get(left);
    const ro = originals.get(right);
    if (!l || !r || !lo_ || !ro) continue;
    l.out = lo_.out + d;
    r.start = ro.start + d;
    if (isStill(p, r)) {
      r.in = ro.in;
      r.out = ro.out - d;
    } else {
      r.in = ro.in + d;
      r.out = ro.out;
    }
  }
}

/** Slip: shows a different part of the source without moving or resizing the clip. */
export function slipClips(p: Project, originals: Map<string, TrimOrigin>, delta: number) {
  let lo = -Infinity;
  let hi = Infinity;
  for (const [id, o] of originals) {
    const clip = findClip(p, id);
    const media = findMedia(p, clip?.mediaId ?? "");
    if (!clip || !media || media.kind === "image") continue;
    lo = Math.max(lo, -o.in);
    hi = Math.min(hi, sourceSpan(clip, media.duration) - o.out);
  }
  if (lo > hi) return;
  const d = Math.min(Math.max(delta, lo), hi);
  for (const [id, o] of originals) {
    const c = findClip(p, id);
    if (!c || isStill(p, c)) continue;
    c.in = o.in + d;
    c.out = o.out + d;
  }
}

/** Gap on a track around `time`, or null when `time` is on a clip or after the last one. */
export function gapAt(p: Project, trackId: string, time: number): { from: number; to: number } | null {
  const clips = p.clips.filter((c) => c.trackId === trackId);
  if (clips.some((c) => c.start <= time && clipEnd(c) > time)) return null;
  const from = Math.max(0, ...clips.map(clipEnd).filter((e) => e <= time + 1e-9));
  const nexts = clips.map((c) => c.start).filter((s) => s > time);
  if (!nexts.length) return null;
  return { from, to: Math.min(...nexts) };
}

/** Removes the gap around `time` by pulling later clips on the track left. */
export function closeGap(p: Project, trackId: string, time: number): boolean {
  const gap = gapAt(p, trackId, time);
  if (!gap) return false;
  const len = gap.to - gap.from;
  for (const c of p.clips) if (c.trackId === trackId && c.start >= gap.to - 1e-9) c.start -= len;
  return true;
}

/**
 * Pastes copies of `clips` so the earliest starts at `at`, keeping their tracks and
 * relative timing. Copies overwrite what they land on (or push it aside, `ripple`). Returns the new ids.
 */
export function pasteClips(p: Project, clips: Clip[], at: number, ripple = false): string[] {
  const usable = clips.filter((c) => {
    const t = findTrack(p, c.trackId);
    return t && !t.locked && (isGenerated(c) || findMedia(p, c.mediaId));
  });
  if (!usable.length) return [];
  const minStart = Math.min(...usable.map((c) => c.start));
  const links = new Map<string, string>();
  const ids = new Set<string>();
  for (const c of usable) {
    let linkId: string | undefined;
    if (c.linkId) {
      if (!links.has(c.linkId)) links.set(c.linkId, uid());
      linkId = links.get(c.linkId);
    }
    const copy: Clip = { ...structuredClone(c), id: uid(), linkId, start: Math.max(0, at + c.start - minStart) };
    p.clips.push(copy);
    ids.add(copy.id);
  }
  settleClips(p, ids, ripple);
  return [...ids];
}

/** Groups clips so they edit together, or separates them. */
export function setLinked(p: Project, ids: Set<string>, linked: boolean) {
  const linkId = uid();
  for (const c of p.clips) {
    if (!ids.has(c.id)) continue;
    c.linkId = linked ? linkId : undefined;
  }
}

/** Splits clips under time `t`. With no ids, splits every clip on unlocked tracks. */
export function splitClips(p: Project, t: number, ids?: Set<string>): string[] {
  const targets = p.clips.filter((c) => {
    if (ids && ids.size && !ids.has(c.id)) return false;
    if (findTrack(p, c.trackId)?.locked) return false;
    return c.start < t - 1e-6 && clipEnd(c) > t + 1e-6;
  });
  const newLinks = new Map<string, string>();
  const created: string[] = [];
  for (const c of targets) {
    let linkId: string | undefined;
    if (c.linkId) {
      if (!newLinks.has(c.linkId)) newLinks.set(c.linkId, uid());
      linkId = newLinks.get(c.linkId);
    }
    const right: Clip = { ...structuredClone(c), id: uid(), linkId, start: t, in: c.in + (t - c.start) };
    c.out = c.in + (t - c.start);
    // The outgoing transition belongs to the original end, now on the right part.
    delete c.transitionOut;
    p.clips.push(right);
    created.push(right.id);
  }
  return created;
}

/** Deletes clips (with linked partners). Ripple closes the gaps they leave. */
export function deleteClips(p: Project, ids: Set<string>, ripple: boolean) {
  const all = expandLinked(p, ids);
  const removed = p.clips.filter((c) => all.has(c.id) && !findTrack(p, c.trackId)?.locked);
  const removedIds = new Set(removed.map((c) => c.id));
  p.clips = p.clips.filter((c) => !removedIds.has(c.id));
  if (!ripple) return;
  for (const r of [...removed].sort((a, b) => b.start - a.start)) {
    const len = clipEnd(r) - r.start;
    for (const c of p.clips) {
      if (c.trackId === r.trackId && c.start >= clipEnd(r) - 1e-9) c.start -= len;
    }
  }
}

/** Candidate times for magnetic snapping. */
export function snapPoints(p: Project, exclude: Set<string>, playhead: number): number[] {
  const pts = [0, playhead];
  if (p.markIn !== undefined) pts.push(p.markIn);
  if (p.markOut !== undefined) pts.push(p.markOut);
  for (const c of p.clips) {
    if (exclude.has(c.id)) continue;
    pts.push(c.start, clipEnd(c));
  }
  return pts;
}

/** Returns the snapped value, or null when nothing is within `threshold`. */
export function nearestSnap(t: number, points: number[], threshold: number): number | null {
  let best: number | null = null;
  let bestDist = threshold;
  for (const pt of points) {
    const d = Math.abs(pt - t);
    if (d <= bestDist) {
      best = pt;
      bestDist = d;
    }
  }
  return best;
}

/** Range between the in and out marks (either may be open-ended), or null when unset. */
export function markedRange(p: Project): { from: number; to: number } | null {
  if (p.markIn === undefined && p.markOut === undefined) return null;
  const from = p.markIn ?? 0;
  const to = p.markOut ?? projectDuration(p);
  return to > from ? { from, to } : null;
}
