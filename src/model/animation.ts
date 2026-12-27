// Animation evaluation shared by preview, export and the inspector.
import type { AnimProp, Clip, Easing, KenBurns, Keyframe, Motion, ProjectSettings } from "./project";

export { evalKeyframes } from "./keyframes";
import { evalKeyframes, insertKeyframe, lerp } from "./keyframes";
export { EASINGS, ease } from "./easing";
import { ease } from "./easing";

/** Overshooting ease-out used for the "pop" zoom entrance. */
const backOut = (u: number) => {
  const c = 1.70158;
  const v = u - 1;
  return 1 + (c + 1) * v * v * v + c * v * v;
};

const clipLength = (c: Clip) => c.out - c.in;

/** Source time of timeline time `t` within a clip. */
export const sourceTimeOf = (c: Clip, t: number) => c.in + (t - c.start);

/** Static (un-animated) value of a property. */
export function baseValue(c: Clip, prop: AnimProp): number {
  if (prop === "volume") return c.volume;
  if (prop === "lut") return c.grade?.lut?.intensity ?? 0;
  return c.transform[prop];
}

function setBaseValue(c: Clip, prop: AnimProp, v: number) {
  if (prop === "volume") c.volume = v;
  else if (prop === "lut") {
    if (c.grade?.lut) c.grade.lut.intensity = v;
  } else c.transform[prop] = v;
}


/** Property value at timeline time `t`, from keyframes when present. */
export function animatedValue(c: Clip, prop: AnimProp, t: number): number {
  const kfs = c.keyframes?.[prop];
  return kfs?.length ? evalKeyframes(kfs, sourceTimeOf(c, t)) : baseValue(c, prop);
}

/** Intro and outro durations, shrunk proportionally if they would overlap. */
function motionSpans(c: Clip): [number, number] {
  const len = clipLength(c);
  const a = c.intro?.duration ?? 0;
  const b = c.outro?.duration ?? 0;
  const k = a + b > len && a + b > 0 ? len / (a + b) : 1;
  return [a * k, b * k];
}

/** Fade multiplier at clip-local time `lt`; `curve` maps the linear ramp. */
function fadeFactor(c: Clip, lt: number, curve: (u: number) => number): number {
  const len = clipLength(c);
  let f = 1;
  if (c.fadeIn && lt < c.fadeIn) f *= curve(Math.max(0, lt / c.fadeIn));
  if (c.fadeOut && lt > len - c.fadeOut) f *= curve(Math.max(0, (len - lt) / c.fadeOut));
  return f;
}

export interface ResolvedTransform {
  x: number;
  y: number;
  scale: number;
  rotation: number;
  opacity: number;
}

function applyMotion(m: Motion, u: number, entering: boolean, out: ResolvedTransform, frame: ProjectSettings) {
  // u runs 0→1 over the motion; `away` is how far from the resting pose the clip is.
  const away = entering ? 1 - ease("easeOut", u) : ease("easeIn", u);
  switch (m.kind) {
    case "slideLeft":
      out.x -= away * frame.width;
      break;
    case "slideRight":
      out.x += away * frame.width;
      break;
    case "slideUp":
      out.y -= away * frame.height;
      break;
    case "slideDown":
      out.y += away * frame.height;
      break;
    case "zoom":
      out.scale *= entering ? Math.max(0, backOut(u)) : 1 - ease("easeIn", u);
      break;
  }
}

export function kenBurnsAt(kb: KenBurns, u: number) {
  const e = ease(kb.ease, u);
  return {
    scale: lerp(kb.from.scale, kb.to.scale, e),
    x: lerp(kb.from.x, kb.to.x, e),
    y: lerp(kb.from.y, kb.to.y, e),
    rotation: lerp(kb.from.rotation ?? 0, kb.to.rotation ?? 0, e),
  };
}

/**
 * Final transform of a clip at timeline time `t`, including keyframes, fades, Ken Burns and motions.
 * `height` is the clip's own height in project pixels (rolling titles travel their full height).
 */
export function resolveTransform(c: Clip, t: number, frame: ProjectSettings, height = 0): ResolvedTransform {
  const lt = t - c.start;
  const len = clipLength(c);
  const out: ResolvedTransform = {
    x: animatedValue(c, "x", t),
    y: animatedValue(c, "y", t),
    scale: animatedValue(c, "scale", t),
    rotation: animatedValue(c, "rotation", t),
    opacity: animatedValue(c, "opacity", t),
  };
  if (c.kenBurns) {
    const kb = kenBurnsAt(c.kenBurns, len > 0 ? lt / len : 0);
    out.scale *= kb.scale;
    out.x += kb.x * frame.width;
    out.y += kb.y * frame.height;
    out.rotation += kb.rotation;
  }
  if (c.text?.roll) {
    // Enters fully below the frame and leaves fully above it, at one speed whatever the clip length.
    const reach = frame.height / 2 + (height * out.scale) / 2;
    out.y += lerp(reach, -reach, len > 0 ? Math.min(1, Math.max(0, lt / len)) : 0);
  }
  const [introLen, outroLen] = motionSpans(c);
  if (c.intro && introLen > 0 && lt < introLen) applyMotion(c.intro, lt / introLen, true, out, frame);
  if (c.outro && outroLen > 0 && lt > len - outroLen) applyMotion(c.outro, (lt - (len - outroLen)) / outroLen, false, out, frame);
  out.opacity *= fadeFactor(c, lt, (u) => u);
  return out;
}

/** Equal-power curve: fades sound even to the ear. */
const equalPower = (u: number) => Math.sin((Math.min(1, u) * Math.PI) / 2);

/** Clip gain (without track gain) at timeline time `t`. */
export function resolveVolume(c: Clip, t: number): number {
  return Math.max(0, animatedValue(c, "volume", t)) * fadeFactor(c, t - c.start, equalPower);
}

// ---------- FFmpeg volume expression ----------

const num = (v: number) => (Number.isFinite(v) ? v.toFixed(6) : "0");

function easeExpr(e: Easing, u: string): string {
  switch (e) {
    case "easeIn":
      return `(${u})*(${u})`;
    case "easeOut":
      return `(1-(1-(${u}))*(1-(${u})))`;
    case "easeInOut":
      return `(${u})*(${u})*(3-2*(${u}))`;
    case "hold":
      return "0";
    default:
      return `(${u})`;
  }
}

/**
 * FFmpeg `volume` expression (with eval=frame) reproducing resolveVolume for an
 * audio segment. FFmpeg's `t` starts at 0 where the segment starts, which is
 * `localOffset` seconds into the clip.
 */
export function volumeExpression(c: Clip, localOffset: number, trackGain: number): string {
  const lt = `(t+${num(localOffset)})`;
  const s = `(t+${num(c.in + localOffset)})`;
  const kfs = c.keyframes?.volume;
  let gain: string;
  if (kfs?.length) {
    gain = num(kfs[kfs.length - 1].v);
    for (let i = kfs.length - 2; i >= 0; i--) {
      const a = kfs[i];
      const b = kfs[i + 1];
      const u = `(${s}-${num(a.t)})/${num(b.t - a.t)}`;
      gain = `if(lt(${s},${num(b.t)}),${num(a.v)}+${num(b.v - a.v)}*${easeExpr(a.ease, u)},${gain})`;
    }
    gain = `if(lt(${s},${num(kfs[0].t)}),${num(kfs[0].v)},${gain})`;
    gain = `max(0,${gain})`;
  } else {
    gain = num(c.volume);
  }
  const len = clipLength(c);
  const parts = [gain, num(trackGain)];
  if (c.fadeIn) parts.push(`if(lt(${lt},${num(c.fadeIn)}),sin(PI/2*max(0,${lt})/${num(c.fadeIn)}),1)`);
  if (c.fadeOut) parts.push(`if(gt(${lt},${num(len - c.fadeOut)}),sin(PI/2*max(0,${num(len)}-${lt})/${num(c.fadeOut)}),1)`);
  return parts.join("*");
}

// ---------- editing helpers ----------

/** Keyframe within half a frame of source time `s`, if any. */
export function keyframeIndexAt(kfs: Keyframe[] | undefined, s: number, fps: number): number {
  if (!kfs) return -1;
  return kfs.findIndex((k) => Math.abs(k.t - s) < 0.5 / fps);
}

/**
 * Sets a property at timeline time `t`: updates or adds a keyframe when the property
 * is animated, otherwise changes its static value.
 */
export function setAnimatedValue(c: Clip, prop: AnimProp, value: number, t: number, fps: number) {
  const kfs = c.keyframes?.[prop];
  if (!kfs?.length) {
    setBaseValue(c, prop, value);
    return;
  }
  const s = sourceTimeOf(c, t);
  const i = keyframeIndexAt(kfs, s, fps);
  if (i >= 0) kfs[i].v = value;
  else insertKeyframe(kfs, { t: s, v: value, ease: "linear" });
}


/** Adds a keyframe holding the current value at `t`, or removes the one already there. */
export function toggleKeyframe(c: Clip, prop: AnimProp, t: number, fps: number) {
  const s = sourceTimeOf(c, t);
  const kfs = c.keyframes?.[prop] ?? [];
  const i = keyframeIndexAt(kfs, s, fps);
  if (i >= 0) {
    // The value at the removed keyframe becomes the static value if none remain.
    const [removed] = kfs.splice(i, 1);
    if (!kfs.length) setBaseValue(c, prop, removed.v);
  } else {
    insertKeyframe(kfs, { t: s, v: animatedValue(c, prop, t), ease: "linear" });
  }
  c.keyframes = { ...c.keyframes, [prop]: kfs };
  if (!kfs.length) delete c.keyframes[prop];
}

/** All keyframe source times of a clip, deduplicated and sorted. */
export function keyframeTimes(c: Clip, props?: AnimProp[]): number[] {
  const times = new Set<number>();
  for (const [prop, kfs] of Object.entries(c.keyframes ?? {})) {
    if (props && !props.includes(prop as AnimProp)) continue;
    for (const k of kfs ?? []) times.add(Math.round(k.t * 1000) / 1000);
  }
  return [...times].sort((a, b) => a - b);
}

export type KenBurnsPreset = "zoomIn" | "zoomOut" | "zoomInTwist" | "panLeft" | "panRight" | "panUp" | "panDown";

export const KEN_BURNS_PRESETS: Record<KenBurnsPreset, Omit<KenBurns, "ease">> = {
  zoomIn: { from: { scale: 1, x: 0, y: 0 }, to: { scale: 1.3, x: 0, y: 0 } },
  zoomOut: { from: { scale: 1.3, x: 0, y: 0 }, to: { scale: 1, x: 0, y: 0 } },
  // Zoomed in enough throughout that the turned frame never shows its corners.
  zoomInTwist: { from: { scale: 1.05, x: 0, y: 0, rotation: 0 }, to: { scale: 1.35, x: 0, y: 0, rotation: 6 } },
  panLeft: { from: { scale: 1.2, x: 0.08, y: 0 }, to: { scale: 1.2, x: -0.08, y: 0 } },
  panRight: { from: { scale: 1.2, x: -0.08, y: 0 }, to: { scale: 1.2, x: 0.08, y: 0 } },
  panUp: { from: { scale: 1.2, x: 0, y: 0.08 }, to: { scale: 1.2, x: 0, y: -0.08 } },
  panDown: { from: { scale: 1.2, x: 0, y: -0.08 }, to: { scale: 1.2, x: 0, y: 0.08 } },
};
