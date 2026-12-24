/** Hard timeouts for live-voice connect phases (headless / no-device safe). */

export const MIC_PROBE_TIMEOUT_MS = 8_000;
export const MINT_TIMEOUT_MS = 10_000;
export const WS_OPEN_TIMEOUT_MS = 10_000;
export const MIC_START_TIMEOUT_MS = 8_000;
export const MAX_TIMEOUT_MS = 2_147_483_647;

export class ConnectTimeoutError extends Error {
  readonly phase: "mic" | "mint" | "ws" | "mic-start";
  constructor(phase: ConnectTimeoutError["phase"], message: string) {
    super(message);
    this.name = "ConnectTimeoutError";
    this.phase = phase;
  }
}

export function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  phase: ConnectTimeoutError["phase"],
  message: string,
  signal?: AbortSignal | null,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      void promise.catch(() => undefined);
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
      signal?.removeEventListener("abort", onAbort);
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
    signal?.addEventListener("abort", onAbort, { once: true });
    promise.then(settleResolve, settleReject);
  });
}

export function isAbortError(err: unknown): boolean {
  return (
    (err instanceof Error && err.name === "AbortError") ||
    (typeof err === "object" && err !== null && "name" in err && (err as { name: string }).name === "AbortError")
  );
}
