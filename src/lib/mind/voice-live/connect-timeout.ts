/** Hard timeouts for live-voice connect phases (headless / no-device safe). */

export const MIC_PROBE_TIMEOUT_MS = 8_000;
export const MINT_TIMEOUT_MS = 10_000;
export const WS_OPEN_TIMEOUT_MS = 10_000;
export const MIC_START_TIMEOUT_MS = 8_000;
export const MAX_TIMEOUT_MS = 2_147_483_647;
export const MAX_TIMEOUT_MESSAGE_CHARS = 512;

function safeReadProp(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== "object") return undefined;
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

function safeErrorMessage(message: unknown): string {
  if (typeof message === "string") {
    return message.length > MAX_TIMEOUT_MESSAGE_CHARS
      ? message.slice(0, MAX_TIMEOUT_MESSAGE_CHARS)
      : message;
  }
  if (message == null) return "Connect timed out.";
  try {
    const text = String(message);
    return text.length > MAX_TIMEOUT_MESSAGE_CHARS
      ? text.slice(0, MAX_TIMEOUT_MESSAGE_CHARS)
      : text;
  } catch {
    return "Connect timed out.";
  }
}

export class ConnectTimeoutError extends Error {
  readonly phase: "mic" | "mint" | "ws" | "mic-start";
  constructor(phase: ConnectTimeoutError["phase"], message: string) {
    super(safeErrorMessage(message));
    this.name = "ConnectTimeoutError";
    this.phase = phase;
  }
}

function safeIsSignalAborted(signal: AbortSignal | null | undefined): boolean {
  return safeReadProp(signal, "aborted") === true;
}

export function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  phase: ConnectTimeoutError["phase"],
  message: string,
  signal?: AbortSignal | null,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const safePromise = Promise.resolve(promise);
    if (safeIsSignalAborted(signal)) {
      void safePromise.catch(() => undefined);
      reject(Object.assign(new Error("Live voice start was canceled."), { name: "AbortError" }));
      return;
    }
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const cleanup = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (signal && typeof signal === "object") {
        try {
          const removeListener = safeReadProp(signal, "removeEventListener");
          if (typeof removeListener === "function") {
            removeListener.call(signal, "abort", onAbort);
          }
        } catch {
          /* ignore malformed AbortSignal removeEventListener errors */
        }
      }
    };
    const settleResolve = (value: T) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const settleReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const onAbort = () => {
      settleReject(Object.assign(new Error("Live voice start was canceled."), { name: "AbortError" }));
    };
    if (ms !== Number.POSITIVE_INFINITY) {
      const delayMs = Number.isFinite(ms) ? Math.min(MAX_TIMEOUT_MS, Math.max(0, ms)) : 0;
      timer = setTimeout(() => {
        settleReject(new ConnectTimeoutError(phase, message));
      }, delayMs);
    }
    if (signal && typeof signal === "object") {
      try {
        const addListener = safeReadProp(signal, "addEventListener");
        if (typeof addListener === "function") {
          addListener.call(signal, "abort", onAbort, { once: true });
        }
      } catch {
        /* ignore malformed AbortSignal addEventListener errors */
      }
      if (!settled && safeIsSignalAborted(signal)) {
        void safePromise.catch(() => undefined);
        onAbort();
        return;
      }
    }
    safePromise.then(settleResolve, settleReject);
  });
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  return safeReadProp(err, "name") === "AbortError";
}
