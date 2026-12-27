// Freehand drawings: recorded strokes evened out, given a brush look, and drawn back
// over time either as they were drawn (pauses included) or at an even pace.
import { parseColor } from "../color";
import { ease } from "../model/easing";
import { sketchLength } from "../model/sketch";
import type { ShapeStyle } from "../model/types";

/** A stroke point in box pixels (centred on 0,0): position, how far along the drawing it comes (0…1) and its width factor. */
interface SPt {
  x: number;
  y: number;
  u: number;
  w: number;
}

/** Pauses between strokes are kept up to this long, so a hesitation before the next line doesn't stall the playback. */
export const MAX_STROKE_GAP = 0.35;
const STRIDE = 4;

/** Moving average over neighbouring points (ends stay put), then one round of corner cutting. */
export function smooth(run: number[], amount: number): number[] {
  const n = run.length / STRIDE;
  const r = Math.round(Math.max(0, Math.min(1, amount)) * 8);
  if (n < 3 || r === 0) return run;
  const out = run.slice();
  for (let i = 1; i < n - 1; i++) {
    const reach = Math.min(r, i, n - 1 - i);
    for (let c = 0; c < STRIDE; c++) {
      let sum = 0;
      for (let j = i - reach; j <= i + reach; j++) sum += run[j * STRIDE + c];
      out[i * STRIDE + c] = sum / (reach * 2 + 1);
    }
  }
  // Chaikin: each corner replaced by two points a quarter of the way along its sides.
  const cut = out.slice(0, STRIDE);
  for (let i = 0; i < n - 1; i++) {
    for (const f of [0.25, 0.75]) {
      if ((i === 0 && f === 0.25) || (i === n - 2 && f === 0.75)) continue;
      for (let c = 0; c < STRIDE; c++) cut.push(out[i * STRIDE + c] * (1 - f) + out[(i + 1) * STRIDE + c] * f);
    }
  }
  cut.push(...out.slice((n - 1) * STRIDE));
  return cut;
}

/** Width factor of a pencil: thinner when fast (or by pen pressure), tapered at both ends. */
function pencilWidths(pts: { x: number; y: number; t: number; p: number }[], stroke: number): number[] {
  const raw = pts.map((p, i) => {
    if (p.p > 0) return 0.35 + p.p * 1.0;
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(pts.length - 1, i + 1)];
    const dt = Math.max(1 / 240, b.t - a.t);
    const speed = Math.hypot(b.x - a.x, b.y - a.y) / dt;
    return 1.25 - 0.75 * Math.min(1, speed / 2500);
  });
  // Even out the jumps between neighbouring samples.
  const w = raw.map((_, i) => {
    let s = 0;
    let n = 0;
    for (let j = Math.max(0, i - 3); j <= Math.min(raw.length - 1, i + 3); j++) (s += raw[j]), n++;
    return s / n;
  });
  // Taper over a few line widths at each end.
  const taper = stroke * 3;
  let d = 0;
  const along = pts.map((p, i) => (i ? (d += Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y)) : 0));
  return w.map((v, i) => v * (0.45 + 0.55 * Math.min(1, along[i] / taper, (d - along[i]) / taper)));
}

const prepared = new WeakMap<ShapeStyle, SPt[][]>();

/** The strokes in box pixels, smoothed, flipped and given their brush widths and place in the playback. */
export function prepareSketch(s: ShapeStyle): SPt[][] {
  const hit = prepared.get(s);
  if (hit) return hit;
  const fx = s.flipX ? -1 : 1;
  const fy = s.flipY ? -1 : 1;
  const runs = (s.strokes ?? []).map((run) => {
    const sm = smooth(run, s.smoothing ?? 0.5);
    const pts = [];
    for (let i = 0; i < sm.length; i += STRIDE) pts.push({ x: sm[i] * s.width * fx, y: sm[i + 1] * s.height * fy, t: sm[i + 2], p: sm[i + 3] });
    return pts;
  });
  // Where along the playback each point comes: by its time, or by the length drawn so far.
  const even = s.timing === "even";
  const total = even ? runs.reduce((d, r) => d + r.slice(1).reduce((e, p, i) => e + Math.hypot(p.x - r[i].x, p.y - r[i].y), 0), 0) : sketchLength(s.strokes ?? []);
  let done = 0;
  const out = runs.map((pts) => {
    const w = s.brush === "pencil" ? pencilWidths(pts, s.stroke) : pts.map(() => 1);
    return pts.map((p, i) => {
      if (even && i) done += Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y);
      const at = even ? done : p.t;
      return { x: p.x, y: p.y, u: total > 0 ? Math.min(1, at / total) : 1, w: w[i] };
    });
  });
  prepared.set(s, out);
  return out;
}

/** How much of the drawing shows at clip-local time `lt`: the stretch [a, b] of the playback, and the fade. */
export function sketchProgress(s: ShapeStyle, lt: number, len: number) {
  const dOut = Math.max(0.01, Math.min(s.outDuration ?? 0.4, len / 2));
  // Stretched, the drawing plays back over the whole clip up to the exit.
  const dIn = s.stretch && s.animIn === "draw" ? Math.max(0.01, len - (s.animOut === "none" ? 0 : dOut)) : Math.max(0.01, Math.min(s.animDuration, len - dOut));
  const lin = Math.min(1, Math.max(0, lt / dIn));
  // As drawn: the recorded timing is the motion already. Even: eased like the other shapes.
  const uIn = s.animIn === "none" ? 1 : s.animIn === "draw" && s.timing !== "even" ? lin : ease("easeInOut", lin);
  const uOut = s.animOut === "none" ? 0 : ease("easeInOut", Math.min(1, Math.max(0, 1 - (len - lt) / dOut)));
  const b = s.animIn === "draw" ? uIn : 1;
  const a = s.animOut === "erase" ? uOut : 0;
  const alpha = (s.animIn === "fade" ? uIn : 1) * (s.animOut === "fade" ? 1 - uOut : 1);
  return { a, b, alpha, animating: (uIn > 0 && uIn < 1) || (uOut > 0 && uOut < 1) };
}

/** Seconds in which the blur comes in when a focus window is drawn on (the window itself takes its time). */
const FOCUS_BLUR_IN = 0.3;

/** How strongly a focus clip blurs the surroundings at clip-local time `lt`, 0…1. */
export function focusAlpha(s: ShapeStyle, lt: number, len: number): number {
  return sketchProgress(s, lt, len).alpha * (s.animIn === "draw" ? Math.min(1, Math.max(0, lt / FOCUS_BLUR_IN)) : 1);
}

/** The points of a stroke shown between playback fractions a and b, cut exactly at both ends. */
function visible(pts: SPt[], a: number, b: number): SPt[] {
  if (!pts.length || pts[pts.length - 1].u < a || pts[0].u > b) return [];
  const lerp = (p: SPt, q: SPt, u: number): SPt => {
    const f = q.u > p.u ? (u - p.u) / (q.u - p.u) : 1;
    return { x: p.x + (q.x - p.x) * f, y: p.y + (q.y - p.y) * f, u, w: p.w + (q.w - p.w) * f };
  };
  const out: SPt[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const prev = pts[i - 1];
    if (prev && prev.u < a && p.u >= a) out.push(lerp(prev, p, a));
    if (p.u >= a && p.u <= b) out.push(p);
    if (prev && prev.u <= b && p.u > b) {
      out.push(lerp(prev, p, b));
      break;
    }
  }
  return out;
}

/** The stroke with its last `cut` pixels taken off (at least half of it is kept). */
export function shortened(pts: SPt[], cut: number): SPt[] {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  const keep = Math.max(total / 2, total - cut);
  if (cut <= 0 || keep >= total) return pts;
  const out = [pts[0]];
  let d = 0;
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i - 1];
    const q = pts[i];
    const seg = Math.hypot(q.x - p.x, q.y - p.y);
    if (d + seg >= keep) {
      const f = seg > 0 ? (keep - d) / seg : 0;
      out.push({ x: p.x + (q.x - p.x) * f, y: p.y + (q.y - p.y) * f, u: p.u + (q.u - p.u) * f, w: p.w + (q.w - p.w) * f });
      return out;
    }
    out.push(q);
    d += seg;
  }
  return out;
}

let layer: OffscreenCanvas | null = null;

/**
 * Draws the drawing into `ctx` (already transformed to box pixels centred on 0,0; `k` output
 * pixels per box pixel). Strokes go onto an opaque layer first, so overlaps don't darken a
 * translucent colour, and that layer is laid on with the colour's opacity.
 */
export function paintSketch(ctx: OffscreenCanvasRenderingContext2D, s: ShapeStyle, a: number, b: number, alpha: number) {
  const canvas = ctx.canvas;
  if (!layer) layer = new OffscreenCanvas(canvas.width, canvas.height);
  if (layer.width !== canvas.width || layer.height !== canvas.height) {
    layer.width = canvas.width;
    layer.height = canvas.height;
  }
  const g = layer.getContext("2d")!;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, layer.width, layer.height);
  g.setTransform(ctx.getTransform());
  const { hex, alpha: colorAlpha } = parseColor(s.color);
  g.strokeStyle = hex;
  g.fillStyle = hex;
  g.lineJoin = "round";
  g.lineCap = s.brush === "marker" ? "butt" : "round";

  const strokes = prepareSketch(s);
  strokes.forEach((pts, si) => {
    const hl = si === strokes.length - 1 ? (s.head ?? 0) : 0;
    // Under an arrow head the line stops inside it, so the tip stays sharp.
    const part = visible(hl ? shortened(pts, hl * 0.65) : pts, a, b);
    if (!part.length) return;
    if (part.length === 1 || part.every((p) => Math.hypot(p.x - part[0].x, p.y - part[0].y) < 0.5)) {
      // A dab: a dot (the marker leaves a square-ended blob).
      g.beginPath();
      if (s.brush === "marker") g.rect(part[0].x - s.stroke / 2, part[0].y - s.stroke / 2, s.stroke, s.stroke);
      else g.arc(part[0].x, part[0].y, (s.stroke * part[0].w) / 2, 0, Math.PI * 2);
      g.fill();
    } else if (s.brush === "pencil") {
      for (let i = 1; i < part.length; i++) {
        g.lineWidth = (s.stroke * (part[i - 1].w + part[i].w)) / 2;
        g.beginPath();
        g.moveTo(part[i - 1].x, part[i - 1].y);
        g.lineTo(part[i].x, part[i].y);
        g.stroke();
      }
    } else {
      g.lineWidth = s.stroke;
      g.beginPath();
      part.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
      g.stroke();
    }
    // An arrow head on the end of the last stroke, growing in as the stroke gets there.
    if (hl && b >= pts[pts.length - 1].u) {
      const end = pts[pts.length - 1];
      let back = pts[0];
      for (let i = pts.length - 2; i >= 0; i--) {
        back = pts[i];
        if (Math.hypot(end.x - back.x, end.y - back.y) >= hl * 0.6) break;
      }
      const ang = Math.atan2(end.y - back.y, end.x - back.x);
      g.beginPath();
      g.moveTo(end.x + Math.cos(ang) * s.stroke * 0.5, end.y + Math.sin(ang) * s.stroke * 0.5);
      g.lineTo(end.x - Math.cos(ang - 0.45) * hl, end.y - Math.sin(ang - 0.45) * hl);
      g.lineTo(end.x - Math.cos(ang + 0.45) * hl, end.y - Math.sin(ang + 0.45) * hl);
      g.closePath();
      g.fill();
    }
  });

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = alpha * colorAlpha;
  ctx.drawImage(layer, 0, 0);
  ctx.restore();
}
