/** Bounded request AbortSignal combiner with immediate timer & listener cleanup. */

export type RequestSignalHandle = {
  signal: AbortSignal;
  cleanup: () => void;
};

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
      callerSignal.removeEventListener("abort", onCallerAbort);
      onCallerAbort = null;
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
  }, timeoutMs);
  (timer as { unref?: () => void }).unref?.();

  if (callerSignal) {
    onCallerAbort = () => {
      cleanup();
      if (!controller.signal.aborted) {
        controller.abort(callerSignal.reason);
      }
    };
    callerSignal.addEventListener("abort", onCallerAbort, { once: true });
  }

  return { signal: controller.signal, cleanup };
}
