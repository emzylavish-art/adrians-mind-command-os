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
    if (callerSignal && onCallerAbort) {
      const listener = onCallerAbort;
      onCallerAbort = null;
      if (typeof callerSignal.removeEventListener === "function") {
        try {
          callerSignal.removeEventListener("abort", listener);
        } catch {
          /* ignore */
        }
      }
    }
  };

  if (callerSignal?.aborted) {
    controller.abort(callerSignal.reason);
    return { signal: controller.signal, cleanup };
  }

  timer = setTimeout(() => {
    timer = null;
    if (!controller.signal.aborted) {
      controller.abort(
        typeof DOMException === "function"
          ? new DOMException("The operation was aborted due to timeout", "TimeoutError")
          : new Error("The operation was aborted due to timeout"),
      );
    }
  }, normalizeTimerMs(timeoutMs));
  (timer as { unref?: () => void }).unref?.();

  if (callerSignal && typeof callerSignal.addEventListener === "function") {
    onCallerAbort = () => {
      cleanup();
      if (!controller.signal.aborted) {
        controller.abort(callerSignal.reason);
      }
    };
    try {
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    } catch {
      onCallerAbort = null;
    }
  }

  return { signal: controller.signal, cleanup };
}
