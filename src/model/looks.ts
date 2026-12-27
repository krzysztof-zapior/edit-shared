// Built-in looks, generated as 3D LUTs so they behave exactly like loaded .cube files.
import type { CubeLut, RGB } from "./grade";

export const BUILTIN_PREFIX = "builtin:";

const clamp = (v: number) => Math.min(1, Math.max(0, v));
const luma = ([r, g, b]: RGB) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const mixRgb = (a: RGB, b: RGB, t: number): RGB => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
/** Smooth S-curve around mid-grey; k > 1 adds contrast. */
const sCurve = (v: number, k: number) => clamp(0.5 + (v - 0.5) * k - (k - 1) * 0.5 * (v - 0.5) * Math.abs(v - 0.5) * 2);
const saturate = (c: RGB, s: number): RGB => mixRgb([luma(c), luma(c), luma(c)], c, s);
/** Lifts blacks and lowers whites (a faded, printed look). */
const fade = (v: number, black: number, white: number) => black + v * (white - black);

const LOOKS = {
  bw: (c: RGB): RGB => {
    const l = luma(c);
    return [l, l, l];
  },
  noir: (c: RGB): RGB => {
    const l = sCurve(clamp(luma(c) * 1.05 - 0.03), 1.45);
    return [l, l, l];
  },
  sepia: (c: RGB): RGB => {
    const l = fade(sCurve(luma(c), 1.08), 0.04, 0.96);
    return [clamp(l * 1.07 + 0.06), clamp(l * 0.88 + 0.03), clamp(l * 0.66)];
  },
  tealOrange: (c: RGB): RGB => {
    const l = luma(c);
    // Teal into the shadows, orange into the highlights and skin tones.
    let o = mixRgb(c, [0.05, 0.45, 0.5], (1 - l) ** 2 * 0.28);
    o = mixRgb(o, [1, 0.62, 0.32], l ** 2 * 0.22);
    o = saturate(o, 1.1);
    return o.map((v) => sCurve(clamp(v), 1.12)) as RGB;
  },
  warmFilm: (c: RGB): RGB => {
    const o: RGB = [c[0] * 1.06 + 0.01, c[1] * 1.01, c[2] * 0.9];
    return saturate(o, 0.92).map((v) => fade(sCurve(clamp(v), 1.1), 0.035, 0.97)) as RGB;
  },
  cool: (c: RGB): RGB => {
    const o: RGB = [c[0] * 0.92, c[1] * 1.0, c[2] * 1.1 + 0.02];
    return saturate(o, 0.85).map((v) => sCurve(clamp(v), 1.08)) as RGB;
  },
  vintage: (c: RGB): RGB => {
    const o = saturate(c, 0.68);
    return [fade(clamp(o[0] * 1.05), 0.09, 0.93), fade(clamp(o[1] * 1.0 + 0.01), 0.08, 0.9), fade(clamp(o[2] * 0.86), 0.1, 0.82)];
  },
  bleach: (c: RGB): RGB => {
    const l = luma(c);
    const o = mixRgb(c, [l, l, l], 0.5);
    return o.map((v) => sCurve(clamp(v), 1.35)) as RGB;
  },
  crossProcess: (c: RGB): RGB => [sCurve(c[0], 1.4), sCurve(clamp(c[1] * 1.05), 1.15), clamp(0.18 + c[2] * 0.62)],
} satisfies Record<string, (c: RGB) => RGB>;

export type LookId = keyof typeof LOOKS;
export const LOOK_IDS = Object.keys(LOOKS) as LookId[];

export const lookPath = (id: LookId) => BUILTIN_PREFIX + id;
export const isBuiltinLook = (path: string) => path.startsWith(BUILTIN_PREFIX);

/** The colour transform of a built-in look (also used for gallery thumbnails). */
export function lookFunction(path: string): ((c: RGB) => RGB) | undefined {
  return LOOKS[path.slice(BUILTIN_PREFIX.length) as LookId];
}

/** Bakes a built-in look into a 3D LUT of `size`³ entries. */
export function bakeLook(path: string, size = 33): CubeLut {
  const fn = lookFunction(path);
  if (!fn) throw new Error(`Unknown built-in look: ${path}`);
  const data = new Float32Array(size ** 3 * 4);
  let i = 0;
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        const out = fn([r / (size - 1), g / (size - 1), b / (size - 1)]);
        data[i++] = clamp(out[0]);
        data[i++] = clamp(out[1]);
        data[i++] = clamp(out[2]);
        data[i++] = 1;
      }
    }
  }
  return { size, data, title: path.slice(BUILTIN_PREFIX.length) };
}
