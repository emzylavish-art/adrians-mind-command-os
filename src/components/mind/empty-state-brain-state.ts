/**
 * Pure visibility and rotation state helpers for the selective 3D empty-state brain.
 * Keeps the brain strictly confined to the empty chat state (never covers active text,
 * drafts, attachments, queued sends, or in-flight responses).
 */

export type EmptyStateBrainVisibilityInput = {
  hasMessages: boolean;
  draft: string;
  queuedCount: number;
  busy?: boolean;
  hasAttachments?: boolean;
};

export type BrainRotation = {
  yaw: number;
  pitch: number;
};

export const BRAIN_PITCH_MIN = -1.1;
export const BRAIN_PITCH_MAX = 1.1;
export const BRAIN_DRAG_SENSITIVITY = 0.0085;
export const BRAIN_KEY_STEP = 0.18;

export function shouldShowEmptyStateBrain(input: EmptyStateBrainVisibilityInput): boolean {
  return (
    !input.hasMessages &&
    input.draft.trim().length === 0 &&
    input.queuedCount === 0 &&
    !input.busy &&
    !input.hasAttachments
  );
}

export function clampPitch(radians: number): number {
  if (!Number.isFinite(radians)) return 0;
  return Math.max(BRAIN_PITCH_MIN, Math.min(BRAIN_PITCH_MAX, radians));
}

export function applyDragRotation(
  current: BrainRotation,
  dx: number,
  dy: number,
  sensitivity = BRAIN_DRAG_SENSITIVITY,
): BrainRotation {
  const safeDx = Number.isFinite(dx) ? dx : 0;
  const safeDy = Number.isFinite(dy) ? dy : 0;
  return {
    yaw: current.yaw + safeDx * sensitivity,
    pitch: clampPitch(current.pitch + safeDy * sensitivity),
  };
}
