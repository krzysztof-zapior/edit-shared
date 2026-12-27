// Colour grading: data model, curve baking, .cube parsing and a CPU reference of
// the GPU grade (used by tests; the shader in engine/shaders.ts must match it).

/** Colour-wheel puck (x = Cb, y = Cr direction, within the unit disc) plus master level. */
export interface Wheel {
  x: number;
  y: number;
  m: number;
}

export type CurvePoint = [number, number];
export type CurveChannel = "master" | "r" | "g" | "b";

export interface Grade {
  /** Stops. */
  exposure: number;
  /** 1 = neutral. */
  contrast: number;
  /** Level contrast pivots around. */
  pivot: number;
  /** 1 = neutral, 0 = black and white. */
  saturation: number;
  /** -100 (cool) … 100 (warm). */
  temperature: number;
  /** -100 (green) … 100 (magenta). */
  tint: number;
  lift: Wheel;
  gamma: Wheel;
  gain: Wheel;
  offset: Wheel;
  curves: Record<CurveChannel, CurvePoint[]>;
  lut: { path: string; name: string; intensity: number } | null;
}

const ZERO_WHEEL: Wheel = { x: 0, y: 0, m: 0 };
const LINE: CurvePoint[] = [
  [0, 0],
  [1, 1],
];

export function neutralGrade(): Grade {
  return {
    exposure: 0,
    contrast: 1,
    pivot: 0.435,
    saturation: 1,
    temperature: 0,
    tint: 0,
    lift: { ...ZERO_WHEEL },
    gamma: { ...ZERO_WHEEL },
    gain: { ...ZERO_WHEEL },
    offset: { ...ZERO_WHEEL },
    curves: { master: structuredClone(LINE), r: structuredClone(LINE), g: structuredClone(LINE), b: structuredClone(LINE) },
    lut: null,
  };
}

const isLine = (pts: CurvePoint[]) => pts.length === 2 && pts[0][0] === 0 && pts[0][1] === 0 && pts[1][0] === 1 && pts[1][1] === 1;
const wheelZero = (w: Wheel) => !w.x && !w.y && !w.m;

export function curvesAreNeutral(g: Grade) {
  return isLine(g.curves.master) && isLine(g.curves.r) && isLine(g.curves.g) && isLine(g.curves.b);
}

/** True when the grade changes nothing (so rendering can skip it). */
export function isNeutral(g: Grade | undefined): boolean {
  if (!g) return true;
  return (
    !g.exposure &&
    g.contrast === 1 &&
    g.saturation === 1 &&
    !g.temperature &&
    !g.tint &&
    wheelZero(g.lift) &&
    wheelZero(g.gamma) &&
    wheelZero(g.gain) &&
    wheelZero(g.offset) &&
    curvesAreNeutral(g) &&
    !g.lut
  );
}

export type RGB = [number, number, number];

/** Direction of a puck as an RGB offset (BT.709 Cb/Cr → RGB with zero luma). */
export function wheelChroma(w: Wheel): RGB {
  const cb = w.x;
  const cr = w.y;
  return [1.5748 * cr, -0.1873 * cb - 0.4681 * cr, 1.8556 * cb];
}

/** How strongly each wheel's puck moves colour. */
const WHEEL_STRENGTH = { lift: 0.25, gamma: 0.5, gain: 0.5, offset: 0.2 };

export interface GradeParams {
  exposure: number;
  wb: RGB;
  lift: RGB;
  gamma: RGB;
  gain: RGB;
  offset: RGB;
  contrast: number;
  pivot: number;
  saturation: number;
}

/** White balance as luminance-preserving channel gains. */
export function whiteBalance(temperature: number, tint: number): RGB {
  const t = temperature / 100;
  const m = tint / 100;
  const wb: RGB = [1 + 0.3 * t + 0.1 * m, 1 - 0.2 * m, 1 - 0.3 * t + 0.1 * m];
  const luma = 0.2126 * wb[0] + 0.7152 * wb[1] + 0.0722 * wb[2];
  return wb.map((v) => v / luma) as RGB;
}

/** Shader-ready numbers for a grade. */
export function gradeParams(g: Grade): GradeParams {
  const add = (w: Wheel, k: number, base: number): RGB => {
    const c = wheelChroma(w);
    return [base + w.m + k * c[0], base + w.m + k * c[1], base + w.m + k * c[2]];
  };
  return {
    exposure: g.exposure,
    wb: whiteBalance(g.temperature, g.tint),
    lift: add(g.lift, WHEEL_STRENGTH.lift, 0),
    gamma: add(g.gamma, WHEEL_STRENGTH.gamma, 1).map((v) => Math.max(0.1, v)) as RGB,
    gain: add(g.gain, WHEEL_STRENGTH.gain, 1).map((v) => Math.max(0, v)) as RGB,
    offset: add(g.offset, WHEEL_STRENGTH.offset, 0),
    contrast: g.contrast,
    pivot: g.pivot,
    saturation: g.saturation,
  };
}

/**
 * Monotone cubic interpolation (Fritsch–Carlson) through the points, sampled at
 * 256 evenly spaced inputs. Monotone curves never overshoot between points.
 */
export function bakeCurve(points: CurvePoint[], samples = 256): Float32Array {
  const pts = [...points].sort((a, b) => a[0] - b[0]);
  const n = pts.length;
  const out = new Float32Array(samples);
  if (n === 0) {
    for (let i = 0; i < samples; i++) out[i] = i / (samples - 1);
    return out;
  }
  if (n === 1) return out.fill(pts[0][1]);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / Math.max(1e-9, xs[i + 1] - xs[i]));
  const m: number[] = [d[0]];
  for (let i = 1; i < n - 1; i++) m.push(d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2);
  m.push(d[n - 2]);
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = m[i] / d[i];
    const b = m[i + 1] / d[i];
    const s = a * a + b * b;
    if (s > 9) {
      const tau = 3 / Math.sqrt(s);
      m[i] = tau * a * d[i];
      m[i + 1] = tau * b * d[i];
    }
  }
  for (let k = 0; k < samples; k++) {
    const x = k / (samples - 1);
    let v: number;
    if (x <= xs[0]) v = ys[0];
    else if (x >= xs[n - 1]) v = ys[n - 1];
    else {
      let i = 0;
      while (x > xs[i + 1]) i++;
      const h = xs[i + 1] - xs[i];
      const t = (x - xs[i]) / h;
      const t2 = t * t;
      const t3 = t2 * t;
      v = (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
    }
    out[k] = Math.min(1, Math.max(0, v));
  }
  return out;
}

/** 256×1 RGBA table: each channel's curve applied after the master curve. */
export function curvesTable(curves: Grade["curves"]): Uint8Array<ArrayBuffer> {
  const master = bakeCurve(curves.master);
  const ch = [bakeCurve(curves.r), bakeCurve(curves.g), bakeCurve(curves.b)];
  const table = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const mi = Math.round(master[i] * 255);
    for (let c = 0; c < 3; c++) table[i * 4 + c] = Math.round(ch[c][mi] * 255);
    table[i * 4 + 3] = 255;
  }
  return table;
}

export interface CubeLut {
  size: number;
  /** RGBA floats, red index fastest, then green, then blue (matches a 3D texture). */
  data: Float32Array<ArrayBuffer>;
  title: string;
}

/** Parses a .cube 3D LUT. */
export function parseCube(text: string): CubeLut {
  let size = 0;
  let title = "";
  let min: RGB = [0, 0, 0];
  let max: RGB = [1, 1, 1];
  const values: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const [key, ...rest] = line.split(/\s+/);
    if (key === "TITLE") title = line.slice(5).trim().replace(/^"|"$/g, "");
    else if (key === "LUT_3D_SIZE") size = Number(rest[0]);
    else if (key === "LUT_1D_SIZE") throw new Error("1D LUTs are not supported; use a 3D .cube file.");
    else if (key === "DOMAIN_MIN") min = rest.map(Number) as RGB;
    else if (key === "DOMAIN_MAX") max = rest.map(Number) as RGB;
    else if (/^[-+.\d]/.test(key)) values.push(Number(key), Number(rest[0]), Number(rest[1]));
  }
  if (size < 2 || size > 256) throw new Error("Missing or invalid LUT_3D_SIZE.");
  if (values.length !== size ** 3 * 3) throw new Error(`Expected ${size ** 3} entries, found ${values.length / 3}.`);
  const data = new Float32Array(size ** 3 * 4);
  for (let i = 0; i < size ** 3; i++) {
    for (let c = 0; c < 3; c++) data[i * 4 + c] = (values[i * 3 + c] - min[c]) / (max[c] - min[c] || 1);
    data[i * 4 + 3] = 1;
  }
  return { size, data, title };
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/**
 * CPU reference of the shader's grade, without the LUT. Input and output are
 * display-referred RGB in 0..1.
 */
export function applyGrade(g: Grade, rgb: RGB): RGB {
  const p = gradeParams(g);
  const e = Math.pow(2, p.exposure);
  let c = rgb.map((v, i) => v * e * p.wb[i]) as RGB;
  c = c.map((v, i) => v * p.gain[i] + p.lift[i] * (1 - v)) as RGB;
  c = c.map((v, i) => Math.pow(Math.max(v, 0), 1 / p.gamma[i]) + p.offset[i]) as RGB;
  c = c.map((v) => (v - p.pivot) * p.contrast + p.pivot) as RGB;
  const l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  c = c.map((v) => clamp01(l + (v - l) * p.saturation)) as RGB;
  if (!curvesAreNeutral(g)) {
    const table = curvesTable(g.curves);
    c = c.map((v, i) => table[Math.round(v * 255) * 4 + i] / 255) as RGB;
  }
  return c;
}
