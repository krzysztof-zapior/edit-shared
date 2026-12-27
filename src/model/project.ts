import type { Grade } from "./grade";

export type MediaKind = "video" | "audio" | "image";

export const LABEL_COLORS = ["red", "orange", "yellow", "green", "teal", "blue", "purple", "pink"] as const;
export type LabelColor = (typeof LABEL_COLORS)[number];

/**
 * A described moment (or span) in footage. On clips and media the time is source
 * time, so a note stays on the same frame when the clip is moved, trimmed or split.
 */
export interface Note {
  id: string;
  /** Seconds: source time for clip/media notes, timeline time for timeline markers. */
  t: number;
  /** Span length in seconds; 0 marks a single moment. */
  duration: number;
  title: string;
  text: string;
  color: LabelColor;
}
export type MediaStatus = "importing" | "optimizing" | "ready" | "error";

export interface MediaItem {
  id: string;
  name: string;
  path: string;
  /** Transcoded copy used when the preview engine cannot decode `path`. */
  playbackPath?: string;
  kind: MediaKind;
  /** Seconds; 0 for still images (unlimited length). */
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasVideo: boolean;
  hasAudio: boolean;
  videoCodec?: string;
  audioCodec?: string;
  size: number;
  thumbnail?: string;
  /** Rendered waveform image (audio), for recognising sounds without playing them. */
  waveform?: string;
  status: MediaStatus;
  error?: string;
  /** What this file is, in the user's words. */
  description?: string;
  tags?: string[];
  /** Library folder the file is in; unset (or gone) = the top level. */
  folderId?: string;
  color?: LabelColor;
  /** Notes in the raw file; they appear on every clip that shows that moment. */
  notes?: Note[];
}

/** A folder of the media library (a bin). Unset parent = the top level. */
export interface MediaFolder {
  id: string;
  name: string;
  parentId?: string;
}

export type TrackKind = "video" | "audio";

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  muted: boolean;
  locked: boolean;
  hidden: boolean;
  /** Linear gain applied to every clip on the track. */
  volume: number;
  /** Stereo balance, -1 (left) … 1 (right). */
  pan?: number;
  /** When any track is soloed, only soloed audio tracks are heard. */
  solo?: boolean;
  /**
   * Moves together with pushes and inserts on other tracks:
   * split at the insertion point and shifted by the same amount.
   */
  sync?: boolean;
  eq?: TrackEq;
  comp?: TrackComp;
  /** Ducking: this track (music) goes quieter while someone speaks on other tracks. */
  duck?: Duck;
  /** Row height on the timeline, px (default per kind). */
  height?: number;
}

/** Ducking settings of a track. */
export interface Duck {
  /** How much quieter under speech, dB (negative). */
  depth: number;
  /** The voice track to listen to; unset = every other audio track. */
  under?: string;
}

export type EffectKind = "punch" | "shake" | "flash" | "vignette" | "grain" | "blur";

/** A clip effect (see model/effects.ts). */
export interface ClipEffect {
  id: string;
  kind: EffectKind;
  /** Strength, 0…1. */
  amount: number;
  /** Moments: when it starts, in clip time (like keyframes, so it stays on its frame through trims and splits). */
  at: number;
  /** Moments: how long it takes, seconds. */
  duration: number;
  /** Punch-in: zoom back out afterwards instead of staying in. */
  bounce?: boolean;
}

/** Speed ramp presets (see model/retime.ts). */
export type RampKind = "speedUp" | "slowDown" | "slowMid" | "fastMid" | "velocity";

export interface SpeedRamp {
  kind: RampKind;
  /** Fast and slow speeds of the preset (1 = normal). */
  fast: number;
  slow: number;
}

export interface Crop {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Noise reduction strength of a clip's sound. */
export type DenoiseLevel = "light" | "medium" | "strong";

/** Track equaliser: high-pass plus low shelf, mid bell and high shelf. */
export interface TrackEq {
  enabled: boolean;
  highPass: { on: boolean; freq: number };
  low: { freq: number; gain: number };
  mid: { freq: number; gain: number; q: number };
  high: { freq: number; gain: number };
}

export interface TrackComp {
  enabled: boolean;
  /** dBFS. */
  threshold: number;
  ratio: number;
  /** Milliseconds. */
  attack: number;
  release: number;
  /** Make-up gain, dB. */
  makeup: number;
}

export interface ClipTransform {
  /** Offset from frame centre, project pixels. */
  x: number;
  y: number;
  scale: number;
  /** Degrees. */
  rotation: number;
  opacity: number;
  /** How the source is sized to the frame before scaling: letterbox or crop to fill. */
  fit?: "fit" | "fill";
}

export type AnimProp = "x" | "y" | "scale" | "rotation" | "opacity" | "volume" | "lut";

export type { Keyframe } from "./keyframes";
import type { Keyframe } from "./keyframes";

/** Camera pose for Ken Burns; x/y are fractions of the frame size. */
export interface KenBurnsPose {
  scale: number;
  x: number;
  y: number;
  /** Degrees clockwise, added to the clip's own rotation. */
  rotation?: number;
}

export interface KenBurns {
  from: KenBurnsPose;
  to: KenBurnsPose;
  ease: Easing;
}

export type MotionKind = "slideLeft" | "slideRight" | "slideUp" | "slideDown" | "zoom";

/** Entrance/exit animation; always measured from the clip's current edges. */
export interface Motion {
  kind: MotionKind;
  duration: number;
}

export const TRANSITION_KINDS = [
  "dissolve",
  "dipBlack",
  "dipWhite",
  "wipeLeft",
  "wipeRight",
  "wipeUp",
  "wipeDown",
  "pushLeft",
  "pushRight",
  "pushUp",
  "pushDown",
  "slideUp",
  "zoom",
  "circle",
  "radial",
  "blur",
  "pixelate",
] as const;
export type TransitionKind = (typeof TRANSITION_KINDS)[number];

/** Transition into the next abutting clip on the same track, centred on the cut. */
export interface Transition {
  kind: TransitionKind;
  duration: number;
}

// Text and shape styles are shared with the sibling app: see edit-shared/src/model/types.ts.
export { SHAPE_KINDS } from "./types";
export { TEXT_ANIMATIONS } from "./types";
export type { Easing, TextAnimation, TextSpan, ShapeKind, ShapeDirection, SketchBrush, ShapeStyle, TextStyle } from "./types";
import type { Easing, ShapeStyle, TextStyle } from "./types";

export interface Clip {
  id: string;
  mediaId: string;
  trackId: string;
  /** Timeline position of the first frame, seconds. */
  start: number;
  /** Source in/out points, seconds. */
  in: number;
  out: number;
  /** Clips sharing a linkId (video + its audio) move, trim and delete together. */
  linkId?: string;
  name: string;
  transform: ClipTransform;
  /**
   * Playback speed (1 = normal, 2 = twice as fast). `in`, `out` and keyframe times are
   * in the clip's own time, i.e. source seconds ÷ speed, so a clip is `out - in` long on
   * the timeline whatever its speed; see toSource.
   */
  speed?: number;
  /** Noise reduction on the clip's sound (hiss, hum, fan), heard in the preview and the render. */
  denoise?: DenoiseLevel;
  /** Pitch shift of the clip's sound in semitones (-12…12), its length unchanged. */
  pitch?: number;
  /** With a pitch shift: keep the voice's character (formants) instead of a chipmunk / deep voice. */
  formant?: boolean;
  /** Freeze frame: the clip shows this one source moment (seconds) throughout. */
  hold?: number;
  /** Speed ramp: the speed changes within the clip; `speed` is then its average. */
  ramp?: SpeedRamp;
  /** Switched off because its linked picture got a speed ramp (on again when the ramp goes). */
  rampMuted?: boolean;
  /** Parts of the picture cut away at each edge (fractions of its width/height, as shown); the rest stays in place. */
  crop?: Crop;
  /** Effects: punch-in, shake, flash at a moment; vignette, grain, blur over the whole clip. */
  effects?: ClipEffect[];
  /** Linear gain. */
  volume: number;
  /** Stereo position of the clip's sound, -1 (left) … 1 (right); the track's pan applies on top. */
  pan?: number;
  /** Disabled clips stay on the timeline but are neither shown nor heard. */
  disabled?: boolean;
  /** Per-property animation; a property without keyframes uses its static value. */
  keyframes?: Partial<Record<AnimProp, Keyframe[]>>;
  /** Fade lengths in seconds: opacity on video tracks, volume on audio tracks. */
  fadeIn?: number;
  fadeOut?: number;
  /** Zoom/pan stretched over the whole clip. */
  kenBurns?: KenBurns;
  intro?: Motion;
  outro?: Motion;
  transitionOut?: Transition;
  /** Colour correction (Color page). */
  grade?: Grade;
  /** Label colour on the timeline (overrides the track colour). */
  color?: LabelColor;
  notes?: Note[];
  /** Title clips have no media (mediaId is empty) and render this text instead. */
  text?: TextStyle;
  /** Shape clips (frames, arrows, spotlights…) have no media either. */
  shape?: ShapeStyle;
}

export interface ProjectSettings {
  width: number;
  height: number;
  fps: number;
  /** Scaling new clips get: "fill" suits vertical timelines built from landscape footage. */
  defaultFit?: "fit" | "fill";
}

export interface Project {
  version: 1;
  name: string;
  settings: ProjectSettings;
  media: MediaItem[];
  folders?: MediaFolder[];
  tracks: Track[];
  clips: Clip[];
  /** In/out marks on the timeline, seconds. Render can be limited to this range. */
  markIn?: number;
  markOut?: number;
  /** Notes on the timeline itself, independent of clips. */
  markers?: Note[];
  /** Linear gain of the master bus. */
  masterVolume?: number;
}
