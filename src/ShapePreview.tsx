// A shape drawn by the real renderer into a library card, so the card shows what you will get.
import { useEffect, useRef } from "react";
import { renderShape } from "./engine/shapes";
import type { ShapeStyle } from "./model/types";

/** A zigzag through four points: the picture of a polyline. */
export const POLYLINE_SAMPLE = [-0.5, 0.35, -0.2, -0.5, 0.12, 0.5, 0.5, -0.4];

/** A curling hand-drawn stroke: the picture of a freehand drawing ([x, y, t, pressure] runs). */
export function sketchSample(): number[][] {
  const run: number[] = [];
  for (let i = 0; i <= 160; i++) {
    const u = i / 160;
    // Three curls strung along a line, as a pen makes them.
    const a = u * Math.PI * 6 - Math.PI / 2;
    run.push((u - 0.5) * 0.8 + Math.cos(a) * 0.1, -Math.sin(a) * 0.42 + 0.05, u, 0);
  }
  return [run];
}

/**
 * `style` fully drawn (its entrance and exit left out), fitted into a 16:9 card and turned by
 * `rotation` degrees. `id` names its cached canvas: one per card.
 */
export function ShapePreview({ id, style, rotation = 0, className = "shape-preview" }: { id: string; style: ShapeStyle; rotation?: number; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const key = JSON.stringify(style);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    const W = 140 * dpr;
    const H = 79 * dpr;
    c.width = W;
    c.height = H;
    const ctx = c.getContext("2d")!;
    ctx.clearRect(0, 0, W, H);
    const s: ShapeStyle = { ...style, animIn: "none", animOut: "none" };
    const rad = (rotation * Math.PI) / 180;
    // The turned box has to fit, with a margin for the line width and what the line ends in.
    const w = s.width + 40;
    const h = s.height + 40;
    const bw = Math.abs(w * Math.cos(rad)) + Math.abs(h * Math.sin(rad));
    const bh = Math.abs(w * Math.sin(rad)) + Math.abs(h * Math.cos(rad));
    const k = Math.min((W * 0.8) / bw, (H * 0.75) / bh);
    const f = renderShape(`preview:${id}`, s, 1, 10, k);
    ctx.translate(W / 2, H / 2);
    ctx.rotate(rad);
    ctx.drawImage(f.canvas, -f.canvas.width / 2, -f.canvas.height / 2);
  }, [id, key, rotation]); // eslint-disable-line react-hooks/exhaustive-deps
  return <canvas ref={ref} className={className} />;
}
