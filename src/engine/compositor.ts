// WebGL2 compositor shared by the preview and the exporter, so both match exactly.
import { animatedValue, resolveTransform } from "../model/animation";
import { curvesAreNeutral, curvesTable, gradeParams, isNeutral, type Grade } from "../model/grade";
import { lutIfLoaded } from "./luts";
import { findMedia, tracksOf } from "../model/ops";
import { trackLayerAt } from "../model/transitions";
import { effectMotion, flashAlpha, lookAmount } from "../model/effects";
import { clipSourceAt } from "../model/retime";
import { clipEnd, isGenerated } from "../model/time";
import { TRANSITION_KINDS, type Clip, type Crop, type MediaItem, type Project, type TransitionKind } from "../model/project";
import { BLUR, FOCUS, LAYER, REGION, VERTEX, transitionShader, YUV420 } from "./shaders";
import { renderShape, renderSpotlight, shapeProgress } from "./shapes";
import { focusAlpha } from "./sketch";
import { renderText, textSize } from "./text";
import { parseColor } from "../color";

export const sourceTime = (clip: Clip, t: number) => clipSourceAt(clip, t);

export const isActiveAt = (clip: Clip, t: number) => t >= clip.start - 1e-9 && t < clipEnd(clip) - 1e-9;

/**
 * A clip's crop (fractions cut from each edge as shown) as the visible rect in its texture's
 * uv: decoded phone frames are stored unrotated and turned when drawn, so the edges rotate.
 */
export function cropRect(crop: Crop | undefined, turn: number): [number, number, number, number] {
  if (!crop) return [0, 0, 1, 1];
  // Shown edges in order left, top, right, bottom; turning by 90° moves each to the next.
  const shown = [crop.left, crop.top, crop.right, crop.bottom];
  const steps = ((Math.round(turn / 90) % 4) + 4) % 4;
  const [l, t, r, b] = [0, 1, 2, 3].map((i) => shown[(i - steps + 4) % 4]);
  return [l, t, 1 - r, 1 - b];
}

/** Clips that change the picture under them rather than adding their own. */
const readsBack = (clip: Clip) => clip.shape?.kind === "censor" || clip.shape?.kind === "focus";

/** Scale that letterboxes ("fit") or crops ("fill") a source into the frame. */
export function baseFit(sw: number, sh: number, fw: number, fh: number, mode: "fit" | "fill" = "fit") {
  return mode === "fill" ? Math.max(fw / sw, fh / sh) : Math.min(fw / sw, fh / sh);
}

/** How the timeline frame is placed into an output of different proportions. */
export type Reframe = "fit" | "fill" | "blur";

export interface OutputFormat {
  width: number;
  height: number;
  reframe: Reframe;
  /** -1..1: which part of the frame "fill" keeps (left/top … right/bottom). */
  offset: number;
}

export interface SourceNeed {
  clip: Clip;
  media: MediaItem;
  /** Source time to show, clamped to the media (handles are held at their last frame). */
  time: number;
}

const HOLD = 0.001;

/** Video frames the compositor will ask for at time `t`, including both sides of transitions. */
/** Source time of the frame a clip shows at timeline time `t` (held on the last frame past the media's end). */
export function frameTime(clip: Clip, media: MediaItem, t: number): number {
  return Math.min(Math.max(0, sourceTime(clip, t)), Math.max(0, media.duration - HOLD));
}

export function sourcesAt(p: Project, t: number): SourceNeed[] {
  const needs: SourceNeed[] = [];
  const add = (clip: Clip) => {
    const media = findMedia(p, clip.mediaId);
    if (!media || media.kind !== "video" || media.status === "error") return;
    needs.push({ clip, media, time: frameTime(clip, media, t) });
  };
  for (const track of tracksOf(p, "video")) {
    if (track.hidden) continue;
    const layer = trackLayerAt(p, track, t);
    if (layer?.kind === "clip") add(layer.clip);
    else if (layer?.kind === "transition") {
      add(layer.from);
      add(layer.to);
    }
  }
  return needs;
}

/** A decoded picture: a media element, an exact WebCodecs frame, or a small copy of one (reverse playback). */
/** A canvas is taken as a finished picture: it is uploaded once, so draw a new one to change it. */
export type Drawable = HTMLVideoElement | HTMLImageElement | VideoFrame | ImageBitmap | HTMLCanvasElement | OffscreenCanvas;

export interface RenderOptions {
  /** Decoded picture for a media clip showing source time `time`, or null if it is not ready. */
  resolve: (clip: Clip, media: MediaItem, time: number) => Drawable | null;
  /** Draws a "media offline" frame for missing sources (preview only). */
  showOffline?: boolean;
  /**
   * Rotation (degrees, counter-clockwise, as in the file's metadata) to apply to decoded
   * frames and copies of a clip; media elements are already upright.
   */
  rotation?: (clip: Clip) => number;
  /** Identifies the frame a copy (ImageBitmap) holds, so its texture is uploaded once. */
  stamp?: (clip: Clip, bmp: ImageBitmap) => number;
  /** Place the timeline into a different output size/shape. */
  output?: OutputFormat;
  /** Colour grades: applied (default), bypassed, or only on the right half (before/after). */
  gradeMode?: "on" | "off" | "split";
  /** Colour of the empty frame, premultiplied RGBA 0…1. Black when not given. */
  background?: [number, number, number, number];
}

interface Target {
  fb: WebGLFramebuffer | null;
  tex: WebGLTexture | null;
  w: number;
  h: number;
}

interface CachedTexture {
  tex: WebGLTexture;
  key: string;
  w: number;
  h: number;
  mips: boolean;
}

type Mat3 = Float32Array;

/** Matrix mapping the unit quad to a rotated, scaled rectangle centred at (cx, cy) in pixels (y down). */
function quadMatrix(cx: number, cy: number, w: number, h: number, rotDeg: number, tw: number, th: number): Mat3 {
  const r = (rotDeg * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  // Pixel position of unit point (u, v): centre + R · ((u - 0.5)·w, (v - 0.5)·h)
  const ax = cos * w;
  const ay = sin * w;
  const bx = -sin * h;
  const by = cos * h;
  const ox = cx - 0.5 * ax - 0.5 * bx;
  const oy = cy - 0.5 * ay - 0.5 * by;
  // Pixels → clip space: x' = 2x/tw - 1, y' = 1 - 2y/th (column-major)
  const sx = 2 / tw;
  const sy = -2 / th;
  return new Float32Array([ax * sx, ay * sy, 0, bx * sx, by * sy, 0, ox * sx - 1, oy * sy + 1, 1]);
}

const fullFrame = (w: number, h: number) => quadMatrix(w / 2, h / 2, w, h, 0, w, h);

let offscreenWebgl2: boolean | null = null;

/**
 * A canvas for a Compositor that renders off screen (export, stills, probes).
 *
 * Chromium (WebView2, Tauri on Windows) gives an OffscreenCanvas a WebGL2 context; WebKit
 * (WebKitGTK on Linux) only offers 2D there, while a regular canvas element does get WebGL2
 * even when it is not in the document. So an OffscreenCanvas is used where it works, and
 * a detached canvas element everywhere else.
 */
export function renderCanvas(width: number, height: number): HTMLCanvasElement | OffscreenCanvas {
  if (offscreenWebgl2 === null) {
    try {
      const gl = new OffscreenCanvas(1, 1).getContext("webgl2");
      offscreenWebgl2 = !!gl;
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
    } catch {
      offscreenWebgl2 = false;
    }
  }
  if (offscreenWebgl2) return new OffscreenCanvas(width, height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

export class Compositor {
  readonly gl: WebGL2RenderingContext;
  private layerProg: WebGLProgram;
  private blurProg: WebGLProgram;
  private regionProg: WebGLProgram;
  private focusProg: WebGLProgram | null = null;
  private yuvProg: WebGLProgram | null = null;
  private frameCopy: { tex: WebGLTexture; w: number; h: number } | null = null;
  private transitionProgs = new Map<TransitionKind, WebGLProgram>();
  private uniforms = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
  private textures = new Map<object | string, CachedTexture>();
  private targets = new Map<string, Target>();
  private offlineTex: CachedTexture | null = null;
  private pbos: { buf: WebGLBuffer; size: number; busy: boolean }[] = [];
  private curveTextures = new Map<string, WebGLTexture>();
  private lutTextures = new Map<string, { tex: WebGLTexture; size: number }>();
  private dummy2d: WebGLTexture;
  private dummy3d: WebGLTexture;
  /** Grade mode of the frame being rendered. */
  private gradeMode: RenderOptions["gradeMode"] = "on";

  constructor(readonly canvas: HTMLCanvasElement | OffscreenCanvas) {
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: true,
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
      powerPreference: "high-performance",
    }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error("WebGL2 is not available.");
    this.gl = gl;
    this.layerProg = this.program(LAYER);
    this.blurProg = this.program(BLUR);
    this.regionProg = this.program(REGION);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);

    // Samplers of different types may not share a unit, so units 1 and 2 always
    // hold a (dummy) curve table and 3D LUT.
    this.dummy2d = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.dummy2d);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    this.dummy3d = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_3D, this.dummy3d);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  }

  private curvesTexture(curves: Grade["curves"]): WebGLTexture {
    const key = JSON.stringify(curves);
    let tex = this.curveTextures.get(key);
    if (tex) return tex;
    const gl = this.gl;
    tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, curvesTable(curves));
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.curveTextures.set(key, tex);
    if (this.curveTextures.size > 64) {
      const [oldKey, old] = this.curveTextures.entries().next().value!;
      gl.deleteTexture(old);
      this.curveTextures.delete(oldKey);
    }
    return tex;
  }

  private lutTexture(path: string): { tex: WebGLTexture; size: number } | null {
    const cached = this.lutTextures.get(path);
    if (cached) return cached;
    const lut = lutIfLoaded(path);
    if (!lut) return null;
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_3D, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, lut.size, lut.size, lut.size, 0, gl.RGBA, gl.FLOAT, lut.data);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_3D, p, gl.LINEAR);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, p, gl.CLAMP_TO_EDGE);
    const entry = { tex, size: lut.size };
    this.lutTextures.set(path, entry);
    return entry;
  }

  /** Sets the grade uniforms for the next layer draw (null: draw ungraded). */
  private setGrade(grade: Grade | null, targetWidth: number, lutStrength?: number) {
    const gl = this.gl;
    const u = (n: string) => this.uniform(this.layerProg, n);
    gl.useProgram(this.layerProg);
    gl.uniform1i(u("u_curves"), 1);
    gl.uniform1i(u("u_lut"), 2);
    const active = !!grade && this.gradeMode !== "off" && !isNeutral(grade);
    gl.uniform1i(u("u_grade"), active ? 1 : 0);
    let curves = this.dummy2d;
    let lut: { tex: WebGLTexture; size: number } | null = null;
    if (active && grade) {
      const p = gradeParams(grade);
      gl.uniform1f(u("u_splitX"), this.gradeMode === "split" ? targetWidth / 2 : -1);
      gl.uniform1f(u("u_exposure"), p.exposure);
      gl.uniform3fv(u("u_wb"), p.wb);
      gl.uniform3fv(u("u_lift"), p.lift);
      gl.uniform3fv(u("u_gamma"), p.gamma);
      gl.uniform3fv(u("u_gain"), p.gain);
      gl.uniform3fv(u("u_offset"), p.offset);
      gl.uniform1f(u("u_contrast"), p.contrast);
      gl.uniform1f(u("u_pivot"), p.pivot);
      gl.uniform1f(u("u_sat"), p.saturation);
      const hasCurves = !curvesAreNeutral(grade);
      gl.uniform1i(u("u_hasCurves"), hasCurves ? 1 : 0);
      if (hasCurves) curves = this.curvesTexture(grade.curves);
      if (grade.lut) lut = this.lutTexture(grade.lut.path);
      gl.uniform1f(u("u_lutMix"), lut ? Math.min(1, Math.max(0, lutStrength ?? grade.lut!.intensity)) : 0);
      gl.uniform1f(u("u_lutSize"), lut?.size ?? 1);
    }
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, curves);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_3D, lut?.tex ?? this.dummy3d);
    gl.activeTexture(gl.TEXTURE0);
  }

  /** Compiles every transition up front so the first one does not stall playback. */
  precompile() {
    for (const kind of TRANSITION_KINDS) this.transitionProgram(kind);
  }

  dispose() {
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }

  private program(fragment: string): WebGLProgram {
    const gl = this.gl;
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`Shader error: ${gl.getShaderInfoLog(s)}`);
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, compile(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fragment));
    gl.bindAttribLocation(p, 0, "a_pos");
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`Program error: ${gl.getProgramInfoLog(p)}`);
    return p;
  }

  private uniform(p: WebGLProgram, name: string) {
    let m = this.uniforms.get(p);
    if (!m) this.uniforms.set(p, (m = new Map()));
    if (!m.has(name)) m.set(name, this.gl.getUniformLocation(p, name));
    return m.get(name)!;
  }

  private transitionProgram(kind: TransitionKind) {
    let p = this.transitionProgs.get(kind);
    if (!p) this.transitionProgs.set(kind, (p = this.program(transitionShader(kind))));
    return p;
  }

  private target(name: string, w: number, h: number): Target {
    const gl = this.gl;
    let t = this.targets.get(name);
    if (t && t.w === w && t.h === h) return t;
    if (t) {
      gl.deleteFramebuffer(t.fb);
      gl.deleteTexture(t.tex);
    }
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    t = { fb, tex, w, h };
    this.targets.set(name, t);
    return t;
  }

  private bind(t: Target, clear: [number, number, number, number]) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
    gl.viewport(0, 0, t.w, t.h);
    gl.clearColor(...clear);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  /** Uploads a source into a texture, re-uploading only when `key` changes. */
  private texture(src: TexImageSource, key: string, w: number, h: number, mips: boolean, owner: object | string = src): CachedTexture {
    const gl = this.gl;
    let c = this.textures.get(owner);
    if (!c) {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      c = { tex, key: "", w, h, mips: false };
      this.textures.set(owner, c);
    }
    gl.bindTexture(gl.TEXTURE_2D, c.tex);
    if (c.key !== key || (mips && !c.mips)) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
      // Strong downscaling (e.g. 4K into a preview) shimmers without mipmaps.
      if (mips) gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
      c.key = key;
      c.mips = mips;
      c.w = w;
      c.h = h;
    }
    return c;
  }

  /** Releases the texture WebCodecs frames of a clip were drawn into. */
  forgetFrames(clipId: string) {
    const key = `frame:${clipId}`;
    const c = this.textures.get(key);
    if (c) {
      this.gl.deleteTexture(c.tex);
      this.textures.delete(key);
    }
  }

  /** Releases textures of sources that are gone (deleted clips, closed videos). */
  forget(keep: Set<object | string>) {
    for (const [src, c] of this.textures) {
      if (!keep.has(src) && !(src instanceof OffscreenCanvas)) {
        this.gl.deleteTexture(c.tex);
        this.textures.delete(src);
      }
    }
  }

  private drawTexture(tex: WebGLTexture, m: Mat3, alpha: number, flip = false, grade: Grade | null = null, targetWidth = 0, lutStrength?: number, crop: [number, number, number, number] = [0, 0, 1, 1]) {
    const gl = this.gl;
    this.setGrade(grade, targetWidth, lutStrength);
    gl.useProgram(this.layerProg);
    gl.uniform4f(this.uniform(this.layerProg, "u_crop"), ...crop);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(this.uniform(this.layerProg, "u_tex"), 0);
    gl.uniformMatrix3fv(this.uniform(this.layerProg, "u_matrix"), false, m);
    gl.uniform1f(this.uniform(this.layerProg, "u_alpha"), alpha);
    gl.uniform1i(this.uniform(this.layerProg, "u_flip"), flip ? 1 : 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  private offline(): CachedTexture {
    if (this.offlineTex) return this.offlineTex;
    const c = new OffscreenCanvas(640, 360);
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#5a1414";
    ctx.fillRect(0, 0, 640, 360);
    ctx.fillStyle = "#ffb4b4";
    ctx.font = "600 34px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("MEDIA OFFLINE", 320, 180);
    this.offlineTex = this.texture(c, "offline", 640, 360, false);
    return this.offlineTex;
  }

  /** Draws one clip at time `t` into the bound target. */
  private drawClip(p: Project, clip: Clip, t: number, tw: number, th: number, opts: RenderOptions) {
    const { width: pw, height: ph } = p.settings;
    const k = tw / pw;
    // Inside a transition a clip is shown past its edges; its animation holds its edge state.
    const animT = Math.min(Math.max(t, clip.start), clipEnd(clip) - 1e-4);
    const tr = resolveTransform(clip, animT, p.settings, clip.text?.roll ? textSize(clip.text).height : 0);
    // Punch-ins and shakes move the clip on top of its own animation.
    if (clip.effects?.length) {
      const m = effectMotion(clip, animT, pw);
      tr.scale *= m.scale;
      tr.x += m.x;
      tr.y += m.y;
      tr.rotation += m.rotation;
    }
    if (tr.opacity <= 0 || tr.scale <= 0) return;

    let tex: CachedTexture;
    let sw: number;
    let sh: number;
    let fit: number;
    /** Rotation from the file metadata (degrees counter-clockwise) applied to decoded frames. */
    let turn = 0;
    // Censors and focus windows work on what is under them (drawCensor, drawFocus); inside a transition they are left out.
    if (readsBack(clip)) return;
    if (clip.shape?.kind === "spotlight") {
      // A spotlight covers the whole frame: the clip's transform only places its window.
      const frame = renderSpotlight(clip.id, clip.shape, animT - clip.start, clip.out - clip.in, k, tr, pw, ph);
      const spot = this.texture(frame.canvas, frame.key, frame.canvas.width, frame.canvas.height, false);
      this.drawTexture(spot.tex, quadMatrix(tw / 2, th / 2, tw, th, 0, tw, th), Math.min(1, tr.opacity));
      return;
    }
    if (clip.shape) {
      const frame = renderShape(clip.id, clip.shape, animT - clip.start, clip.out - clip.in, k * Math.max(1, tr.scale));
      sw = frame.width;
      sh = frame.height;
      fit = 1;
      tex = this.texture(frame.canvas, frame.key, frame.canvas.width, frame.canvas.height, false);
    } else if (clip.text) {
      const frame = renderText(clip.id, clip.text, animT - clip.start, clip.out - clip.in, k * Math.max(1, tr.scale));
      sw = frame.width;
      sh = frame.height;
      fit = 1;
      tex = this.texture(frame.canvas, frame.key, frame.canvas.width, frame.canvas.height, false);
    } else {
      const media = findMedia(p, clip.mediaId);
      const src = media && media.status !== "error" ? opts.resolve(clip, media, media.kind === "video" ? frameTime(clip, media, t) : 0) : null;
      if (!src) {
        if (opts.showOffline && (!media || media.status === "error")) {
          const off = this.offline();
          this.drawTexture(off.tex, quadMatrix(tw / 2, th / 2, tw, th, 0, tw, th), 1);
        }
        return;
      }
      const isFrame = typeof VideoFrame !== "undefined" && src instanceof VideoFrame;
      const isCopy = typeof ImageBitmap !== "undefined" && src instanceof ImageBitmap;
      const isVideo = src instanceof HTMLVideoElement;
      const isCanvas = (typeof HTMLCanvasElement !== "undefined" && src instanceof HTMLCanvasElement) || (typeof OffscreenCanvas !== "undefined" && src instanceof OffscreenCanvas);
      if (isFrame) {
        sw = src.displayWidth;
        sh = src.displayHeight;
      } else if (isCopy || isCanvas) {
        sw = (src as ImageBitmap | HTMLCanvasElement | OffscreenCanvas).width;
        sh = (src as ImageBitmap | HTMLCanvasElement | OffscreenCanvas).height;
      } else {
        const el = src as HTMLVideoElement | HTMLImageElement;
        sw = isVideo ? (el as HTMLVideoElement).videoWidth : (el as HTMLImageElement).naturalWidth;
        sh = isVideo ? (el as HTMLVideoElement).videoHeight : (el as HTMLImageElement).naturalHeight;
      }
      if (!sw || !sh) return;
      // Decoded frames are stored as recorded; phones note the rotation separately.
      turn = isFrame || isCopy ? (((Math.round((opts.rotation?.(clip) ?? 0) / 90) * 90) % 360) + 360) % 360 : 0;
      const sideways = turn === 90 || turn === 270;
      fit = baseFit(sideways ? sh : sw, sideways ? sw : sh, pw, ph, clip.transform.fit);
      const drawnScale = fit * tr.scale * k;
      if (isFrame) {
        // Frames come and go; their texture belongs to the clip.
        tex = this.texture(src, `${src.timestamp}`, sw, sh, drawnScale < 0.6, `frame:${clip.id}`);
      } else if (isCopy) {
        tex = this.texture(src as ImageBitmap, `copy:${opts.stamp?.(clip, src as ImageBitmap) ?? Math.random()}`, sw, sh, false, `frame:${clip.id}`);
      } else if (isCanvas) {
        tex = this.texture(src as HTMLCanvasElement | OffscreenCanvas, "canvas", sw, sh, drawnScale < 0.6);
      } else {
        const el = src as HTMLVideoElement | HTMLImageElement;
        const key = isVideo ? `${el.currentSrc}@${(el as HTMLVideoElement).currentTime}` : el.currentSrc;
        tex = this.texture(el, key, sw, sh, drawnScale < 0.6);
      }
    }
    const w = sw * fit * tr.scale * k;
    const h = sh * fit * tr.scale * k;
    // Titles and shapes are not graded.
    const grade = isGenerated(clip) ? null : (clip.grade ?? null);
    const lutStrength = grade?.lut ? animatedValue(clip, "lut", animT) : undefined;
    this.drawTexture(
      tex.tex,
      quadMatrix(tw / 2 + tr.x * k, th / 2 + tr.y * k, w, h, tr.rotation - turn, tw, th),
      Math.min(1, tr.opacity),
      false,
      grade,
      tw,
      lutStrength,
      isGenerated(clip) ? undefined : cropRect(clip.crop, turn),
    );
  }

  /** A blurred copy of a frame: downscaled by about a third of the radius, then three rounds of a 9-tap blur. */
  private blurredCopy(name: string, src: Target, radius: number, minDown = 2): Target {
    const down = Math.min(24, Math.max(minDown, radius / 3));
    const a = this.target(`${name}A`, Math.max(2, Math.round(src.w / down)), Math.max(2, Math.round(src.h / down)));
    const b = this.target(`${name}B`, a.w, a.h);
    this.bind(a, [0, 0, 0, 0]);
    this.drawTexture(src.tex!, fullFrame(a.w, a.h), 1, true);
    for (let i = 0; i < 3; i++) {
      this.blurPass(a, b, [1 / a.w, 0]);
      this.blurPass(b, a, [0, 1 / a.h]);
    }
    return a;
  }

  /** Blurs (and optionally tints) everything drawn into `work` so far, except inside a focus clip's hand-drawn window. */
  private drawFocus(p: Project, clip: Clip, t: number, work: Target) {
    const gl = this.gl;
    const s = clip.shape!;
    const k = work.w / p.settings.width;
    const animT = Math.min(Math.max(t, clip.start), clipEnd(clip) - 1e-4);
    const tr = resolveTransform(clip, animT, p.settings);
    const alpha = Math.min(1, tr.opacity) * focusAlpha(s, animT - clip.start, clip.out - clip.in);
    if (alpha <= 0 || tr.scale <= 0) return;
    const frame = renderShape(clip.id, s, animT - clip.start, clip.out - clip.in, k * Math.max(1, tr.scale));
    const drawn = this.texture(frame.canvas, frame.key, frame.canvas.width, frame.canvas.height, false);
    let mask = this.target("focusMask", work.w, work.h);
    this.bind(mask, [0, 0, 0, 0]);
    this.drawTexture(drawn.tex, quadMatrix(work.w / 2 + tr.x * k, work.h / 2 + tr.y * k, frame.width * tr.scale * k, frame.height * tr.scale * k, tr.rotation, work.w, work.h), 1);
    const feather = (s.feather ?? 0) * k * tr.scale;
    if (feather > 0.5) mask = this.blurredCopy("focusEdge", mask, feather, 1);
    const blurred = this.blurredCopy("focus", work, Math.max(1, (s.amount ?? 15) * k));

    gl.bindFramebuffer(gl.FRAMEBUFFER, work.fb);
    gl.viewport(0, 0, work.w, work.h);
    const prog = (this.focusProg ??= this.program(FOCUS));
    gl.useProgram(prog);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, mask.tex);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, blurred.tex);
    gl.uniform1i(this.uniform(prog, "u_tex"), 0);
    gl.uniform1i(this.uniform(prog, "u_mask"), 1);
    gl.uniform2f(this.uniform(prog, "u_size"), work.w, work.h);
    const dim = parseColor(s.dim ?? "rgba(0, 0, 0, 0)");
    const channel = (i: number) => parseInt(dim.hex.slice(i, i + 2), 16) / 255;
    gl.uniform4f(this.uniform(prog, "u_dim"), channel(1), channel(3), channel(5), dim.alpha);
    gl.uniform1f(this.uniform(prog, "u_alpha"), alpha);
    gl.uniformMatrix3fv(this.uniform(prog, "u_matrix"), false, fullFrame(work.w, work.h));
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /**
   * Blurs or pixelates what has been drawn into `work` so far, inside a censor clip's window.
   * The frame is copied small (blurred) or in blocks (pixelated) and drawn back masked.
   */
  private drawCensor(p: Project, clip: Clip, t: number, work: Target) {
    const gl = this.gl;
    const s = clip.shape!;
    const k = work.w / p.settings.width;
    const animT = Math.min(Math.max(t, clip.start), clipEnd(clip) - 1e-4);
    const tr = resolveTransform(clip, animT, p.settings);
    const alpha = Math.min(1, tr.opacity) * shapeProgress(s, animT - clip.start, clip.out - clip.in).alpha;
    if (alpha <= 0 || tr.scale <= 0) return;
    const amount = Math.max(1, (s.amount ?? 30) * k * tr.scale);
    const pixelate = s.censor === "pixelate";
    let proc: Target;
    if (pixelate) {
      proc = this.target("censorPix", Math.max(1, Math.round(work.w / amount)), Math.max(1, Math.round(work.h / amount)));
      this.bind(proc, [0, 0, 0, 0]);
      this.drawTexture(work.tex!, fullFrame(proc.w, proc.h), 1, true);
    } else {
      proc = this.blurredCopy("censor", work, amount);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, work.fb);
    gl.viewport(0, 0, work.w, work.h);
    const w = s.width * k * tr.scale;
    const h = s.height * k * tr.scale;
    const feather = (s.feather ?? 0) * k * tr.scale;
    const prog = this.regionProg;
    gl.useProgram(prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, proc.tex);
    // Blocks stay sharp-edged.
    if (pixelate) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.uniform1i(this.uniform(prog, "u_tex"), 0);
    gl.uniform2f(this.uniform(prog, "u_size"), work.w, work.h);
    gl.uniform1i(this.uniform(prog, "u_ellipse"), s.window === "ellipse" ? 1 : 0);
    gl.uniform2f(this.uniform(prog, "u_feather"), feather / Math.max(1, w), feather / Math.max(1, h));
    gl.uniform1f(this.uniform(prog, "u_alpha"), alpha);
    gl.uniformMatrix3fv(this.uniform(prog, "u_matrix"), false, quadMatrix(work.w / 2 + tr.x * k, work.h / 2 + tr.y * k, w, h, tr.rotation, work.w, work.h));
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (pixelate) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  }

  /** A clip drawn on its own, blurred (its blur effect), then laid onto `work`. */
  private drawBlurred(p: Project, clip: Clip, t: number, work: Target, opts: RenderOptions) {
    const gl = this.gl;
    const fx = this.target("fx", work.w, work.h);
    this.bind(fx, [0, 0, 0, 0]);
    this.drawClip(p, clip, t, fx.w, fx.h, opts);
    // Up to about 3 % of the frame width.
    const radius = Math.max(1, lookAmount(clip, "blur") * work.w * 0.03);
    const down = Math.min(16, Math.max(1.5, radius / 3));
    const a = this.target("fxA", Math.max(2, Math.round(work.w / down)), Math.max(2, Math.round(work.h / down)));
    const b = this.target("fxB", a.w, a.h);
    this.bind(a, [0, 0, 0, 0]);
    this.drawTexture(fx.tex!, fullFrame(a.w, a.h), 1, true);
    for (let i = 0; i < 2; i++) {
      this.blurPass(a, b, [1 / a.w, 0]);
      this.blurPass(b, a, [0, 1 / a.h]);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, work.fb);
    gl.viewport(0, 0, work.w, work.h);
    this.drawTexture(a.tex!, fullFrame(work.w, work.h), 1, true);
  }

  /** A small canvas made once and kept as a texture (white, vignette, grain). */
  private fxTexture(name: string, size: number, paint: (ctx: OffscreenCanvasRenderingContext2D, size: number) => void): CachedTexture {
    const owner = `fx:${name}`;
    const hit = this.textures.get(owner);
    if (hit) return hit;
    const canvas = new OffscreenCanvas(size, size);
    paint(canvas.getContext("2d")!, size);
    return this.texture(canvas, owner, size, size, false, owner);
  }

  /** Vignette, film grain and flash of a clip, over the whole frame. */
  private drawLooks(clip: Clip, t: number, work: Target) {
    const frame = fullFrame(work.w, work.h);
    const vignette = lookAmount(clip, "vignette");
    if (vignette > 0) {
      const tex = this.fxTexture("vignette", 512, (ctx, s) => {
        const g = ctx.createRadialGradient(s / 2, s / 2, s * 0.25, s / 2, s / 2, s * 0.72);
        g.addColorStop(0, "rgba(0,0,0,0)");
        g.addColorStop(0.55, "rgba(0,0,0,0.35)");
        g.addColorStop(1, "rgba(0,0,0,1)");
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, s, s);
      });
      this.drawTexture(tex.tex, frame, vignette);
    }
    const grain = lookAmount(clip, "grain");
    if (grain > 0) {
      // Eight fixed noise frames, chosen by frame time: moving grain, the same in every render.
      const n = Math.floor(Math.max(0, t) * 24) % 8;
      const tex = this.fxTexture(`grain${n}`, 512, (ctx, s) => {
        const img = ctx.createImageData(s, s);
        let seed = 1234567 + n * 7919;
        const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
        for (let i = 0; i < img.data.length; i += 4) {
          // Light and dark specks of varying strength.
          const r = (rnd() + rnd()) / 2;
          const v = r > 0 ? 255 : 0;
          img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
          img.data[i + 3] = Math.round(Math.abs(r) * 255);
        }
        ctx.putImageData(img, 0, 0);
      });
      this.drawTexture(tex.tex, frame, grain * 0.6);
    }
    const flash = flashAlpha(clip, t);
    if (flash > 0) {
      const tex = this.fxTexture("white", 4, (ctx, s) => {
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, s, s);
      });
      this.drawTexture(tex.tex, frame, flash);
    }
  }

  /** Renders the timeline at `t` into a target of any size with the project's proportions. */
  private renderTimeline(p: Project, t: number, target: Target, opts: RenderOptions) {
    const gl = this.gl;
    const layers = tracksOf(p, "video")
      .filter((track) => !track.hidden)
      .map((track) => trackLayerAt(p, track, t));
    // Censors and focus windows read back what is under them, so the layers are drawn into a texture first.
    const censoring = layers.some((l) => l?.kind === "clip" && readsBack(l.clip));
    const work = censoring ? this.target("work", target.w, target.h) : target;
    this.bind(work, opts.background ?? [0, 0, 0, 1]);
    for (const layer of layers) {
      if (!layer) continue;
      if (layer.kind === "clip") {
        const clip = layer.clip;
        if (clip.shape?.kind === "censor") this.drawCensor(p, clip, t, work);
        else if (clip.shape?.kind === "focus") this.drawFocus(p, clip, t, work);
        else if (lookAmount(clip, "blur") > 0) this.drawBlurred(p, clip, t, work, opts);
        else this.drawClip(p, clip, t, work.w, work.h, opts);
        if (clip.effects?.length) this.drawLooks(clip, t, work);
        continue;
      }
      // Transition: render both sides separately, then blend them with the shader.
      const a = this.target("from", target.w, target.h);
      this.bind(a, [0, 0, 0, 0]);
      this.drawClip(p, layer.from, t, a.w, a.h, opts);
      const b = this.target("to", target.w, target.h);
      this.bind(b, [0, 0, 0, 0]);
      this.drawClip(p, layer.to, t, b.w, b.h, opts);

      gl.bindFramebuffer(gl.FRAMEBUFFER, work.fb);
      gl.viewport(0, 0, work.w, work.h);
      const prog = this.transitionProgram(layer.transition.kind);
      gl.useProgram(prog);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, a.tex);
      gl.uniform1i(this.uniform(prog, "u_from"), 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, b.tex);
      gl.uniform1i(this.uniform(prog, "u_to"), 1);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1f(this.uniform(prog, "progress"), Math.min(1, Math.max(0, layer.progress)));
      gl.uniform1f(this.uniform(prog, "ratio"), work.w / work.h);
      gl.uniformMatrix3fv(this.uniform(prog, "u_matrix"), false, fullFrame(work.w, work.h));
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    if (work !== target) {
      this.bind(target, [0, 0, 0, 1]);
      this.drawTexture(work.tex!, fullFrame(target.w, target.h), 1, true);
    }
  }

  /**
   * Renders the change from one project's frame to another's with a transition, `progress` 0…1
   * (SlideEdit: from one slide to the next). Each side is drawn at its own time with its own
   * options, then blended by the same shaders as transitions between clips.
   */
  renderBetween(
    from: { project: Project; t: number; opts: RenderOptions },
    to: { project: Project; t: number; opts: RenderOptions },
    kind: TransitionKind,
    progress: number,
    width: number,
    height: number,
  ) {
    this.gradeMode = "on";
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    const gl = this.gl;
    const a = this.target("betweenFrom", width, height);
    this.renderTimeline(from.project, from.t, a, from.opts);
    const b = this.target("betweenTo", width, height);
    this.renderTimeline(to.project, to.t, b, to.opts);

    this.bind({ fb: null, tex: null, w: width, h: height }, [0, 0, 0, 1]);
    const prog = this.transitionProgram(kind);
    gl.useProgram(prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, a.tex);
    gl.uniform1i(this.uniform(prog, "u_from"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, b.tex);
    gl.uniform1i(this.uniform(prog, "u_to"), 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1f(this.uniform(prog, "progress"), Math.min(1, Math.max(0, progress)));
    gl.uniform1f(this.uniform(prog, "ratio"), width / height);
    gl.uniformMatrix3fv(this.uniform(prog, "u_matrix"), false, fullFrame(width, height));
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /** Renders a frame into the canvas, which is resized to `width`×`height`. */
  render(p: Project, t: number, width: number, height: number, opts: RenderOptions) {
    this.gradeMode = opts.gradeMode ?? "on";
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    const screen: Target = { fb: null, tex: null, w: width, h: height };
    const out = opts.output;
    const { width: pw, height: ph } = p.settings;
    if (!out || Math.abs(width / height - pw / ph) < 1e-3) {
      this.renderTimeline(p, t, screen, opts);
      return;
    }

    // Reframe: render the timeline at the size it will be shown, then place it.
    const sFit = Math.min(width / pw, height / ph);
    const sFill = Math.max(width / pw, height / ph);
    const s = out.reframe === "fill" ? sFill : sFit;
    const frame = this.target("frame", Math.max(2, Math.round(pw * s)), Math.max(2, Math.round(ph * s)));
    this.renderTimeline(p, t, frame, opts);

    this.bind(screen, [0, 0, 0, 1]);
    if (out.reframe === "blur") {
      // Soft, darkened, cropped copy behind the fitted frame.
      const small = this.target("blurA", Math.max(2, Math.round(width / 8)), Math.max(2, Math.round(height / 8)));
      const small2 = this.target("blurB", small.w, small.h);
      this.bind(small, [0, 0, 0, 1]);
      const cw = pw * sFill * (small.w / width);
      const ch = ph * sFill * (small.h / height);
      this.drawTexture(frame.tex!, quadMatrix(small.w / 2, small.h / 2, cw, ch, 0, small.w, small.h), 1, true);
      for (let i = 0; i < 3; i++) {
        this.blurPass(small, small2, [1 / small.w, 0]);
        this.blurPass(small2, small, [0, 1 / small.h]);
      }
      this.bind(screen, [0, 0, 0, 1]);
      this.drawTexture(small.tex!, fullFrame(width, height), 0.55, true);
    }
    const fw = frame.w;
    const fh = frame.h;
    let cx = width / 2;
    let cy = height / 2;
    if (out.reframe === "fill") {
      cx -= (out.offset * (fw - width)) / 2;
      cy -= (out.offset * (fh - height)) / 2;
    }
    this.drawTexture(frame.tex!, quadMatrix(cx, cy, fw, fh, 0, width, height), 1, true);
  }

  /** Renders a small frame (graded) and reads it back synchronously, for scopes. Rows are bottom-up. */
  capture(p: Project, t: number, width: number, height: number, opts: RenderOptions): Uint8Array {
    this.gradeMode = "on";
    const target = this.target("scope", width, height);
    this.renderTimeline(p, t, target, opts);
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fb);
    const out = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return out;
  }

  private blurPass(src: Target, dst: Target, step: [number, number]) {
    const gl = this.gl;
    this.bind(dst, [0, 0, 0, 0]);
    gl.disable(gl.BLEND);
    gl.useProgram(this.blurProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, src.tex);
    gl.uniform1i(this.uniform(this.blurProg, "u_tex"), 0);
    gl.uniform2f(this.uniform(this.blurProg, "u_step"), step[0] * 2, step[1] * 2);
    gl.uniformMatrix3fv(this.uniform(this.blurProg, "u_matrix"), false, fullFrame(dst.w, dst.h));
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.enable(gl.BLEND);
  }

  /** Whether readYuv420 can pack this size (planes in whole RGBA texels). */
  static canReadYuv(width: number, height: number) {
    return width % 8 === 0 && height % 4 === 0;
  }

  /**
   * Converts the current frame to yuv420p on the GPU and starts reading it back
   * (top-down, Y then U then V): 1.5 bytes per pixel instead of 4, and FFmpeg has
   * nothing left to convert.
   */
  readYuv420(): Promise<Uint8Array<ArrayBuffer>> {
    const gl = this.gl;
    const w = this.canvas.width;
    const h = this.canvas.height;
    this.yuvProg ??= this.program(YUV420);
    // The frame was drawn to the canvas; copy it into a texture to sample.
    if (!this.frameCopy || this.frameCopy.w !== w || this.frameCopy.h !== h) {
      if (this.frameCopy) gl.deleteTexture(this.frameCopy.tex);
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      // RGB like the canvas (alpha: false): copying into RGBA from it is invalid and leaves the texture empty.
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, w, h, 0, gl.RGB, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      this.frameCopy = { tex, w, h };
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, this.frameCopy.tex);
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, w, h);

    const out = this.target("yuv420", w / 4, (h * 3) / 2);
    this.bind(out, [0, 0, 0, 0]);
    gl.disable(gl.BLEND);
    gl.useProgram(this.yuvProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.frameCopy.tex);
    gl.uniform1i(this.uniform(this.yuvProg, "u_src"), 0);
    gl.uniform2i(this.uniform(this.yuvProg, "u_size"), w, h);
    gl.uniformMatrix3fv(this.uniform(this.yuvProg, "u_matrix"), false, fullFrame(out.w, out.h));
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.enable(gl.BLEND);
    const result = this.readBack(out.fb, out.w, out.h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return result;
  }

  /**
   * Starts an asynchronous read of the current frame (bottom-up RGBA rows).
   * The GPU copies into a pixel buffer while the caller renders the next frame.
   */
  readPixels(): Promise<Uint8Array<ArrayBuffer>> {
    return this.readBack(null, this.canvas.width, this.canvas.height);
  }

  /** Reads a framebuffer through a pixel buffer, resolving once the GPU copy is done. */
  private readBack(fb: WebGLFramebuffer | null, w: number, h: number): Promise<Uint8Array<ArrayBuffer>> {
    const gl = this.gl;
    const size = w * h * 4;
    let pbo = this.pbos.find((b) => !b.busy && b.size === size);
    if (!pbo) {
      const buf = gl.createBuffer()!;
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, size, gl.STREAM_READ);
      pbo = { buf, size, busy: false };
      this.pbos.push(pbo);
    }
    const slot = pbo;
    slot.busy = true;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, slot.buf);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)!;
    gl.flush();
    return new Promise((resolve) => {
      const poll = () => {
        const status = gl.clientWaitSync(sync, 0, 0);
        if (status === gl.TIMEOUT_EXPIRED) {
          setTimeout(poll, 1);
          return;
        }
        gl.deleteSync(sync);
        const out = new Uint8Array(size);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, slot.buf);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, out);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        slot.busy = false;
        resolve(out);
      };
      poll();
    });
  }
}

/** Output size that keeps the project's proportions within a bounding edge. */
export function previewSize(p: Project, output: OutputFormat | null, maxEdge: number) {
  const w = output?.width ?? p.settings.width;
  const h = output?.height ?? p.settings.height;
  const s = Math.min(1, maxEdge / Math.max(w, h));
  return { width: Math.max(2, Math.round(w * s)), height: Math.max(2, Math.round(h * s)) };
}
