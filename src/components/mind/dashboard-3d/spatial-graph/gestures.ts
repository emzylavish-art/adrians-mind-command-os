/** Spatial Graph gesture + keyboard recognition — pure functions over input
 * samples so pointer, touch and keyboard all drive the same actions and the
 * logic is unit-testable without a DOM.
 */

export type SpatialKeyAction =
  | "morph-next"
  | "morph-prev"
  | "clean"
  | "orbit"
  | "record"
  | "pick-shape"
  | "focus-drawer"
  | "focus-tree"
  | "spread-in"
  | "spread-out";

export type TouchSample = { id: number; x: number; y: number };

/** Distance across the first two active touches (pinch basis). */
export function pinchDistance(touches: readonly TouchSample[]): number | null {
  if (touches.length < 2) return null;
  const [a, b] = touches;
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Scale ratio from the previous pinch distance; null when not pinching. */
export function pinchScale(previous: number | null, current: number | null): number | null {
  if (previous == null || current == null || previous < 8 || current < 8) return null;
  return current / previous;
}

/** Pinch spreads explode clusters (scale > 1) and gathers them (scale < 1). */
export function applyPinchToSpread(spread: number, scale: number): number {
  const next = spread * scale;
  return Math.max(0, Math.min(1.6, next));
}

export type SwipeSample = { x: number; y: number; time: number };

/** A fast horizontal drag (≥90px within 420ms, mostly horizontal) is a swipe. */
export function recognizeSwipe(samples: readonly SwipeSample[]): "left" | "right" | null {
  if (samples.length < 2) return null;
  const first = samples[0];
  const last = samples[samples.length - 1];
  const dx = last.x - first.x;
  const dy = last.y - first.y;
  const dt = last.time - first.time;
  if (dt <= 0 || dt > 420) return null;
  if (Math.abs(dx) < 90 || Math.abs(dx) <= Math.abs(dy) * 1.4) return null;
  return dx < 0 ? "left" : "right";
}

/** Map the bottom-bar / reference keys. Plain "r" is NOT claimed here — it
 * stays the canvas camera-reset key from the original surface. */
export function spatialKeyAction(key: string, shiftKey: boolean, metaKey: boolean): SpatialKeyAction | null {
  if (metaKey) return null;
  const k = key.toLowerCase();
  if (k === " " || key === "Spacebar") return "morph-next";
  if (k === "c") return "clean";
  if (k === "o") return "orbit";
  if (k === "r" && shiftKey) return "record";
  if (key === "[" || key === "{") return "morph-prev";
  if (key === "]" || key === "}") return "morph-next";
  if (k === "p") return "pick-shape";
  if (k === "u") return "focus-drawer";
  if (k === "y") return "focus-tree";
  if (k === "-" || key === "_") return "spread-in";
  if (k === "=" || key === "+") return "spread-out";
  return null;
}

/** Whether the spatial layer may claim a keystroke (not typing, no palette). */
export function spatialKeyEligible(target: EventTarget | null, paletteOpen: boolean): boolean {
  if (paletteOpen) return false;
  const el = target as { tagName?: string; isContentEditable?: boolean } | null;
  if (el && typeof el === "object" && typeof el.tagName === "string") {
    const tag = el.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable === true) return false;
  }
  return true;
}
