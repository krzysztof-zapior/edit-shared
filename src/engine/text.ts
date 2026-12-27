// Draws title clips into canvases, including per-letter/word/line animations.
import { ease } from "../model/easing";
import { resolveChars, type ResolvedChar } from "../model/textSpans";
import type { TextAnimation, TextStyle } from "../model/types";

/**
 * Per-app switches, set once at startup by the app that wants them.
 *
 * `wrapKeepsBoxWidth` (SlideEdit): a wrapped text is as wide as its box (`wrap`), not as its
 * longest line, so left/right aligned text stays put while typing. VideoEdit leaves it off:
 * its titles shrink to their longest line.
 */
export const textOptions = { wrapKeepsBoxWidth: false };

const UNIT_ANIMATIONS: TextAnimation[] = ["typewriter", "letters", "words", "slideUp"];

let measureCtx: OffscreenCanvasRenderingContext2D | null = null;
function measurer() {
  measureCtx ??= new OffscreenCanvas(1, 1).getContext("2d")!;
  return measureCtx;
}

export const cssFont = (s: TextStyle) => `${s.italic ? "italic " : ""}${s.weight} ${s.size}px "${s.font}", "Segoe UI", sans-serif`;
const charFont = (s: TextStyle, c: ResolvedChar) => cssFont({ ...s, font: c.font, weight: c.weight, italic: c.italic, size: s.size * c.scale });

interface Glyph {
  ch: string;
  x: number;
  y: number;
  width: number;
  font: string;
  color: string;
  /** Underline thickness and offset come from the glyph's font size. */
  underline: number;
  line: number;
  word: number;
  index: number;
}

interface Layout {
  width: number;
  height: number;
  pad: number;
  lineHeight: number;
  /** Each line as runs of equally styled text. */
  lines: { runs: { text: string; x: number; y: number; font: string; color: string; underline: number }[] }[];
  glyphs: Glyph[];
  words: number;
}

/**
 * Content with spaces turned into line breaks where a line would get wider than
 * `s.wrap`. The length stays the same, so Text+ style ranges still line up.
 */
export function wrappedContent(s: TextStyle): string {
  if (!s.wrap || s.wrap <= 0) return s.content;
  const ctx = measurer();
  ctx.letterSpacing = `${s.letterSpacing}px`;
  const chars = resolveChars(s);
  const out = s.content.split("");
  let width = 0;
  let lastSpace = -1;
  let widthAfterSpace = 0;
  for (let i = 0; i < out.length; i++) {
    const ch = out[i];
    if (ch === "\n") {
      width = 0;
      lastSpace = -1;
      continue;
    }
    ctx.font = charFont(s, chars[i]);
    const w = ctx.measureText(ch).width;
    width += w;
    if (ch === " ") {
      lastSpace = i;
      widthAfterSpace = 0;
      continue;
    }
    widthAfterSpace += w;
    if (width > s.wrap && lastSpace >= 0) {
      out[lastSpace] = "\n";
      width = widthAfterSpace;
      lastSpace = -1;
    }
  }
  return out.join("");
}

/** Layouts of recent styles: measuring is per character, and a frame may need one several times. */
const layouts = new Map<string, Layout>();

function layoutText(s: TextStyle): Layout {
  const key = JSON.stringify(s);
  let l = layouts.get(key);
  if (!l) {
    l = measureLayout(s);
    layouts.set(key, l);
    if (layouts.size > 64) layouts.delete(layouts.keys().next().value!);
  }
  return l;
}

function measureLayout(s: TextStyle): Layout {
  const ctx = measurer();
  const content = wrappedContent(s);
  ctx.letterSpacing = `${s.letterSpacing}px`;
  const chars = resolveChars(s);
  const texts = content.split("\n");

  // Runs of characters sharing a style, measured with their own font.
  type Run = { text: string; font: string; color: string; scale: number; underline: boolean; width: number };
  let offset = 0;
  const lineRuns: Run[][] = texts.map((text) => {
    const runs: Run[] = [];
    for (let c = 0; c < text.length; c++) {
      const st = chars[offset + c];
      const font = charFont(s, st);
      const last = runs[runs.length - 1];
      if (last && last.font === font && last.color === st.color && last.underline === st.underline) last.text += text[c];
      else runs.push({ text: text[c], font, color: st.color, scale: st.scale, underline: st.underline, width: 0 });
    }
    offset += text.length + 1;
    for (const r of runs) {
      ctx.font = r.font;
      r.width = ctx.measureText(r.text).width;
    }
    return runs;
  });
  const widths = lineRuns.map((runs) => runs.reduce((w, r) => w + r.width, 0));
  // A line is as tall as its largest text.
  const heights = lineRuns.map((runs) => s.size * s.lineHeight * Math.max(runs.length ? 0 : 1, ...runs.map((r) => r.scale)));
  const lineHeight = s.size * s.lineHeight;
  const blockW = Math.max(1, textOptions.wrapKeepsBoxWidth && s.wrap && s.wrap > 0 ? s.wrap : 0, ...widths);
  const textH = Math.max(lineHeight, heights.reduce((a, b) => a + b, 0));
  const blockH = Math.max(textH, s.boxHeight && s.boxHeight > 0 ? s.boxHeight : 0);
  const maxScale = Math.max(1, ...lineRuns.flat().map((r) => r.scale));
  const shadowReach = s.shadow ? s.shadow.blur * 2 + Math.max(Math.abs(s.shadow.x), Math.abs(s.shadow.y)) : 0;
  const glowReach = s.glow ? s.glow.radius * 1.5 : 0;
  const pad = Math.ceil(Math.max((s.stroke?.width ?? 0) * maxScale, shadowReach, glowReach, s.background?.padding ?? 0, s.size * maxScale * 0.1)) + 2;

  const lines: Layout["lines"] = [];
  const glyphs: Glyph[] = [];
  let word = 0;
  let index = 0;
  let top = pad + (blockH - textH) / 2;
  lineRuns.forEach((runs, i) => {
    const w = widths[i];
    const lineMax = Math.max(1, ...runs.map((r) => r.scale));
    const mid = top + heights[i] / 2;
    top += heights[i];
    let x = pad + (s.align === "left" ? 0 : s.align === "right" ? blockW - w : (blockW - w) / 2);
    const line: Layout["lines"][number] = { runs: [] };
    let prevSpace = true;
    for (const r of runs) {
      // Text is drawn centred on "middle"; shift smaller runs down so baselines line up.
      const y = mid + (lineMax - r.scale) * s.size * 0.35;
      const underline = r.underline ? s.size * r.scale : 0;
      line.runs.push({ text: r.text, x, y, font: r.font, color: r.color, underline });
      ctx.font = r.font;
      for (let c = 0; c < r.text.length; c++) {
        const ch = r.text[c];
        const space = /\s/.test(ch);
        if (!space && prevSpace && glyphs.length) word++;
        prevSpace = space;
        const gx = x + ctx.measureText(r.text.slice(0, c)).width;
        glyphs.push({ ch, x: gx, y, width: ctx.measureText(ch).width, font: r.font, color: r.color, underline, line: i, word, index: index++ });
      }
      x += r.width;
    }
    lines.push(line);
    // A new line always starts a new word.
    prevSpace = true;
  });
  return { width: blockW + pad * 2, height: blockH + pad * 2, pad, lineHeight, lines, glyphs, words: word + 1 };
}

/** Size of a title in project pixels (for the viewer's transform box). */
export function textSize(s: TextStyle): { width: number; height: number; pad: number } {
  const l = layoutText(s);
  return { width: l.width, height: l.height, pad: l.pad };
}

const backOut = (u: number) => {
  const c = 1.70158;
  const v = u - 1;
  return 1 + (c + 1) * v * v * v + c * v * v;
};

/** Visibility 0..1 of unit `i` of `n` when the animation is `u` complete. */
function stagger(kind: TextAnimation, u: number, i: number, n: number): number {
  if (kind === "typewriter") return u * n > i ? 1 : 0;
  const spread = 0.6;
  const start = n > 1 ? (i / (n - 1)) * spread : 0;
  return ease("easeOut", (u - start) / (1 - spread));
}

export interface TextFrame {
  /** Canvas holding the rendered title at `k` × project resolution. */
  canvas: OffscreenCanvas;
  /** Size in project pixels. */
  width: number;
  height: number;
  /** Changes whenever the pixels do, so textures can be cached. */
  key: string;
}

const canvases = new Map<string, OffscreenCanvas>();

/** Glow strength at clip-local time `lt`, and whether it is changing then. */
export function glowStrength(s: TextStyle, lt: number): { strength: number; animating: boolean } {
  const g = s.glow;
  if (!g) return { strength: 0, animating: false };
  const delay = g.delay ?? 0;
  const rise = g.rise ?? 0;
  const u = rise > 0 ? Math.min(1, Math.max(0, (lt - delay) / rise)) : lt >= delay ? 1 : 0;
  const pulse = g.pulse ? 0.7 + 0.3 * Math.cos(Math.max(0, lt - delay - rise) * Math.PI) : 1;
  return { strength: g.strength * ease("easeInOut", u) * pulse, animating: (u > 0 && u < 1) || (!!g.pulse && u > 0) || (delay > 0 && lt < delay + 0.001) };
}

/**
 * Renders a title clip at clip-local time `lt` of a clip `len` seconds long.
 * `k` is the render scale (output pixels per project pixel).
 */
export function renderText(clipId: string, s: TextStyle, lt: number, len: number, k: number): TextFrame {
  const layout = layoutText(s);
  const d = Math.max(0.01, Math.min(s.animDuration, len / 2));
  const uIn = s.animIn === "none" ? 1 : Math.min(1, Math.max(0, lt / d));
  const uOut = s.animOut === "none" ? 1 : Math.min(1, Math.max(0, (len - lt) / d));
  const glow = glowStrength(s, lt);
  const animating = uIn < 1 || uOut < 1 || glow.animating;
  const key = `${JSON.stringify(s)}|${k}|${animating ? lt.toFixed(4) : "static"}`;

  const w = Math.max(1, Math.ceil(layout.width * k));
  const h = Math.max(1, Math.ceil(layout.height * k));
  let canvas = canvases.get(clipId);
  if (!canvas) {
    canvas = new OffscreenCanvas(w, h);
    canvases.set(clipId, canvas);
  }
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.scale(k, k);

  // Block-level animation: the stronger of the in and out effects wins.
  let alpha = 1;
  let scale = 1;
  let blur = 0;
  const block = (kind: TextAnimation, u: number) => {
    if (kind === "fade") alpha = Math.min(alpha, ease("easeOut", u));
    if (kind === "blur") {
      alpha = Math.min(alpha, ease("easeOut", u));
      blur = Math.max(blur, (1 - u) * s.size * 0.25);
    }
    if (kind === "pop") {
      scale = Math.min(scale, Math.max(0, backOut(u)));
      alpha = Math.min(alpha, Math.min(1, u * 3));
    }
  };
  block(s.animIn, uIn);
  block(s.animOut, uOut);

  ctx.save();
  ctx.globalAlpha = alpha;
  if (scale !== 1) {
    ctx.translate(layout.width / 2, layout.height / 2);
    ctx.scale(scale, scale);
    ctx.translate(-layout.width / 2, -layout.height / 2);
  }
  if (blur > 0.1) ctx.filter = `blur(${blur}px)`;

  if (s.background) {
    const bp = s.background.padding;
    ctx.fillStyle = s.background.color;
    ctx.beginPath();
    ctx.roundRect(layout.pad - bp, layout.pad - bp, layout.width - 2 * layout.pad + 2 * bp, layout.height - 2 * layout.pad + 2 * bp, s.background.radius);
    ctx.fill();
  }

  ctx.letterSpacing = `${s.letterSpacing}px`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.lineJoin = "round";

  const drawRun = (text: string, x: number, y: number, font: string, color: string, underline: number) => {
    ctx.font = font;
    // Underline below the baseline (text is drawn centred on "middle"), skipping trailing spaces.
    const line = underline > 0 && text.trim() ? { x, y: y + underline * 0.42, w: ctx.measureText(text.trimEnd()).width, h: Math.max(1, underline * 0.06) } : null;
    if (s.glow && glow.strength > 0) {
      // Blurred copies of the letters in the glow colour; canvas blur ignores the transform, hence × k.
      const g = s.glow;
      const base = ctx.globalAlpha;
      ctx.save();
      ctx.shadowColor = g.color;
      ctx.shadowBlur = g.radius * k;
      ctx.fillStyle = g.color;
      ctx.strokeStyle = g.color;
      ctx.lineWidth = (s.stroke?.width ?? 0) * 2;
      for (let pass = 0; pass < Math.ceil(glow.strength); pass++) {
        ctx.globalAlpha = base * Math.min(1, glow.strength - pass);
        if (s.stroke && s.stroke.width > 0) ctx.strokeText(text, x, y);
        ctx.fillText(text, x, y);
        if (line) ctx.fillRect(line.x, line.y, line.w, line.h);
      }
      ctx.restore();
    }
    ctx.fillStyle = color;
    if (s.shadow) {
      ctx.shadowColor = s.shadow.color;
      ctx.shadowBlur = s.shadow.blur;
      ctx.shadowOffsetX = s.shadow.x;
      ctx.shadowOffsetY = s.shadow.y;
    }
    if (s.stroke && s.stroke.width > 0) {
      ctx.strokeStyle = s.stroke.color;
      ctx.lineWidth = s.stroke.width * 2;
      ctx.strokeText(text, x, y);
      if (line) ctx.strokeRect(line.x, line.y, line.w, line.h);
      ctx.shadowColor = "transparent";
    }
    ctx.fillText(text, x, y);
    if (line) ctx.fillRect(line.x, line.y, line.w, line.h);
    ctx.shadowColor = "transparent";
  };

  const unitIn = UNIT_ANIMATIONS.includes(s.animIn) && uIn < 1;
  const unitOut = UNIT_ANIMATIONS.includes(s.animOut) && uOut < 1;
  if (!unitIn && !unitOut) {
    for (const line of layout.lines) for (const r of line.runs) drawRun(r.text, r.x, r.y, r.font, r.color, r.underline);
  } else {
    const glyphs = layout.glyphs;
    const count = (kind: TextAnimation) =>
      kind === "words" ? layout.words : kind === "slideUp" ? layout.lines.length : glyphs.length;
    const unitOf = (g: Glyph, kind: TextAnimation) => (kind === "words" ? g.word : kind === "slideUp" ? g.line : g.index);
    for (const g of glyphs) {
      if (/\s/.test(g.ch)) continue;
      let v = 1;
      let kind: TextAnimation = "none";
      if (unitIn) {
        const vi = stagger(s.animIn, uIn, unitOf(g, s.animIn), count(s.animIn));
        if (vi < v) [v, kind] = [vi, s.animIn];
      }
      if (unitOut) {
        // Leaving runs in reverse order: the last unit goes first.
        const n = count(s.animOut);
        const vo = stagger(s.animOut, uOut, n - 1 - unitOf(g, s.animOut), n);
        if (vo < v) [v, kind] = [vo, s.animOut];
      }
      if (v <= 0) continue;
      ctx.save();
      ctx.globalAlpha = alpha * Math.min(1, v);
      let dy = 0;
      if (kind === "letters") dy = (1 - v) * s.size * 0.35;
      if (kind === "slideUp") dy = (1 - v) * layout.lineHeight * 0.8;
      ctx.translate(g.x + g.width / 2, g.y + dy);
      if (kind === "words") {
        const sc = 0.5 + 0.5 * Math.max(0, backOut(v));
        ctx.scale(sc, sc);
      }
      drawRun(g.ch, -g.width / 2, 0, g.font, g.color, g.underline);
      ctx.restore();
    }
  }
  ctx.restore();
  return { canvas, width: layout.width, height: layout.height, key };
}

export function forgetText(clipId: string) {
  canvases.delete(clipId);
}
