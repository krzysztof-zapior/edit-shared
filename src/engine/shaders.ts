// GLSL for the WebGL compositor. Colours are premultiplied alpha throughout.
import type { TransitionKind } from "../model/project";

/** Unit quad (0..1) mapped by a 3×3 matrix; v_uv runs top-down like image rows. */
export const VERTEX = `#version 300 es
layout(location = 0) in vec2 a_pos;
uniform mat3 u_matrix;
out vec2 v_uv;
void main() {
  vec3 p = u_matrix * vec3(a_pos, 1.0);
  gl_Position = vec4(p.xy, 0.0, 1.0);
  v_uv = a_pos;
}`;

/**
 * Draws a texture, optionally colour-graded. u_flip is set for framebuffer
 * textures, which are stored bottom-up. The grade mirrors applyGrade() in
 * model/grade.ts step for step.
 */
export const LAYER = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform float u_alpha;
uniform bool u_flip;
/** Visible part of the texture (x0, y0, x1, y1 in its uv, top-down); the rest is cropped away. */
uniform vec4 u_crop;

uniform bool u_grade;
uniform float u_splitX;
uniform float u_exposure;
uniform vec3 u_wb;
uniform vec3 u_lift;
uniform vec3 u_gamma;
uniform vec3 u_gain;
uniform vec3 u_offset;
uniform float u_contrast;
uniform float u_pivot;
uniform float u_sat;
uniform bool u_hasCurves;
uniform sampler2D u_curves;
uniform float u_lutMix;
uniform float u_lutSize;
uniform sampler3D u_lut;
out vec4 outColor;

vec3 grade(vec3 c) {
  c *= exp2(u_exposure) * u_wb;
  c = c * u_gain + u_lift * (1.0 - c);
  c = pow(max(c, 0.0), 1.0 / u_gamma) + u_offset;
  c = (c - u_pivot) * u_contrast + u_pivot;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = clamp(mix(vec3(l), c, u_sat), 0.0, 1.0);
  if (u_hasCurves) {
    // Sample texel centres so 0 and 1 map to the first and last table entries.
    vec3 k = c * (255.0 / 256.0) + 0.5 / 256.0;
    c = vec3(texture(u_curves, vec2(k.r, 0.5)).r, texture(u_curves, vec2(k.g, 0.5)).g, texture(u_curves, vec2(k.b, 0.5)).b);
  }
  if (u_lutMix > 0.0) {
    vec3 k = c * ((u_lutSize - 1.0) / u_lutSize) + 0.5 / u_lutSize;
    c = mix(c, texture(u_lut, k).rgb, u_lutMix);
  }
  return c;
}

void main() {
  vec2 uv = u_flip ? vec2(v_uv.x, 1.0 - v_uv.y) : v_uv;
  vec4 t = texture(u_tex, uv);
  // Grading works on straight colour; textures are premultiplied.
  if (u_grade && gl_FragCoord.x >= u_splitX && t.a > 0.0) t.rgb = grade(t.rgb / t.a) * t.a;
  // Crop, with a one-pixel soft edge so it doesn't stair-step when rotated.
  vec2 inside = min(uv - u_crop.xy, u_crop.zw - uv) / max(fwidth(uv), vec2(1e-6));
  float keep = clamp(inside.x + 0.5, 0.0, 1.0) * clamp(inside.y + 0.5, 0.0, 1.0);
  outColor = t * u_alpha * keep;
}`;

/** 9-tap separable Gaussian, used for the blurred-background reframe. */
export const BLUR = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform vec2 u_step;
out vec4 outColor;
void main() {
  vec2 uv = vec2(v_uv.x, 1.0 - v_uv.y);
  float w[5] = float[](0.227027, 0.1945946, 0.1216216, 0.054054, 0.016216);
  vec4 c = texture(u_tex, uv) * w[0];
  for (int i = 1; i < 5; i++) {
    c += texture(u_tex, uv + u_step * float(i)) * w[i];
    c += texture(u_tex, uv - u_step * float(i)) * w[i];
  }
  outColor = c;
}`;

/**
 * Censor: a processed (blurred or pixelated) copy of the frame shown only inside a
 * window (rect or ellipse, soft edge). The copy is sampled where the pixel is on screen;
 * v_uv runs across the window for its mask.
 */
export const REGION = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform vec2 u_size;
uniform bool u_ellipse;
/** Soft edge as fractions of the window's width and height. */
uniform vec2 u_feather;
uniform float u_alpha;
out vec4 outColor;
void main() {
  vec4 c = texture(u_tex, gl_FragCoord.xy / u_size);
  float m;
  if (u_ellipse) {
    float f = max(max(u_feather.x, u_feather.y) * 2.0, 0.002);
    m = 1.0 - smoothstep(1.0 - f, 1.0, length((v_uv - 0.5) * 2.0));
  } else {
    vec2 e = min(v_uv, 1.0 - v_uv);
    m = smoothstep(0.0, max(u_feather.x, 0.001), e.x) * smoothstep(0.0, max(u_feather.y, 0.001), e.y);
  }
  outColor = c * m * u_alpha;
}`;

/**
 * Focus: a blurred copy of the frame shown everywhere except inside a mask (its alpha),
 * tinted by `u_dim` (straight colour, alpha = how much). Both textures are frame-sized.
 */
export const FOCUS = `#version 300 es
precision highp float;
uniform sampler2D u_tex;
uniform sampler2D u_mask;
uniform vec2 u_size;
uniform vec4 u_dim;
uniform float u_alpha;
out vec4 outColor;
void main() {
  vec2 uv = gl_FragCoord.xy / u_size;
  vec4 c = texture(u_tex, uv);
  c.rgb = mix(c.rgb, u_dim.rgb * c.a, u_dim.a);
  outColor = c * (1.0 - texture(u_mask, uv).a) * u_alpha;
}`;

/**
 * Each transition defines vec4 transition(vec2 uv) using getFrom/getTo, progress
 * (0..1) and ratio (width / height). uv has its origin at the bottom-left.
 */
const TRANSITIONS: Record<TransitionKind, string> = {
  dissolve: `vec4 transition(vec2 uv) { return mix(getFrom(uv), getTo(uv), progress); }`,

  dipBlack: `vec4 transition(vec2 uv) {
    vec4 c = vec4(0.0, 0.0, 0.0, 1.0);
    return progress < 0.5 ? mix(getFrom(uv), c, progress * 2.0) : mix(c, getTo(uv), progress * 2.0 - 1.0);
  }`,

  dipWhite: `vec4 transition(vec2 uv) {
    vec4 c = vec4(1.0);
    return progress < 0.5 ? mix(getFrom(uv), c, progress * 2.0) : mix(c, getTo(uv), progress * 2.0 - 1.0);
  }`,

  wipeLeft: `vec4 transition(vec2 uv) {
    float e = 0.02;
    float m = smoothstep(1.0 - progress * (1.0 + e) - e, 1.0 - progress * (1.0 + e), uv.x);
    return mix(getFrom(uv), getTo(uv), m);
  }`,

  wipeRight: `vec4 transition(vec2 uv) {
    float e = 0.02;
    float m = 1.0 - smoothstep(progress * (1.0 + e) - e, progress * (1.0 + e), uv.x);
    return mix(getFrom(uv), getTo(uv), m);
  }`,

  wipeUp: `vec4 transition(vec2 uv) {
    float e = 0.02;
    float m = 1.0 - smoothstep(progress * (1.0 + e) - e, progress * (1.0 + e), uv.y);
    return mix(getFrom(uv), getTo(uv), m);
  }`,

  wipeDown: `vec4 transition(vec2 uv) {
    float e = 0.02;
    float m = smoothstep(1.0 - progress * (1.0 + e) - e, 1.0 - progress * (1.0 + e), uv.y);
    return mix(getFrom(uv), getTo(uv), m);
  }`,

  pushLeft: `vec4 transition(vec2 uv) {
    float p = smoothstep(0.0, 1.0, progress);
    float x = uv.x + p;
    return x < 1.0 ? getFrom(vec2(x, uv.y)) : getTo(vec2(x - 1.0, uv.y));
  }`,

  pushRight: `vec4 transition(vec2 uv) {
    float p = smoothstep(0.0, 1.0, progress);
    float x = uv.x - p;
    return x >= 0.0 ? getFrom(vec2(x, uv.y)) : getTo(vec2(x + 1.0, uv.y));
  }`,

  // uv.y grows upwards: pushing up moves the old picture off the top, the new one comes from below.
  pushUp: `vec4 transition(vec2 uv) {
    float p = smoothstep(0.0, 1.0, progress);
    float y = uv.y - p;
    return y >= 0.0 ? getFrom(vec2(uv.x, y)) : getTo(vec2(uv.x, y + 1.0));
  }`,

  pushDown: `vec4 transition(vec2 uv) {
    float p = smoothstep(0.0, 1.0, progress);
    float y = uv.y + p;
    return y < 1.0 ? getFrom(vec2(uv.x, y)) : getTo(vec2(uv.x, y - 1.0));
  }`,

  slideUp: `vec4 transition(vec2 uv) {
    float p = smoothstep(0.0, 1.0, progress);
    return uv.y < p ? getTo(vec2(uv.x, uv.y + 1.0 - p)) : getFrom(uv);
  }`,

  zoom: `vec4 transition(vec2 uv) {
    float p = smoothstep(0.0, 1.0, progress);
    vec2 c = vec2(0.5);
    vec4 a = getFrom(c + (uv - c) / (1.0 + p * 2.0));
    vec4 b = getTo(c + (uv - c) / (0.4 + 0.6 * p));
    return mix(a, b, smoothstep(0.35, 0.65, progress));
  }`,

  circle: `vec4 transition(vec2 uv) {
    vec2 d = (uv - 0.5) * vec2(ratio, 1.0);
    float r = length(vec2(ratio, 1.0) * 0.5) * progress * 1.02;
    return mix(getTo(uv), getFrom(uv), smoothstep(r - 0.01, r, length(d)));
  }`,

  radial: `vec4 transition(vec2 uv) {
    vec2 d = uv - 0.5;
    float a = (atan(d.x, d.y) + 3.14159265) / 6.2831853;
    return mix(getFrom(uv), getTo(uv), 1.0 - smoothstep(progress - 0.01, progress, a));
  }`,

  blur: `vec4 blurred(bool from, vec2 uv, float r) {
    vec4 c = vec4(0.0);
    for (int x = -2; x <= 2; x++)
      for (int y = -2; y <= 2; y++) {
        vec2 o = vec2(float(x), float(y)) * r * vec2(1.0 / ratio, 1.0);
        c += from ? getFrom(uv + o) : getTo(uv + o);
      }
    return c / 25.0;
  }
  vec4 transition(vec2 uv) {
    float r = sin(progress * 3.14159265) * 0.012;
    return mix(blurred(true, uv, r), blurred(false, uv, r), smoothstep(0.3, 0.7, progress));
  }`,

  pixelate: `vec4 transition(vec2 uv) {
    float s = min(progress, 1.0 - progress) * 2.0;
    float n = mix(1200.0, 14.0, s * s);
    vec2 cells = vec2(n * ratio, n);
    vec2 q = (floor(uv * cells) + 0.5) / cells;
    return mix(getFrom(q), getTo(q), smoothstep(0.4, 0.6, progress));
  }`,
};

export function transitionShader(kind: TransitionKind) {
  return `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_from;
uniform sampler2D u_to;
uniform float progress;
uniform float ratio;
out vec4 outColor;
vec4 getFrom(vec2 uv) { return texture(u_from, clamp(uv, 0.0, 1.0)); }
vec4 getTo(vec2 uv) { return texture(u_to, clamp(uv, 0.0, 1.0)); }
${TRANSITIONS[kind]}
void main() {
  outColor = transition(vec2(v_uv.x, 1.0 - v_uv.y));
}`;
}

/**
 * Packs the rendered frame (u_src, bottom-up) into planar YUV 4:2:0 (BT.709, TV range),
 * four bytes per RGBA texel, laid out so a plain read gives FFmpeg's yuv420p top-down:
 * rows 0..H-1 the Y plane, then H/4 rows holding two U rows each, then the same for V.
 */
export const YUV420 = `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform ivec2 u_size;
out vec4 outColor;

vec3 px(int x, int y) {
  // Image row y counted from the top.
  return texelFetch(u_src, ivec2(x, u_size.y - 1 - y), 0).rgb;
}
float luma(vec3 c) { return (16.0 + 219.0 * dot(c, vec3(0.2126, 0.7152, 0.0722))) / 255.0; }
vec2 chroma(int cx, int cy) {
  vec3 c = (px(2 * cx, 2 * cy) + px(2 * cx + 1, 2 * cy) + px(2 * cx, 2 * cy + 1) + px(2 * cx + 1, 2 * cy + 1)) * 0.25;
  float u = 128.0 + 224.0 * dot(c, vec3(-0.114572, -0.385428, 0.5));
  float v = 128.0 + 224.0 * dot(c, vec3(0.5, -0.454153, -0.045847));
  return vec2(u, v) / 255.0;
}

void main() {
  ivec2 o = ivec2(gl_FragCoord.xy);
  int w = u_size.x;
  int h = u_size.y;
  if (o.y < h) {
    int x = o.x * 4;
    outColor = vec4(luma(px(x, o.y)), luma(px(x + 1, o.y)), luma(px(x + 2, o.y)), luma(px(x + 3, o.y)));
    return;
  }
  int k = o.y - h;
  bool isV = k >= h / 4;
  if (isV) k -= h / 4;
  // Each texel row holds two chroma rows of w/2 bytes (w/8 texels each).
  int half_ = w / 8;
  int cy = 2 * k + (o.x >= half_ ? 1 : 0);
  int cx = (o.x >= half_ ? o.x - half_ : o.x) * 4;
  int comp = isV ? 1 : 0;
  outColor = vec4(chroma(cx, cy)[comp], chroma(cx + 1, cy)[comp], chroma(cx + 2, cy)[comp], chroma(cx + 3, cy)[comp]);
}
`;
