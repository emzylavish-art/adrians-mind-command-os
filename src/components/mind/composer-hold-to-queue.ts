/**
 * Pure gesture state machine and keyboard chord matcher for Hold-to-Queue Send.
 * Keeps Hold-to-Queue as a thin adapter over the existing scoped ComposerQueue.
 */

export const HOLD_TO_QUEUE_MS = 380;
export const HOLD_CANCEL_MOVE_PX = 10;
export const CLICK_SUPPRESS_TTL_MS = 120;
export const COMMITTED_PULSE_MS = 320;

export type HoldToQueuePhase = "idle" | "arming" | "committed";

export type HoldPointerInput = {
  pointerId: number;
  button?: number;
  clientX: number;
  clientY: number;
};

export type HoldMoveInput = {
  pointerId: number;
  clientX: number;
  clientY: number;
};

export type HoldUpInput = {
  pointerId: number;
};

export type HoldToQueueControllerOptions = {
  holdMs?: number;
  cancelMovePx?: number;
  suppressTtlMs?: number;
  committedPulseMs?: number;
  isEnabled: () => boolean;
  onCommit: () => void;
  onPhaseChange?: (phase: HoldToQueuePhase) => void;
  vibrate?: () => void;
  setTimer?: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
};

export type HoldToQueueController = {
  pointerDown: (event: HoldPointerInput) => void;
  pointerMove: (event: HoldMoveInput) => void;
  pointerUp: (event: HoldUpInput) => void;
  pointerCancel: (event: HoldUpInput) => void;
  blur: () => void;
  cancelArming: () => void;
  reset: () => void;
  consumeClickSuppression: () => boolean;
  getPhase: () => HoldToQueuePhase;
  dispose: () => void;
};

export function createHoldToQueueController(options: HoldToQueueControllerOptions): HoldToQueueController {
  const holdMs = options.holdMs ?? HOLD_TO_QUEUE_MS;
  const cancelMovePx = options.cancelMovePx ?? HOLD_CANCEL_MOVE_PX;
  const suppressTtlMs = options.suppressTtlMs ?? CLICK_SUPPRESS_TTL_MS;
  const committedPulseMs = options.committedPulseMs ?? COMMITTED_PULSE_MS;
  const setTimer = options.setTimer ?? ((cb, ms) => setTimeout(cb, ms));
  const clearTimer = options.clearTimer ?? ((id) => clearTimeout(id));

  let phase: HoldToQueuePhase = "idle";
  let activePointerId: number | null = null;
  let startX = 0;
  let startY = 0;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let committedTimerId: ReturnType<typeof setTimeout> | null = null;
  let suppressExpiryTimerId: ReturnType<typeof setTimeout> | null = null;
  let suppressNextClick = false;

  const setPhase = (next: HoldToQueuePhase) => {
    if (phase === next) return;
    phase = next;
    options.onPhaseChange?.(next);
  };

  const stopTimer = () => {
    if (timerId !== null) {
      clearTimer(timerId);
      timerId = null;
    }
  };

  const stopCommittedTimer = () => {
    if (committedTimerId !== null) {
      clearTimer(committedTimerId);
      committedTimerId = null;
    }
  };

  const stopSuppressExpiryTimer = () => {
    if (suppressExpiryTimerId !== null) {
      clearTimer(suppressExpiryTimerId);
      suppressExpiryTimerId = null;
    }
  };

  const armSuppressExpiry = () => {
    stopSuppressExpiryTimer();
    if (!suppressNextClick) return;
    suppressExpiryTimerId = setTimer(() => {
      suppressExpiryTimerId = null;
      suppressNextClick = false;
    }, suppressTtlMs);
  };

  const clearAll = (keepSuppression: boolean, keepCommittedPulse: boolean) => {
    stopTimer();
    activePointerId = null;
    if (!keepSuppression) {
      stopSuppressExpiryTimer();
      suppressNextClick = false;
    }
    if (!keepCommittedPulse) {
      stopCommittedTimer();
      setPhase("idle");
    }
  };

  return {
    pointerDown(event) {
      // Ignore secondary/middle mouse clicks and never hijack disabled/Stop states.
      if (event.button !== undefined && event.button !== 0) return;
      if (!options.isEnabled()) {
        clearAll(false, false);
        return;
      }
      if (activePointerId !== null) return;
      stopCommittedTimer();
      stopSuppressExpiryTimer();
      suppressNextClick = false;
      activePointerId = event.pointerId;
      startX = event.clientX;
      startY = event.clientY;
      setPhase("arming");
      timerId = setTimer(() => {
        timerId = null;
        if (activePointerId !== event.pointerId) return;
        if (!options.isEnabled()) {
          clearAll(false, false);
          return;
        }
        suppressNextClick = true;
        setPhase("committed");
        stopCommittedTimer();
        committedTimerId = setTimer(() => {
          committedTimerId = null;
          if (phase === "committed") setPhase("idle");
        }, committedPulseMs);
        try {
          options.vibrate?.();
        } catch {
          /* optional haptic cue */
        }
        options.onCommit();
      }, holdMs);
    },

    pointerMove(event) {
      if (phase !== "arming" || activePointerId !== event.pointerId) return;
      const dist = Math.hypot(event.clientX - startX, event.clientY - startY);
      if (dist > cancelMovePx) {
        // Drag-out cancels both queue and synthesized submit click.
        suppressNextClick = true;
        clearAll(true, false);
        armSuppressExpiry();
      }
    },

    pointerUp(event) {
      if (activePointerId !== event.pointerId) return;
      const keepPulse = phase === "committed";
      const keepSuppression = keepPulse || suppressNextClick;
      clearAll(keepSuppression, keepPulse);
      if (keepSuppression) armSuppressExpiry();
    },

    pointerCancel(event) {
      if (activePointerId !== event.pointerId) return;
      const keepPulse = phase === "committed";
      suppressNextClick = true;
      clearAll(true, keepPulse);
      armSuppressExpiry();
    },

    blur() {
      if (activePointerId === null && phase === "idle") return;
      const keepPulse = phase === "committed";
      const keepSuppression = keepPulse || suppressNextClick;
      clearAll(keepSuppression, keepPulse);
      if (keepSuppression) armSuppressExpiry();
    },

    cancelArming() {
      // Called when canHoldQueue turns false (for example, onCommit clearing draft).
      // Only abort an in-progress arming hold; never wipe click suppression or the committed pulse.
      if (phase !== "arming") return;
      clearAll(suppressNextClick, false);
    },

    reset() {
      clearAll(false, false);
    },

    consumeClickSuppression() {
      stopSuppressExpiryTimer();
      if (!suppressNextClick) return false;
      suppressNextClick = false;
      return true;
    },

    getPhase() {
      return phase;
    },

    dispose() {
      clearAll(false, false);
    },
  };
}

/** Keyboard parity chord for Hold-to-Queue Send: Alt+Enter (ignores IME composing). */
export function isQueueChordKey(event: {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
  keyCode?: number;
}): boolean {
  return (
    event.key === "Enter" &&
    event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    !event.isComposing &&
    event.keyCode !== 229
  );
}
