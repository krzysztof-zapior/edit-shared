import type { SketchBrush } from "./types";

/** Numbers per point in a stroke run: x, y, t, pressure. */
export const STRIDE = 4;

/** Seconds the drawing took to draw. */
export function sketchLength(strokes: number[][]): number {
  const last = strokes[strokes.length - 1];
  return last && last.length >= STRIDE ? last[last.length - 2] : 0;
}

/** Look of a new freehand drawing, per brush (sizes follow the shorter frame edge). */
export function sketchBrushDefaults(brush: SketchBrush, unit: number): { color: string; stroke: number } {
  switch (brush) {
    case "pen":
      return { color: "#ff3b30", stroke: Math.round(unit * 0.008) };
    case "pencil":
      return { color: "#ffffff", stroke: Math.round(unit * 0.009) };
    case "marker":
      return { color: "rgba(255, 225, 0, 0.42)", stroke: Math.round(unit * 0.045) };
  }
}

/** Look of a new focus window drawn by hand: wide enough for a line of text, the surroundings clearly blurred. */
export function focusDefaults(unit: number): { stroke: number; amount: number; feather: number } {
  return { stroke: Math.round(unit * 0.07), amount: Math.round(unit * 0.014), feather: Math.round(unit * 0.008) };
}

/**
 * Turns strokes recorded in project pixels (frame centred on 0,0) into a drawing: its box
 * (centre and size) and the strokes as fractions of that box.
 */
export function boxSketch(raw: number[][]): { x: number; y: number; width: number; height: number; strokes: number[][] } {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const run of raw) {
    for (let i = 0; i < run.length; i += STRIDE) {
      x0 = Math.min(x0, run[i]);
      x1 = Math.max(x1, run[i]);
      y0 = Math.min(y0, run[i + 1]);
      y1 = Math.max(y1, run[i + 1]);
    }
  }
  if (!Number.isFinite(x0)) return { x: 0, y: 0, width: 8, height: 8, strokes: [] };
  const width = Math.max(8, Math.round(x1 - x0));
  const height = Math.max(8, Math.round(y1 - y0));
  const cx = Math.round((x0 + x1) / 2);
  const cy = Math.round((y0 + y1) / 2);
  const r = (v: number, d: number) => Math.round(v * d) / d;
  const strokes = raw.map((run) => {
    const out: number[] = [];
    for (let i = 0; i < run.length; i += STRIDE) {
      out.push(r((run[i] - cx) / width, 1e4), r((run[i + 1] - cy) / height, 1e4), r(run[i + 2], 1e3), r(run[i + 3], 100));
    }
    return out;
  });
  return { x: cx, y: cy, width, height, strokes };
}
