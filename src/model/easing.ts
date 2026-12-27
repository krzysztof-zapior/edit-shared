import type { Easing } from "./types";

export const EASINGS: Easing[] = ["linear", "easeIn", "easeOut", "easeInOut", "hold"];

export function ease(e: Easing, u: number): number {
  u = Math.min(1, Math.max(0, u));
  switch (e) {
    case "easeIn":
      return u * u;
    case "easeOut":
      return 1 - (1 - u) * (1 - u);
    case "easeInOut":
      return u * u * (3 - 2 * u);
    case "hold":
      return 0;
    default:
      return u;
  }
}
