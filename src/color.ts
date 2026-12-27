// Conversions between CSS colours and the hex + opacity pairs the UI edits.

export interface ColorParts {
  /** #rrggbb */
  hex: string;
  /** 0..1 */
  alpha: number;
}

const toHex = (n: number) =>
  Math.round(Math.min(255, Math.max(0, n)))
    .toString(16)
    .padStart(2, "0");

export function parseColor(css: string): ColorParts {
  const s = css.trim();
  const rgba = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i);
  if (rgba) {
    return { hex: `#${toHex(+rgba[1])}${toHex(+rgba[2])}${toHex(+rgba[3])}`, alpha: rgba[4] !== undefined ? +rgba[4] : 1 };
  }
  const hex = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
  if (hex) {
    let h = hex[1];
    if (h.length === 3) h = [...h].map((c) => c + c).join("");
    const alpha = h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1;
    return { hex: `#${h.slice(0, 6).toLowerCase()}`, alpha };
  }
  return { hex: "#ffffff", alpha: 1 };
}

export function formatColor({ hex, alpha }: ColorParts): string {
  if (alpha >= 1) return hex;
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${Math.round(Math.max(0, alpha) * 1000) / 1000})`;
}
