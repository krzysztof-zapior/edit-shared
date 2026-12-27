// Clip effects for short videos: moments (punch-in zoom, camera shake, flash) that start
// where they were dropped on the clip, and looks over the whole clip (vignette, grain,
// blur). Pure maths here; the compositor draws them, the same for preview and render.
import { uid } from "../id";
import { ease } from "./animation";
import { clipDuration } from "./time";
import type { Clip, ClipEffect, EffectKind, Project } from "./project";

export const EFFECT_KINDS: EffectKind[] = ["punch", "shake", "flash", "vignette", "grain", "blur"];

/** Effects that happen at a moment of the clip (the rest last the whole clip). */
export const isMoment = (k: EffectKind) => k === "punch" || k === "shake" || k === "flash";

const DEFAULTS: Record<EffectKind, { amount: number; duration: number }> = {
  punch: { amount: 0.3, duration: 0.15 },
  shake: { amount: 0.4, duration: 0.5 },
  flash: { amount: 0.8, duration: 0.35 },
  vignette: { amount: 0.5, duration: 0 },
  grain: { amount: 0.35, duration: 0 },
  blur: { amount: 0.3, duration: 0 },
};

/** A new effect starting at clip time `at` (moments; looks ignore it). */
export function newEffect(kind: EffectKind, at: number): ClipEffect {
  return { id: uid(), kind, at, ...DEFAULTS[kind] };
}

/**
 * Adds an effect to a clip at timeline time `t` (a moment starts there, within the
 * clip). A look the clip already has is not added twice. Returns the effect's id.
 */
export function addEffect(p: Project, clipId: string, kind: EffectKind, t: number): string | null {
  const c = p.clips.find((x) => x.id === clipId);
  if (!c) return null;
  if (!isMoment(kind) && c.effects?.some((e) => e.kind === kind)) return null;
  const local = Math.min(Math.max(0, t - c.start), Math.max(0, clipDuration(c) - 0.05));
  const e = newEffect(kind, c.in + local);
  c.effects = [...(c.effects ?? []), e];
  return e.id;
}

/** Progress 0…1 through a moment effect at timeline time `t`, or null before it starts. */
function progress(c: Clip, e: ClipEffect, t: number): number | null {
  const lt = c.in + (t - c.start) - e.at;
  if (lt < 0) return null;
  return Math.min(1, lt / Math.max(0.01, e.duration));
}

/** Smooth pseudo-random wobble in -1…1, the same for the same time (preview = render). */
const wobble = (t: number, seed: number) => (Math.sin(t * 37.1 + seed) + 0.6 * Math.sin(t * 61.7 + seed * 2.3) + 0.3 * Math.sin(t * 97.3 + seed * 4.1)) / 1.9;

export interface EffectMotion {
  /** Multiplies the clip's scale. */
  scale: number;
  /** Offsets in project pixels and degrees. */
  x: number;
  y: number;
  rotation: number;
}

/** What punch-ins and shakes add to a clip's transform at timeline time `t`. */
export function effectMotion(c: Clip, t: number, frameWidth: number): EffectMotion {
  const m: EffectMotion = { scale: 1, x: 0, y: 0, rotation: 0 };
  for (const e of c.effects ?? []) {
    const u = progress(c, e, t);
    if (u === null) continue;
    if (e.kind === "punch") {
      // Up to +60 % zoom; "bounce" goes back out, otherwise it stays in.
      const peak = e.amount * 0.6;
      const k = e.bounce ? Math.sin(Math.PI * u) : ease("easeOut", u);
      m.scale *= 1 + peak * k;
    } else if (e.kind === "shake" && u < 1) {
      // Dies away over its duration.
      const a = e.amount * (1 - u) * (1 - u);
      const lt = t - c.start;
      m.x += a * frameWidth * 0.04 * wobble(lt, 1);
      m.y += a * frameWidth * 0.04 * wobble(lt, 7);
      m.rotation += a * 3 * wobble(lt, 13);
      m.scale *= 1 + a * 0.05;
    }
  }
  return m;
}

/** Opacity of the white flash over the frame at timeline time `t` (0 = none). */
export function flashAlpha(c: Clip, t: number): number {
  let a = 0;
  for (const e of c.effects ?? []) {
    if (e.kind !== "flash") continue;
    const u = progress(c, e, t);
    if (u !== null && u < 1) a = Math.max(a, e.amount * (1 - u) * (1 - u));
  }
  return a;
}

/** Strength of a whole-clip look (vignette, grain, blur), 0 when the clip doesn't have it. */
export const lookAmount = (c: Clip, kind: EffectKind) => c.effects?.find((e) => e.kind === kind)?.amount ?? 0;
