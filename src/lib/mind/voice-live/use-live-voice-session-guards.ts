/**
 * React-free single-read, hostile-getter, bounded-URL, and frozen-snapshot
 * guards used by useLiveVoiceSession.
 */

import type { PipecatWsHealthResult } from "./transport-selector.ts";
import type { LiveVoicePublicState } from "./types.ts";

export const MAX_HEALTH_URL_LEN = 2048;

export function safeReadProp(obj: unknown, key: string): unknown {
  if (obj === null || (typeof obj !== "object" && typeof obj !== "function")) {
    return undefined;
  }
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

export function getSafeLocalStorage(host: unknown = globalThis): Storage | null {
  const storage = safeReadProp(host, "localStorage");
  if (storage === null || typeof storage !== "object") return null;
  const getItem = safeReadProp(storage, "getItem");
  return typeof getItem === "function" ? (storage as Storage) : null;
}

export function getSafeDocument(host: unknown = globalThis): Document | null {
  const doc = safeReadProp(host, "document");
  if (doc === null || typeof doc !== "object") return null;
  return doc as Document;
}

export function safeAbortController(controller: AbortController | null): void {
  if (!controller || typeof controller !== "object") return;
  const abortFn = safeReadProp(controller, "abort");
  if (typeof abortFn !== "function") return;
  try {
    (abortFn as () => void).call(controller);
  } catch {
    /* ignore */
  }
}

export function safeReadAbortSignal(controller: AbortController | null): AbortSignal | undefined {
  if (!controller || typeof controller !== "object") return undefined;
  const signal = safeReadProp(controller, "signal");
  return signal !== null && typeof signal === "object" ? (signal as AbortSignal) : undefined;
}

export function readSafeOptionFn<T extends (...args: never[]) => unknown>(
  options: unknown,
  key: string,
): T | undefined {
  const value = safeReadProp(options, key);
  return typeof value === "function" ? (value as T) : undefined;
}

export function safeInvoke<T extends unknown[]>(
  fn: ((...args: T) => void) | undefined,
  ...args: T
): void {
  if (typeof fn !== "function") return;
  try {
    fn(...args);
  } catch {
    /* isolate consumer callback errors from voice session lifecycle */
  }
}

export function safeInvokeAsync(fn: () => Promise<unknown>): void {
  try {
    void Promise.resolve(fn()).catch(() => {
      /* isolate async start/pressMic rejections from unhandledRejection */
    });
  } catch {
    /* ignore */
  }
}

export function createCanceledHealthResult(targetUrl: unknown): PipecatWsHealthResult {
  const raw = typeof targetUrl === "string" ? targetUrl.trim() : "";
  const url = raw.length > MAX_HEALTH_URL_LEN ? raw.slice(0, MAX_HEALTH_URL_LEN) : raw;
  return Object.freeze({
    ok: false,
    url,
    latencyMs: 0,
    error: "Health check canceled.",
  });
}

export function safeReadLastTranscript(session: unknown): string {
  const raw = safeReadProp(session, "lastTranscript");
  return typeof raw === "string" ? raw : "";
}

export const INACTIVE_IMAGE_CONTEXT_RESULT = Object.freeze({
  native: false,
  captionSent: false,
  note: "Live voice session is not active; using chat vision fallback.",
});

export const OFF_STATE: LiveVoicePublicState = Object.freeze({
  phase: "off",
  uiAttr: "off",
  label: "Off",
  level: 0,
  muted: false,
  error: null,
  active: false,
  modeBadge: "Direct",
});
