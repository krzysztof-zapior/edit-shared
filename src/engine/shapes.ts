// Draws shape clips into canvases. Outlines are polylines, so any of them can be
// drawn on (or erased) partway along their length, from either end or the middle.
import { ease } from "../model/easing";
import type { LineEnd, ShapeStyle } from "../model/types";
import { paintSketch, sketchProgress } from "./sketch";

type Pt = [number, number];

/** Room around the box for the line width, arrow head and bow. */
export function shapePad(s: ShapeStyle): number {
  if (s.kind === "spotlight" || s.kind === "censor") return 0;
  if (s.kind === "focus") return Math.ceil(s.stroke / 2) + 2;
  if (s.kind === "sketch") return Math.ceil((s.stroke * (s.brush === "pencil" ? 1.25 : 1)) / 2 + (s.head ?? 0) * 0.6) + 2;
  const bow = s.kind === "line" || s.kind === "arrow" ? Math.abs(s.curve ?? 0) * s.width * 0.25 : 0;
  const ends = lineEnds(s);
  return Math.ceil(s.stroke / 2 + (ends.start !== "none" || ends.end !== "none" ? ends.size * 0.6 : 0) + bow) + 2;
}

/** What a line or arrow starts and ends in, and how big that is (project pixels). */
export function lineEnds(s: ShapeStyle): { start: LineEnd; end: LineEnd; size: number } {
  if (s.kind !== "line" && s.kind !== "arrow" && !(s.kind === "area" && s.open)) return { start: "none", end: "none", size: 0 };
  const size = s.head ?? s.stroke * 4;
  const end = s.endCap ?? (s.kind === "arrow" ? "arrow" : "none");
  const start = s.startCap ?? "none";
  return { start: size > 0 ? start : "none", end: size > 0 ? end : "none", size };
}

/** How much of the line a filled end covers, so the line stops inside it. */
const endCover = (e: LineEnd, size: number) => (e === "arrow" ? size * 0.65 : e === "diamond" ? size * 0.3 : 0);

/** Draws one end of a line at (x, y), pointing along `ang`, `size` long. */
function drawLineEnd(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, e: LineEnd, x: number, y: number, ang: number, size: number, s: ShapeStyle) {
  if (e === "none" || size <= 0) return;
  const c = Math.cos(ang);
  const n = Math.sin(ang);
  ctx.fillStyle = s.color;
  ctx.strokeStyle = s.color;
  ctx.lineWidth = s.stroke;
  ctx.beginPath();
  if (e === "arrow") {
    ctx.moveTo(x + c * s.stroke * 0.3, y + n * s.stroke * 0.3);
    ctx.lineTo(x - Math.cos(ang - 0.45) * size, y - Math.sin(ang - 0.45) * size);
    ctx.lineTo(x - Math.cos(ang + 0.45) * size, y - Math.sin(ang + 0.45) * size);
    ctx.closePath();
    ctx.fill();
  } else if (e === "open") {
    ctx.moveTo(x - Math.cos(ang - 0.5) * size, y - Math.sin(ang - 0.5) * size);
    ctx.lineTo(x, y);
    ctx.lineTo(x - Math.cos(ang + 0.5) * size, y - Math.sin(ang + 0.5) * size);
    ctx.stroke();
  } else if (e === "circle") {
    ctx.arc(x, y, size * 0.35, 0, Math.PI * 2);
    ctx.fill();
  } else if (e === "square" || e === "diamond") {
    // A square stands across the line; a diamond is the same square on its corner.
    const r = e === "square" ? size * 0.32 : size * 0.42;
    const a0 = ang + (e === "square" ? Math.PI / 4 : 0);
    for (let i = 0; i < 4; i++) {
      const a = a0 + (i * Math.PI) / 2;
      const px = x + Math.cos(a) * r * (e === "square" ? Math.SQRT2 : 1);
      const py = y + Math.sin(a) * r * (e === "square" ? Math.SQRT2 : 1);
      if (i) ctx.lineTo(px, py);
      else ctx.moveTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
  } else if (e === "bar") {
    ctx.moveTo(x - n * size * 0.5, y + c * size * 0.5);
    ctx.lineTo(x + n * size * 0.5, y - c * size * 0.5);
    ctx.stroke();
  }
}

/** Size of a shape clip's picture in project pixels (a spotlight: its window). */
export function shapeSize(s: ShapeStyle): { width: number; height: number } {
  const pad = shapePad(s);
  return { width: s.width + pad * 2, height: s.height + pad * 2 };
}

/** The outline as points (box centred on 0,0), and whether it closes on itself. */
export function outline(s: ShapeStyle): { pts: Pt[]; closed: boolean } {
  const w = s.width / 2;
  const h = s.height / 2;
  if (s.kind === "area") return { pts: areaPoints(s), closed: !s.open };
  if (s.kind === "ellipse" || (s.kind === "spotlight" && s.window === "ellipse")) {
    // From the top, clockwise.
    const pts: Pt[] = [];
    for (let i = 0; i < 120; i++) {
      const a = -Math.PI / 2 + (i / 120) * Math.PI * 2;
      pts.push([Math.cos(a) * w, Math.sin(a) * h]);
    }
    return { pts, closed: true };
  }
  if (s.kind === "rect" || s.kind === "spotlight") {
    const r = Math.max(0, Math.min(s.radius, w, h));
    const pts: Pt[] = [[0, -h]];
    const corner = (cx: number, cy: number, from: number) => {
      for (let i = 0; i <= 8; i++) {
        const a = from + (i / 8) * (Math.PI / 2);
        pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
      }
    };
    // Clockwise from the top middle.
    corner(w - r, -h + r, -Math.PI / 2);
    corner(w - r, h - r, 0);
    corner(-w + r, h - r, Math.PI / 2);
    corner(-w + r, -h + r, Math.PI);
    return { pts, closed: true };
  }
  // Line or arrow, left to right (right to left when mirrored), bowed upwards by `curve` (downwards when flipped).
  const bow = -(s.curve ?? 0) * s.width * 0.5 * (s.flipY ? -1 : 1);
  const dir = s.flipX ? -1 : 1;
  const pts: Pt[] = [];
  for (let i = 0; i <= 48; i++) {
    const u = i / 48;
    pts.push([dir * (-w + u * s.width), bow * 2 * u * (1 - u)]);
  }
  return { pts, closed: false };
}

/**
 * A closed area's outline in box pixels: its corners in drawing order, or a smooth curve through them
 * (Catmull-Rom, 8 steps per side). The drawing (and erasing) follows this order.
 */
export function areaPoints(s: ShapeStyle): Pt[] {
  const raw = s.points ?? [];
  const pts: Pt[] = [];
  for (let i = 0; i + 1 < raw.length; i += 2) pts.push([raw[i] * s.width * (s.flipX ? -1 : 1), raw[i + 1] * s.height * (s.flipY ? -1 : 1)]);
  if (!s.smooth || pts.length < 3) return pts;
  return s.open ? smoothPath(pts) : smoothLoop(pts);
}

const far = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/**
 * Corners without the ones that sit on top of their neighbour (a double-click that ended the
 * drawing leaves two in one place; the last may lie on the first): a curve through two corners
 * in the same spot has no direction there and comes out crooked.
 */
function distinct(pts: Pt[], loop: boolean): Pt[] {
  const around = pts.reduce((d, q, i) => d + (i + 1 < pts.length || loop ? far(q, pts[(i + 1) % pts.length]) : 0), 0);
  const near = Math.max(1e-6, around * 0.004);
  const out: Pt[] = [];
  for (const q of pts) if (!out.length || far(out[out.length - 1], q) > near) out.push(q);
  while (loop && out.length > 1 && far(out[out.length - 1], out[0]) <= near) out.pop();
  return out;
}

/** A smooth open curve through `corners`, from the first to the last (Catmull-Rom, 8 steps per side). */
export function smoothPath(corners: Pt[]): Pt[] {
  const pts = distinct(corners, false);
  if (pts.length < 3) return pts;
  const n = pts.length;
  const out: Pt[] = [];
  for (let i = 0; i < n - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(n - 1, i + 2)];
    for (let k = 0; k < 8; k++) {
      const u = k / 8;
      const u2 = u * u;
      const u3 = u2 * u;
      const c = (a: number, b: number, c2: number, d: number) => 0.5 * (2 * b + (-a + c2) * u + (2 * a - 5 * b + 4 * c2 - d) * u2 + (-a + 3 * b - 3 * c2 + d) * u3);
      out.push([c(p0[0], p1[0], p2[0], p3[0]), c(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  out.push(pts[n - 1]);
  return out;
}

/** Corners closer together than this share of the outline's length count as drawn by hand. */
const DENSE = 1 / 24;

/**
 * A smooth closed curve through `corners`. An outline drawn by hand (many corners close together)
 * is evened out all the way round first: the hand never ends exactly where and how it began, and
 * that would stay a kink between the last corner and the first.
 */
export function smoothLoop(corners: Pt[]): Pt[] {
  let pts = distinct(corners, true);
  if (pts.length < 3) return pts;
  const around = pts.reduce((d, q, i) => d + far(q, pts[(i + 1) % pts.length]), 0);
  if (pts.length >= 12 && around / pts.length < around * DENSE) {
    // The end drawn back over the start is dropped: the loop closes where the two meet.
    const step = around / pts.length;
    while (pts.length > 12 && far(pts[pts.length - 1], pts[0]) < step * 0.75) pts = pts.slice(0, -1);
    // Evened out round the loop, the seam included (each corner drawn towards its neighbours).
    const reach = Math.max(2, Math.min(6, Math.round(pts.length / 16)));
    for (let pass = 0; pass < 2; pass++) {
      const m = pts.length;
      pts = pts.map((_, i) => {
        let x = 0;
        let y = 0;
        let w = 0;
        for (let d = -reach; d <= reach; d++) {
          const q = pts[(((i + d) % m) + m) % m];
          const k = reach + 1 - Math.abs(d);
          x += q[0] * k;
          y += q[1] * k;
          w += k;
        }
        return [x / w, y / w] as Pt;
      });
    }
  }
  const n = pts.length;
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const p3 = pts[(i + 2) % n];
    for (let k = 0; k < 8; k++) {
      const u = k / 8;
      const u2 = u * u;
      const u3 = u2 * u;
      const c = (a: number, b: number, c2: number, d: number) => 0.5 * (2 * b + (-a + c2) * u + (2 * a - 5 * b + 4 * c2 - d) * u2 + (-a + 3 * b - 3 * c2 + d) * u3);
      out.push([c(p0[0], p1[0], p2[0], p3[0]), c(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  return out;
}

/** The part of a polyline between fractions `a` and `b` of its length (wrapping round a closed one). */
export function partOf(pts: Pt[], closed: boolean, a: number, b: number): Pt[] {
  const path = closed ? [...pts, pts[0]] : pts;
  const lens = [0];
  for (let i = 1; i < path.length; i++) lens.push(lens[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
  const total = lens[lens.length - 1];
  if (total <= 0 || b - a <= 1e-6) return [];
  if (closed && a < 0) return [...partOf(pts, true, a + 1, 1), ...partOf(pts, true, 0, b).slice(1)];
  if (closed && b > 1) return [...partOf(pts, true, a, 1), ...partOf(pts, true, 0, b - 1).slice(1)];
  const at = (d: number): Pt => {
    let i = 1;
    while (i < lens.length - 1 && lens[i] < d) i++;
    const seg = lens[i] - lens[i - 1] || 1;
    const u = (d - lens[i - 1]) / seg;
    return [path[i - 1][0] + (path[i][0] - path[i - 1][0]) * u, path[i - 1][1] + (path[i][1] - path[i - 1][1]) * u];
  };
  const da = Math.max(0, a) * total;
  const db = Math.min(1, b) * total;
  const out: Pt[] = [at(da)];
  for (let i = 1; i < path.length - 1; i++) if (lens[i] > da && lens[i] < db) out.push(path[i]);
  out.push(at(db));
  return out;
}

/** Shown stretch [a, b] of the outline at clip-local time `lt`, and how far the fill and fades have come. */
export function shapeProgress(s: ShapeStyle, lt: number, len: number) {
  const d = Math.max(0.01, Math.min(s.animDuration, len / 2));
  // Stretched, drawing on takes the whole clip up to the exit.
  const dIn = s.stretch && s.animIn === "draw" ? Math.max(0.01, len - (s.animOut === "none" ? 0 : d)) : d;
  const uIn = s.animIn === "none" ? 1 : ease("easeInOut", Math.min(1, Math.max(0, lt / dIn)));
  const uOut = s.animOut === "none" ? 0 : ease("easeInOut", Math.min(1, Math.max(0, 1 - (len - lt) / d)));
  const drawn = s.animIn === "draw" ? uIn : 1;
  const erased = s.animOut === "erase" ? uOut : 0;
  let a = 0;
  let b = 1;
  if (s.direction === "forward") [a, b] = [erased, drawn];
  else if (s.direction === "reverse") [a, b] = [1 - drawn, 1 - erased];
  else {
    // From the middle out (for a closed shape: from its start round both ways), erased back to it.
    const half = Math.min(drawn, 1 - erased) / 2;
    const mid = outlineClosed(s) ? 0 : 0.5;
    [a, b] = [mid - half, mid + half];
  }
  const alpha = (s.animIn === "fade" ? uIn : 1) * (s.animOut === "fade" ? 1 - uOut : 1);
  return { a, b, drawn: drawn * (1 - erased), alpha, animating: (uIn > 0 && uIn < 1) || (uOut > 0 && uOut < 1) };
}

const outlineClosed = (s: ShapeStyle) => s.kind === "rect" || s.kind === "ellipse" || s.kind === "spotlight" || (s.kind === "area" && !s.open);

export interface ShapeFrame {
  canvas: OffscreenCanvas;
  /** Size in project pixels. */
  width: number;
  height: number;
  key: string;
}

const canvases = new Map<string, OffscreenCanvas>();

/** Styles as text, for cache keys; a drawing's thousands of points are stringified once, not every frame. */
const styleKeys = new WeakMap<ShapeStyle, string>();
function styleKey(s: ShapeStyle) {
  let k = styleKeys.get(s);
  if (k === undefined) styleKeys.set(s, (k = JSON.stringify(s)));
  return k;
}

/** What each drawing's canvas last got drawn with. */
const drawnKeys = new Map<string, string>();

function canvasFor(id: string, w: number, h: number) {
  let c = canvases.get(id);
  if (!c) {
    c = new OffscreenCanvas(w, h);
    canvases.set(id, c);
  }
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
    drawnKeys.delete(id);
  }
  return c;
}

/** Masks of focus windows are plain strokes, fully opaque; how strong the blur is comes on top (focusAlpha). */
const maskStyles = new WeakMap<ShapeStyle, ShapeStyle>();
function focusMask(s: ShapeStyle): ShapeStyle {
  let m = maskStyles.get(s);
  if (!m) maskStyles.set(s, (m = { ...s, color: "#ffffff", brush: "pen", head: undefined }));
  return m;
}

/** Renders a frame, outline, line or arrow clip at clip-local time `lt`; `k` is output pixels per project pixel. */
export function renderShape(clipId: string, s: ShapeStyle, lt: number, len: number, k: number): ShapeFrame {
  const { width, height } = shapeSize(s);
  if (s.kind === "sketch" || s.kind === "focus") {
    const mask = s.kind === "focus";
    const sp = sketchProgress(s, lt, len);
    const key = `${styleKey(s)}|${k}|${sp.animating ? lt.toFixed(4) : sp.b > sp.a ? "static" : "gone"}`;
    const canvas = canvasFor(clipId, Math.max(1, Math.ceil(width * k)), Math.max(1, Math.ceil(height * k)));
    // Nothing changed since the last frame: the canvas already holds it.
    if (drawnKeys.get(clipId) === key) return { canvas, width, height, key };
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(k, 0, 0, k, (width * k) / 2, (height * k) / 2);
    if (sp.b > sp.a) paintSketch(ctx, mask ? focusMask(s) : s, sp.a, sp.b, mask ? 1 : sp.alpha);
    drawnKeys.set(clipId, key);
    return { canvas, width, height, key };
  }
  const pr = shapeProgress(s, lt, len);
  // At rest a shape is either all there or not there yet (before its entrance has moved, after its
  // exit): the two must not share a key, or a jump from one to the other shows the old picture.
  const key = `${styleKey(s)}|${k}|${pr.animating ? lt.toFixed(4) : `static:${pr.drawn}:${pr.alpha}`}`;
  const canvas = canvasFor(clipId, Math.max(1, Math.ceil(width * k)), Math.max(1, Math.ceil(height * k)));
  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(k, 0, 0, k, (width * k) / 2, (height * k) / 2);
  ctx.globalAlpha = pr.alpha;
  ctx.lineJoin = "round";
  ctx.lineCap = s.cap ?? "round";
  const { pts, closed } = outline(s);

  if (s.fill && (s.kind === "rect" || s.kind === "ellipse" || (s.kind === "area" && !s.open))) {
    ctx.save();
    // An area drawn on with an outline fills in once the outline is nearly closed; otherwise the fill comes with the drawing.
    const filled = s.kind === "area" && s.animIn === "draw" && s.stroke > 0 ? Math.max(0, (pr.drawn - 0.7) / 0.3) : pr.drawn;
    ctx.globalAlpha = pr.alpha * filled;
    ctx.fillStyle = s.fill;
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  if (s.stroke > 0) {
    // An arrow's line stops inside its head, so the tip stays sharp.
    const pathLen = pts.slice(1).reduce((d, p, i) => d + Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]), 0);
    const ends = lineEnds(s);
    // The line runs from `lo` to `hi` of its path: the rest is under what it ends in.
    const lo = Math.min(0.25, endCover(ends.start, ends.size) / Math.max(1, pathLen));
    const hi = Math.max(0.5, 1 - endCover(ends.end, ends.size) / Math.max(1, pathLen));
    const part = pr.a <= 1e-6 && pr.b >= 1 - 1e-6 && closed ? [...pts, pts[0]] : partOf(pts, closed, lo + pr.a * (hi - lo), lo + pr.b * (hi - lo));
    if (part.length > 1) {
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.stroke;
      ctx.beginPath();
      const whole = closed && pr.a <= 1e-6 && pr.b >= 1 - 1e-6;
      // Drawn whole, a closed outline is joined where it meets itself instead of ending in two caps.
      (whole ? pts : part).forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      if (whole) ctx.closePath();
      ctx.stroke();
    }
    // What the line ends in grows in as the line reaches that end (and goes as soon as the end is erased).
    if (!closed && pr.b > pr.a && pts.length > 1) {
      // The direction of an end: along its last side (a curve: a little further back, to even it out).
      const back = Math.min(pts.length - 1, s.kind === "area" && !s.smooth ? 1 : 2);
      const reverse = s.direction === "reverse";
      // Drawn from the tail the head grows over the last stretch; drawn from the head it is there at once.
      const atEnd = pr.b < 1 - 1e-6 && reverse ? 0 : reverse ? Math.min(1, pr.drawn * 4) : Math.min(1, Math.max(0, (pr.b - 0.85) / 0.15));
      const atStart = pr.a > 1e-6 && !reverse ? 0 : reverse ? Math.min(1, Math.max(0, (0.15 - pr.a) / 0.15)) : Math.min(1, pr.drawn * 4);
      if (atEnd > 0) {
        const [x, y] = pts[pts.length - 1];
        const [px, py] = pts[pts.length - 1 - back];
        drawLineEnd(ctx, ends.end, x, y, Math.atan2(y - py, x - px), ends.size * atEnd, s);
      }
      if (atStart > 0) {
        const [x, y] = pts[0];
        const [px, py] = pts[back];
        drawLineEnd(ctx, ends.start, x, y, Math.atan2(y - py, x - px), ends.size * atStart, s);
      }
    }
  }
  return { canvas, width, height, key };
}

/**
 * Renders a spotlight over the whole frame (`fw`×`fh` project pixels): everything dimmed
 * except a soft-edged window at the clip's position, size, scale and rotation.
 */
export function renderSpotlight(
  clipId: string,
  s: ShapeStyle,
  lt: number,
  len: number,
  k: number,
  tr: { x: number; y: number; scale: number; rotation: number },
  fw: number,
  fh: number,
): ShapeFrame {
  const pr = shapeProgress(s, lt, len);
  // "Draw" opens the window like an iris: it shrinks onto its place as the dimming comes in.
  const iris = s.animIn === "draw" ? 1 + (1 - Math.min(1, pr.drawn)) * 2 : 1;
  const key = `spot|${styleKey(s)}|${k}|${tr.x},${tr.y},${tr.scale},${tr.rotation}|${pr.animating ? lt.toFixed(4) : `static:${pr.drawn}:${pr.alpha}`}`;
  const canvas = canvasFor(clipId, Math.max(1, Math.ceil(fw * k)), Math.max(1, Math.ceil(fh * k)));
  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.globalAlpha = s.animIn === "draw" ? pr.alpha * Math.min(1, pr.drawn * 1.5) : pr.alpha;
  ctx.fillStyle = s.dim ?? "rgba(0,0,0,0.6)";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "destination-out";
  const feather = (s.feather ?? 0) * k * tr.scale;
  if (feather > 0.5) ctx.filter = `blur(${feather}px)`;
  ctx.setTransform(k, 0, 0, k, (fw / 2 + tr.x) * k, (fh / 2 + tr.y) * k);
  ctx.rotate((tr.rotation * Math.PI) / 180);
  ctx.scale(tr.scale * iris, tr.scale * iris);
  ctx.beginPath();
  outline(s).pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.fillStyle = "#000";
  ctx.fill();
  ctx.filter = "none";
  ctx.globalCompositeOperation = "source-over";
  // An optional outline round the window.
  if (s.stroke > 0) {
    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.stroke;
    ctx.globalAlpha = pr.alpha;
    ctx.stroke();
  }
  return { canvas, width: fw, height: fh, key };
}

export function forgetShape(clipId: string) {
  canvases.delete(clipId);
  drawnKeys.delete(clipId);
}
