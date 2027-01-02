export type FloatingPosition = {
  left: number;
  top: number;
};

export const FLOATING_STORAGE_PREFIX = "amcos.float-pos.v1.";
export const FLOATING_DRAG_THRESHOLD_PX = 6;
export const FLOATING_EDGE_MARGIN_PX = 6;

export function clampFloatingPosition(
  pos: FloatingPosition,
  width: number,
  height: number,
  viewportW: number,
  viewportH: number,
  margin = FLOATING_EDGE_MARGIN_PX,
): FloatingPosition {
  const maxLeft = Math.max(margin, viewportW - Math.max(0, width) - margin);
  const maxTop = Math.max(margin, viewportH - Math.max(0, height) - margin);
  const left = Number.isFinite(pos.left) ? pos.left : margin;
  const top = Number.isFinite(pos.top) ? pos.top : margin;
  return {
    left: Math.round(Math.min(Math.max(margin, left), maxLeft)),
    top: Math.round(Math.min(Math.max(margin, top), maxTop)),
  };
}

export function isDragExceeded(
  startX: number,
  startY: number,
  currentX: number,
  currentY: number,
  threshold = FLOATING_DRAG_THRESHOLD_PX,
): boolean {
  const dx = currentX - startX;
  const dy = currentY - startY;
  return Math.hypot(dx, dy) >= threshold;
}

export function floatingStorageKey(id: string): string {
  const clean = id.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-");
  return `${FLOATING_STORAGE_PREFIX}${clean || "widget"}`;
}

export function parseStoredFloatingPosition(raw: string | null): FloatingPosition | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { left?: unknown; top?: unknown } | null;
    if (
      parsed &&
      typeof parsed.left === "number" &&
      Number.isFinite(parsed.left) &&
      typeof parsed.top === "number" &&
      Number.isFinite(parsed.top)
    ) {
      return { left: parsed.left, top: parsed.top };
    }
  } catch {
    /* ignore malformed stored coordinate */
  }
  return null;
}

export function nudgeFloatingPosition(
  current: FloatingPosition,
  key: string,
  shiftKey = false,
): FloatingPosition | null {
  const step = shiftKey ? 40 : 16;
  if (key === "ArrowLeft") return { left: current.left - step, top: current.top };
  if (key === "ArrowRight") return { left: current.left + step, top: current.top };
  if (key === "ArrowUp") return { left: current.left, top: current.top - step };
  if (key === "ArrowDown") return { left: current.left, top: current.top + step };
  return null;
}
