// Mixed styling inside one title (Text+): spans override colour, typeface,
// weight, italics and size for character ranges of the content.
import type { TextSpan, TextStyle } from "./types";

/** What a span can change. `scale` multiplies the title's font size. */
export type SpanStyle = Pick<TextSpan, "color" | "weight" | "italic" | "underline" | "font" | "scale">;

export interface ResolvedChar {
  color: string;
  weight: number;
  italic: boolean;
  underline: boolean;
  font: string;
  scale: number;
}

const KEYS = ["color", "weight", "italic", "underline", "font", "scale"] as const;

/** Per-character overrides (only the fields a span sets). Later spans win. */
function overrides(s: TextStyle): SpanStyle[] {
  const out: SpanStyle[] = Array.from({ length: s.content.length }, () => ({}));
  for (const sp of s.spans ?? []) {
    for (let i = Math.max(0, sp.from); i < Math.min(sp.to, out.length); i++) {
      for (const k of KEYS) if (sp[k] !== undefined) (out[i] as Record<string, unknown>)[k] = sp[k];
    }
  }
  return out;
}

/** Turns per-character overrides back into the fewest spans. */
function encode(chars: SpanStyle[]): TextSpan[] | undefined {
  const spans: TextSpan[] = [];
  const same = (a: SpanStyle, b: SpanStyle) => KEYS.every((k) => a[k] === b[k]);
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (KEYS.every((k) => c[k] === undefined)) continue;
    const last = spans[spans.length - 1];
    if (last && last.to === i && same(last, c)) last.to = i + 1;
    else spans.push({ from: i, to: i + 1, ...c });
  }
  return spans.length ? spans : undefined;
}

/** The final look of every character of the content. */
export function resolveChars(s: TextStyle): ResolvedChar[] {
  return overrides(s).map((o) => ({
    color: o.color ?? s.color,
    weight: o.weight ?? s.weight,
    italic: o.italic ?? s.italic,
    underline: o.underline ?? !!s.underline,
    font: o.font ?? s.font,
    scale: o.scale ?? 1,
  }));
}

/** Spans after styling characters `from..to`; `undefined` fields are cleared back to the title's style. */
export function styleRange(s: TextStyle, from: number, to: number, patch: Partial<Record<keyof SpanStyle, unknown>>): TextSpan[] | undefined {
  const chars = overrides(s);
  for (let i = Math.max(0, from); i < Math.min(to, chars.length); i++) {
    for (const k of KEYS) {
      if (!(k in patch)) continue;
      const v = patch[k];
      if (v === undefined) delete chars[i][k];
      else (chars[i] as Record<string, unknown>)[k] = v;
    }
  }
  return encode(chars);
}

/** Spans with every override in `from..to` removed. */
export function clearRange(s: TextStyle, from: number, to: number): TextSpan[] | undefined {
  return styleRange(s, from, to, { color: undefined, weight: undefined, italic: undefined, underline: undefined, font: undefined, scale: undefined });
}

/**
 * Keeps spans on the same characters after the content was edited: the common
 * start and end stay put, and typed text takes the style of the character before it.
 */
export function remapSpans(s: TextStyle, next: string): TextSpan[] | undefined {
  if (!s.spans?.length) return s.spans;
  const prev = s.content;
  let a = 0;
  while (a < prev.length && a < next.length && prev[a] === next[a]) a++;
  let b = 0;
  while (b < prev.length - a && b < next.length - a && prev[prev.length - 1 - b] === next[next.length - 1 - b]) b++;
  const chars = overrides(s);
  const inherit = a > 0 ? chars[a - 1] : {};
  const inserted = Array.from({ length: next.length - a - b }, () => ({ ...inherit }));
  return encode([...chars.slice(0, a), ...inserted, ...chars.slice(prev.length - b)]);
}
