/** Bounded request AbortSignal combiner with immediate timer & listener cleanup. */

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMER_MS = 2_147_483_647;

export type RequestSignalHandle = {
  signal: AbortSignal;
  cleanup: () => void;
};

function normalizeTimerMs(raw: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
    return DEFAULT_TIMEOUT_MS;
  }
  return Math.max(1, Math.min(MAX_TIMER_MS, Math.trunc(raw)));
}

function readSignalAborted(signal: AbortSignal | undefined): boolean {
  if (!signal || typeof signal !== "object") return false;
  try {
    return Boolean(signal.aborted);
  } catch {
    return false;
  }
}

function readSignalReason(signal: AbortSignal | undefined): unknown {
  if (!signal || typeof signal !== "object") return undefined;
  try {
    return signal.reason;
  } catch {
    return undefined;
  }
}

/**
 * Combine a bounded timeout with an optional caller AbortSignal.
 * Call `cleanup()` in a `finally` block so timers and abort listeners are released
 * immediately when the request settles.
 */
export function createRequestSignal(
  timeoutMs: number,
  callerSignal?: AbortSignal,
): RequestSignalHandle {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let onCallerAbort: (() => void) | null = null;

  const cleanup = () => {
    if (timer != null) {
      clearTimeout(timer);
      timer = null;
    }
    if (callerSignal && typeof callerSignal === "object" && onCallerAbort) {
      const listener = onCallerAbort;
      onCallerAbort = null;
      try {
        const removeEventListener = callerSignal.removeEventListener;
        if (typeof removeEventListener === "function") {
          removeEventListener.call(callerSignal, "abort", listener);
        }
      } catch {
        /* ignore */
      }
    }
  };

  if (readSignalAborted(callerSignal)) {
    controller.abort(readSignalReason(callerSignal));
    return Object.freeze({ signal: controller.signal, cleanup });
  }

  timer = setTimeout(() => {
    timer = null;
    cleanup();
    if (!controller.signal.aborted) {
      controller.abort(
        typeof DOMException === "function"
          ? new DOMException("The operation was aborted due to timeout", "TimeoutError")
          : new Error("The operation was aborted due to timeout"),
      );
    }
  }, normalizeTimerMs(timeoutMs));
  try {
    const unref = (timer as { unref?: unknown }).unref;
    if (typeof unref === "function") {
      unref.call(timer);
    }
  } catch {
    /* ignore */
  }

  if (callerSignal && typeof callerSignal === "object") {
    onCallerAbort = () => {
      cleanup();
      if (!controller.signal.aborted) {
        controller.abort(readSignalReason(callerSignal));
      }
    };
    try {
      const addEventListener = callerSignal.addEventListener;
      if (typeof addEventListener === "function") {
        addEventListener.call(callerSignal, "abort", onCallerAbort, { once: true });
        // Close TOCTOU window if callerSignal aborted right before listener registration.
        if (readSignalAborted(callerSignal)) {
          cleanup();
          if (!controller.signal.aborted) {
            controller.abort(readSignalReason(callerSignal));
          }
        }
      } else {
        onCallerAbort = null;
      }
    } catch {
      onCallerAbort = null;
    }
  }

  return Object.freeze({ signal: controller.signal, cleanup });
}
