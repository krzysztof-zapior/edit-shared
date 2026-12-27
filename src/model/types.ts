// Text and shape styles shared by VideoEdit titles/annotations and SlideEdit texts/shapes.
// "Project pixels" below means the app's own canvas: timeline frame pixels in VideoEdit, slide pixels in SlideEdit.

export type Easing = "linear" | "easeIn" | "easeOut" | "easeInOut" | "hold";

export const TEXT_ANIMATIONS = ["none", "fade", "typewriter", "letters", "words", "slideUp", "blur", "pop"] as const;
export type TextAnimation = (typeof TEXT_ANIMATIONS)[number];

/** Styling for characters `from`..`to` of a title; unset fields keep the title style. */
export interface TextSpan {
  from: number;
  to: number;
  color?: string;
  weight?: number;
  italic?: boolean;
  underline?: boolean;
  font?: string;
  /** Multiple of the title font size. */
  scale?: number;
}

export const SHAPE_KINDS = ["rect", "ellipse", "line", "arrow", "spotlight", "sketch", "censor", "area", "focus"] as const;
export type ShapeKind = (typeof SHAPE_KINDS)[number];
/** Where drawing starts: the path's start, its end, or its middle (both ways). */
export type ShapeDirection = "forward" | "reverse" | "center";

/** What a line or arrow ends in. */
export const LINE_ENDS = ["none", "arrow", "open", "circle", "square", "diamond", "bar"] as const;
export type LineEnd = (typeof LINE_ENDS)[number];

/** Freehand brush: an even pen line, a pencil that thins as it speeds up (or follows pen pressure), a wide translucent marker. */
export type SketchBrush = "pen" | "pencil" | "marker";

/** An annotation shape. Lines and arrows run along the box width, left to right (rotate the clip to aim them). */
export interface ShapeStyle {
  kind: ShapeKind;
  /** Box (or spotlight window) size in project pixels. */
  width: number;
  height: number;
  /** Line colour (CSS, may be translucent). */
  color: string;
  /** Line width in project pixels; 0 = no outline. */
  stroke: number;
  /** Inside colour of a rectangle or ellipse; null = hollow. */
  fill: string | null;
  /** Corner radius of a rectangle (or a rectangular spotlight window). */
  radius: number;
  /** Arrow head length (the size of whatever the line ends in), project pixels. */
  head?: number;
  /** What a line or arrow starts and ends in; unset: an arrow ends in a head, a line in nothing. */
  startCap?: LineEnd;
  endCap?: LineEnd;
  /** Bow of a line or arrow, -1…1 (0 = straight). */
  curve?: number;
  /** Mirrored: a line or arrow then runs right to left (flipX) or bows the other way (flipY). */
  flipX?: boolean;
  flipY?: boolean;
  /** Line ends: round, or square-cut like a highlighter. */
  cap?: "round" | "butt";
  /** Censor: blurs or pixelates what lies under its window (rect/ellipse, soft edge). */
  censor?: "blur" | "pixelate";
  /** Censor strength: blur radius or pixel block size, project pixels. Focus: blur radius of the surroundings. */
  amount?: number;
  /** Spotlight (focus: colour and softness only): window shape, the colour (with opacity) over everything outside it, and its edge softness. */
  window?: "rect" | "ellipse";
  dim?: string;
  feather?: number;
  /**
   * Freehand drawing (focus: the window, as wide as `stroke`): its strokes as flat [x, y, t, pressure, …] runs. x and y are fractions of the
   * box (-0.5…0.5), t seconds since drawing began, pressure 0…1 from a pen (0 = mouse, none).
   */
  strokes?: number[][];
  brush?: SketchBrush;
  /** How much the hand jitter is evened out, 0…1. */
  smoothing?: number;
  /** Drawn back the way it was drawn (with its pauses), or at an even pace along its length. */
  timing?: "drawn" | "even";
  /** Drawing on lasts the whole clip (less the exit) instead of `animDuration`. */
  stretch?: boolean;
  /** Closed area: its corners as flat [x, y, …] fractions of the box (-0.5…0.5), in drawing order. */
  points?: number[];
  /** Area left open: a line through its corners (a polyline), not closed and not filled. */
  open?: boolean;
  /** Closed area: rounded through its corners instead of straight sides. */
  smooth?: boolean;
  /** Seconds of the exit (a drawing's entrance can be long; its exit stays short). */
  outDuration?: number;
  /** Entrance: drawn along the path, faded, or none (spotlight: "draw" opens the window like an iris). */
  animIn: "none" | "draw" | "fade";
  /** Exit: erased along the path, faded, or none. */
  animOut: "none" | "erase" | "fade";
  direction: ShapeDirection;
  /** Seconds for each of the entrance and exit. */
  animDuration: number;
}

export interface TextStyle {
  content: string;
  font: string;
  /** Font size in project pixels. */
  size: number;
  weight: number;
  italic: boolean;
  underline?: boolean;
  color: string;
  align: "left" | "center" | "right";
  /** Multiple of the font size. */
  lineHeight: number;
  /** Extra space between letters, project pixels. */
  letterSpacing: number;
  /** Text box width in project pixels: longer lines wrap at spaces. Unset = no wrapping. */
  wrap?: number | null;
  /** Text box height in project pixels: the text sits centred in it. Unset (or less than the text) = as tall as the text. */
  boxHeight?: number | null;
  /** Rolling credits: scrolls from just below the frame to just above it, evenly over the whole clip. */
  roll?: boolean;
  stroke: { color: string; width: number } | null;
  shadow: { color: string; blur: number; x: number; y: number } | null;
  background: { color: string; padding: number; radius: number } | null;
  /**
   * Soft light around the letters; `strength` 1 is one glow pass, up to 4.
   * It can start `delay` s into the clip and build up over `rise` s, and `pulse` makes it breathe.
   */
  glow?: { color: string; radius: number; strength: number; delay?: number; rise?: number; pulse?: boolean } | null;
  animIn: TextAnimation;
  animOut: TextAnimation;
  /** Seconds for each of the in and out animations. */
  animDuration: number;
  /** Text+: parts of the content can be styled on their own (see `spans`). */
  rich?: boolean;
  /** Parts of the content styled differently (mixed colours, bold words…). */
  spans?: TextSpan[];
}
