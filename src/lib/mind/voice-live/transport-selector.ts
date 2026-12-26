/**
 * Runtime voice transport selector bridging Pipecat primary / whisper-loop
 * WebSocket sessions (PipecatVoiceSession) and xAI Realtime sessions
 * (LiveVoiceSession) behind a single controller with honest fallback reporting.
 */

import { formatVoiceClientError } from "../voice/errors.ts";
import { getVoiceMode } from "../voice/mode-store.ts";
import { readStoredVoiceChoice } from "../voice/voices.ts";
import {
  LiveVoiceSession,
  type LiveSessionDeps,
  type LiveSessionHandlers,
  type MintSecretResult,
} from "./live-session.ts";
import {
  DEFAULT_PIPECAT_SAMPLE_RATE,
  DEFAULT_PIPECAT_WS_URL,
  PipecatVoiceSession,
  type PipecatSessionDeps,
  type PipecatSessionHandlers,
  type PipelineMode,
} from "./pipecat-session.ts";
import {
  acquireLiveVoiceOccupancy,
  releaseLiveVoiceOccupancy,
} from "./occupancy.ts";
import { createLivePlayback } from "./playback.ts";
import { LiveSpeakerGain, readStoredVolume } from "./speaker-gain.ts";
import type { LiveVoicePublicState } from "./types.ts";

let transportOccupancyOwnerSeq = 0;

function safeReadProp<T = unknown>(obj: unknown, key: string): T | undefined {
  if (obj === null || (typeof obj !== "object" && typeof obj !== "function")) return undefined;
  try {
    return (obj as Record<string, unknown>)[key] as T;
  } catch {
    return undefined;
  }
}

function freezeResult<T extends object>(value: T): T {
  return Object.freeze(value);
}

function safeStorageGetItem(storage: Pick<Storage, "getItem"> | null | undefined, key: string): unknown {
  try {
    if (!storage || typeof storage !== "object" || Array.isArray(storage)) return null;
    const getItem = safeReadProp<Storage["getItem"]>(storage, "getItem");
    if (typeof getItem !== "function") return null;
    return getItem.call(storage, key);
  } catch {
    return null;
  }
}

function safeStorageSetItem(
  storage: Pick<Storage, "setItem"> | null | undefined,
  key: string,
  value: string,
): void {
  try {
    if (!storage || typeof storage !== "object" || Array.isArray(storage)) return;
    const setItem = safeReadProp<Storage["setItem"]>(storage, "setItem");
    if (typeof setItem === "function") {
      setItem.call(storage, key, value);
    }
  } catch {
    /* private mode */
  }
}

function getSafeLocalStorage(): Storage | null {
  try {
    const storage = safeReadProp<Storage>(globalThis, "localStorage");
    if (!storage || typeof storage !== "object" || Array.isArray(storage)) return null;
    const getItem = safeReadProp<Storage["getItem"]>(storage, "getItem");
    if (typeof getItem !== "function") return null;
    return storage;
  } catch {
    return null;
  }
}

function safeIsSignalAborted(signal?: AbortSignal | null): boolean {
  try {
    if (!signal || typeof signal !== "object" || Array.isArray(signal)) return false;
    return safeReadProp<unknown>(signal, "aborted") === true;
  } catch {
    return false;
  }
}

export const MAX_TRANSPORT_ERROR_MESSAGE_LEN = 2048;

function safeErrorMessage(caught: unknown, fallback: string): string {
  try {
    if (caught instanceof Error) {
      const msg = safeReadProp<unknown>(caught, "message");
      if (typeof msg === "string") {
        const bounded =
          msg.length > MAX_TRANSPORT_ERROR_MESSAGE_LEN
            ? msg.slice(0, MAX_TRANSPORT_ERROR_MESSAGE_LEN)
            : msg;
        if (bounded.trim()) return bounded;
      }
    }
  } catch {
    /* ignore hostile Error getters */
  }
  return fallback;
}

function safeNowMs(): number {
  try {
    const perf = safeReadProp<Performance>(globalThis, "performance");
    const nowFn = safeReadProp<() => number>(perf, "now");
    if (perf && typeof nowFn === "function") {
      const t = nowFn.call(perf);
      if (typeof t === "number" && Number.isFinite(t)) return t;
    }
  } catch {
    /* ignore hostile performance.now */
  }
  return Date.now();
}

export const PIPELINE_MODE_STORAGE_KEY = "amcos.voice.pipeline.mode.v1";
export const PIPECAT_WS_URL_STORAGE_KEY = "amcos.voice.pipecat.wsUrl.v1";
export const PIPECAT_WIRE_SAMPLE_RATE_STORAGE_KEY = "amcos.voice.pipecat.wireSampleRate.v1";

export type PipecatWireSampleRate = 16000 | 8000;

export type VoiceTransportKind = "pipecat" | "xai_realtime";

export type VoiceTransportResolution = {
  requestedMode: PipelineMode;
  activeMode: PipelineMode;
  transport: VoiceTransportKind;
  fallbackReason: string | null;
};

export function isValidPipelineMode(value: unknown): value is PipelineMode {
  return value === "pipecat" || value === "whisper_loop" || value === "xai_realtime";
}

export function transportForPipelineMode(mode: PipelineMode): VoiceTransportKind {
  return mode === "xai_realtime" ? "xai_realtime" : "pipecat";
}

export function pipelineModeBadge(mode: PipelineMode): string {
  if (mode === "whisper_loop") return "Whisper";
  if (mode === "pipecat") return "Pipecat";
  return "Direct";
}

export function readStoredPipelineMode(
  storage?: Pick<Storage, "getItem"> | null,
  fallback: PipelineMode = "xai_realtime",
): PipelineMode {
  const safeFallback: PipelineMode = isValidPipelineMode(fallback) ? fallback : "xai_realtime";
  const raw = safeStorageGetItem(storage, PIPELINE_MODE_STORAGE_KEY);
  return isValidPipelineMode(raw) ? raw : safeFallback;
}

export function writeStoredPipelineMode(
  mode: PipelineMode,
  storage?: Pick<Storage, "setItem"> | null,
): PipelineMode {
  const valid: PipelineMode = isValidPipelineMode(mode) ? mode : "xai_realtime";
  safeStorageSetItem(storage, PIPELINE_MODE_STORAGE_KEY, valid);
  return valid;
}

const CONTROL_AND_BIDI_RE =
  /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
const INVALID_WS_TOKEN_RE = /[\u0000-\u001f\u007f\s,]/;
export const MAX_PIPECAT_WS_URL_LEN = 2048;
export const MAX_PIPECAT_WS_URL_SCAN_LEN = MAX_PIPECAT_WS_URL_LEN * 4;
export const MAX_VOICE_SECRET_TOKEN_LEN = 4096;
export const MAX_VOICE_SECRET_TOKEN_SCAN_LEN = MAX_VOICE_SECRET_TOKEN_LEN * 4;
export const MAX_IMAGE_CAPTION_SCAN_LEN = 65_536;

function isSafeWsUrl(raw: unknown): raw is string {
  if (typeof raw !== "string" || raw.length > MAX_PIPECAT_WS_URL_SCAN_LEN) return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_PIPECAT_WS_URL_LEN || CONTROL_AND_BIDI_RE.test(trimmed)) {
    return false;
  }
  if (!/^wss?:\/\//i.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") return false;
    if (!parsed.hostname) return false;
    if (parsed.username || parsed.password) return false;
    return true;
  } catch {
    return false;
  }
}

export function sanitizePipecatWsUrl(
  raw: unknown,
  fallback: string = DEFAULT_PIPECAT_WS_URL,
): string {
  const safeFallback = isSafeWsUrl(fallback) ? fallback.trim() : DEFAULT_PIPECAT_WS_URL;
  return isSafeWsUrl(raw) ? raw.trim() : safeFallback;
}

export function readStoredPipecatWsUrl(
  storage?: Pick<Storage, "getItem"> | null,
  fallback: string = DEFAULT_PIPECAT_WS_URL,
): string {
  const safeFallback = sanitizePipecatWsUrl(fallback, DEFAULT_PIPECAT_WS_URL);
  const raw = safeStorageGetItem(storage, PIPECAT_WS_URL_STORAGE_KEY);
  return sanitizePipecatWsUrl(raw, safeFallback);
}

export function writeStoredPipecatWsUrl(
  url: string,
  storage?: Pick<Storage, "setItem"> | null,
): string {
  const valid = sanitizePipecatWsUrl(url, DEFAULT_PIPECAT_WS_URL);
  safeStorageSetItem(storage, PIPECAT_WS_URL_STORAGE_KEY, valid);
  return valid;
}

export function isValidPipecatWireSampleRate(value: unknown): value is PipecatWireSampleRate {
  return value === 16_000 || value === 8_000;
}

export function readStoredPipecatWireSampleRate(
  storage?: Pick<Storage, "getItem"> | null,
  fallback: PipecatWireSampleRate = DEFAULT_PIPECAT_SAMPLE_RATE,
): PipecatWireSampleRate {
  const safeFallback: PipecatWireSampleRate = isValidPipecatWireSampleRate(fallback)
    ? fallback
    : DEFAULT_PIPECAT_SAMPLE_RATE;
  const rawVal = safeStorageGetItem(storage, PIPECAT_WIRE_SAMPLE_RATE_STORAGE_KEY);
  const raw = typeof rawVal === "string" && rawVal.length <= 64 ? rawVal.trim() : "";
  if (!raw) return safeFallback;
  const parsed = Number(raw);
  return isValidPipecatWireSampleRate(parsed) ? parsed : safeFallback;
}

export function resolveInitialLiveVoiceConfig(
  options: {
    pipelineMode?: unknown;
    pipecatWsUrl?: unknown;
    wireSampleRate?: unknown;
  } = {},
  storage?: Pick<Storage, "getItem"> | null,
): {
  pipelineMode: PipelineMode;
  pipecatWsUrl: string;
  wireSampleRate: PipecatWireSampleRate;
} {
  const opts = options && typeof options === "object" && !Array.isArray(options) ? options : {};
  const rawMode = safeReadProp<unknown>(opts, "pipelineMode");
  const rawWsUrl = safeReadProp<unknown>(opts, "pipecatWsUrl");
  const rawRate = safeReadProp<unknown>(opts, "wireSampleRate");
  const storedMode = readStoredPipelineMode(storage);
  const storedWsUrl = readStoredPipecatWsUrl(storage);
  const storedRate = readStoredPipecatWireSampleRate(storage);
  return freezeResult({
    pipelineMode: isValidPipelineMode(rawMode) ? rawMode : storedMode,
    pipecatWsUrl: sanitizePipecatWsUrl(rawWsUrl, storedWsUrl),
    wireSampleRate: isValidPipecatWireSampleRate(rawRate) ? rawRate : storedRate,
  });
}

export function createSafeVoiceSecretMinter(
  fetchSecret: () => Promise<unknown>,
): LiveSessionDeps["mintSecret"] {
  return async (signal?: AbortSignal): Promise<MintSecretResult> => {
    try {
      if (safeIsSignalAborted(signal)) {
        return freezeResult({ ok: false, error: "Voice start canceled." });
      }
      const secret = await fetchSecret();
      if (safeIsSignalAborted(signal)) {
        return freezeResult({ ok: false, error: "Voice start canceled." });
      }
      if (!secret || typeof secret !== "object" || Array.isArray(secret) || !("ok" in secret)) {
        return freezeResult({ ok: false, error: formatVoiceClientError(secret) });
      }
      const rawOk = safeReadProp<unknown>(secret, "ok");
      if (rawOk !== true) {
        return freezeResult({ ok: false, error: formatVoiceClientError(secret) });
      }
      const rawValue = safeReadProp<unknown>(secret, "value");
      const value =
        typeof rawValue === "string" && rawValue.length <= MAX_VOICE_SECRET_TOKEN_SCAN_LEN
          ? rawValue.trim()
          : "";
      if (!value || value.length > MAX_VOICE_SECRET_TOKEN_LEN || INVALID_WS_TOKEN_RE.test(value)) {
        return freezeResult({ ok: false, error: "Voice secret service returned no token." });
      }
      const rawExpiresAt = safeReadProp<unknown>(secret, "expiresAt");
      const expiresAt =
        typeof rawExpiresAt === "number" &&
        Number.isFinite(rawExpiresAt) &&
        rawExpiresAt > 0
          ? rawExpiresAt
          : 0;
      return freezeResult({ ok: true, value, expiresAt });
    } catch (caught) {
      if (safeIsSignalAborted(signal)) {
        return freezeResult({ ok: false, error: "Voice start canceled." });
      }
      return freezeResult({ ok: false, error: formatVoiceClientError(caught) });
    }
  };
}

export function writeStoredPipecatWireSampleRate(
  rate: number,
  storage?: Pick<Storage, "setItem"> | null,
): PipecatWireSampleRate {
  const valid: PipecatWireSampleRate = isValidPipecatWireSampleRate(rate)
    ? rate
    : DEFAULT_PIPECAT_SAMPLE_RATE;
  safeStorageSetItem(storage, PIPECAT_WIRE_SAMPLE_RATE_STORAGE_KEY, String(valid));
  return valid;
}

export type PipecatWsHealthResult =
  | { ok: true; url: string; latencyMs: number }
  | { ok: false; url: string; latencyMs: number; error: string };

/**
 * Probe reachability of a Pipecat WebSocket endpoint by performing a real
 * WebSocket handshake and closing cleanly on open.
 */
export async function probePipecatWsHealth(
  url: string,
  options: { timeoutMs?: number; WebSocketImpl?: typeof WebSocket; signal?: AbortSignal } = {},
): Promise<PipecatWsHealthResult> {
  if (typeof url !== "string") {
    return freezeResult({
      ok: false,
      url: "",
      latencyMs: 0,
      error: "URL must be a string.",
    });
  }
  if (url.length > MAX_PIPECAT_WS_URL_SCAN_LEN) {
    return freezeResult({
      ok: false,
      url: url.slice(0, MAX_PIPECAT_WS_URL_LEN).trim(),
      latencyMs: 0,
      error: `WebSocket URL exceeds ${MAX_PIPECAT_WS_URL_LEN} characters.`,
    });
  }
  const trimmed = url.trim();
  if (trimmed.length > MAX_PIPECAT_WS_URL_LEN) {
    return freezeResult({
      ok: false,
      url: trimmed.slice(0, MAX_PIPECAT_WS_URL_LEN),
      latencyMs: 0,
      error: `WebSocket URL exceeds ${MAX_PIPECAT_WS_URL_LEN} characters.`,
    });
  }
  if (!trimmed || CONTROL_AND_BIDI_RE.test(trimmed)) {
    return freezeResult({
      ok: false,
      url: trimmed,
      latencyMs: 0,
      error: "URL contains invalid control or bidirectional characters.",
    });
  }
  if (!/^wss?:\/\//i.test(trimmed)) {
    return freezeResult({
      ok: false,
      url: trimmed,
      latencyMs: 0,
      error: "URL must start with ws:// or wss://",
    });
  }
  try {
    const parsed = new URL(trimmed);
    if (!parsed.hostname) {
      return freezeResult({ ok: false, url: trimmed, latencyMs: 0, error: "URL is missing a hostname." });
    }
    if (parsed.username || parsed.password) {
      return freezeResult({
        ok: false,
        url: trimmed,
        latencyMs: 0,
        error: "WebSocket URL must not include embedded credentials.",
      });
    }
  } catch {
    return freezeResult({ ok: false, url: trimmed, latencyMs: 0, error: "Invalid WebSocket URL." });
  }

  const opts = options && typeof options === "object" && !Array.isArray(options) ? options : {};
  const rawWsImpl = safeReadProp<typeof WebSocket>(opts, "WebSocketImpl");
  const WsCtor =
    rawWsImpl ??
    safeReadProp<typeof WebSocket>(globalThis, "WebSocket");
  if (typeof WsCtor !== "function") {
    return freezeResult({
      ok: false,
      url: trimmed,
      latencyMs: 0,
      error: "WebSocket is unavailable in this runtime.",
    });
  }

  const callerSignal = safeReadProp<AbortSignal>(opts, "signal");
  if (safeIsSignalAborted(callerSignal)) {
    return freezeResult({
      ok: false,
      url: trimmed,
      latencyMs: 0,
      error: "Health check canceled.",
    });
  }

  const rawTimeout = safeReadProp<unknown>(opts, "timeoutMs");
  const timeoutMs =
    typeof rawTimeout === "number" && Number.isFinite(rawTimeout)
      ? Math.min(2_147_483_647, Math.max(200, rawTimeout))
      : 3_000;
  const startedAt = safeNowMs();
  const elapsed = () => {
    const delta = safeNowMs() - startedAt;
    return Number.isFinite(delta) ? Math.max(0, Math.round(delta)) : 0;
  };

  return new Promise<PipecatWsHealthResult>((resolve) => {
    let settled = false;
    let ws: WebSocket | null = null;
    let onOpen: (() => void) | null = null;
    let onError: (() => void) | null = null;
    let onClose: ((ev: CloseEvent) => void) | null = null;
    let onAbort: (() => void) | null = null;

    const finish = (res: PipecatWsHealthResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (callerSignal && onAbort) {
        try {
          const removeAbort = safeReadProp<(type: string, fn: () => void) => void>(
            callerSignal,
            "removeEventListener",
          );
          if (typeof removeAbort === "function") removeAbort.call(callerSignal, "abort", onAbort);
        } catch {
          /* ignore */
        }
        onAbort = null;
      }
      const wsRemove = safeReadProp<(type: string, fn: (...args: any[]) => void) => void>(
        ws,
        "removeEventListener",
      );
      if (ws && typeof wsRemove === "function") {
        try {
          if (onOpen) wsRemove.call(ws, "open", onOpen);
          if (onError) wsRemove.call(ws, "error", onError);
          if (onClose) wsRemove.call(ws, "close", onClose);
        } catch {
          /* ignore */
        }
      }
      onOpen = null;
      onError = null;
      onClose = null;
      resolve(freezeResult(res));
    };
    const timer = setTimeout(() => {
      finish({
        ok: false,
        url: trimmed,
        latencyMs: elapsed(),
        error: `Timed out after ${timeoutMs} ms`,
      });
      try {
        ws?.close();
      } catch {
        /* ignore */
      }
    }, timeoutMs);
    (timer as { unref?: () => void }).unref?.();

    try {
      ws = new WsCtor(trimmed);
    } catch (caught) {
      finish({
        ok: false,
        url: trimmed,
        latencyMs: elapsed(),
        error: safeErrorMessage(caught, "Failed to construct WebSocket."),
      });
      return;
    }

    onOpen = () => {
      const latencyMs = elapsed();
      finish({ ok: true, url: trimmed, latencyMs });
      try {
        ws?.close(1000, "health-check");
      } catch {
        /* ignore */
      }
    };

    onError = () => {
      finish({
        ok: false,
        url: trimmed,
        latencyMs: elapsed(),
        error: "WebSocket connection refused or failed.",
      });
      try {
        ws?.close();
      } catch {
        /* ignore */
      }
    };

    onClose = (ev) => {
      let code = 1006;
      try {
        const rawCode = ev?.code;
        if (typeof rawCode === "number" && Number.isFinite(rawCode) && rawCode > 0) {
          code = rawCode;
        }
      } catch {
        code = 1006;
      }
      finish({
        ok: false,
        url: trimmed,
        latencyMs: elapsed(),
        error: `Closed before open (code ${code})`,
      });
    };

    try {
      ws.addEventListener("open", onOpen);
      ws.addEventListener("error", onError);
      ws.addEventListener("close", onClose);
    } catch (caught) {
      try {
        ws?.close();
      } catch {
        /* ignore */
      }
      finish({
        ok: false,
        url: trimmed,
        latencyMs: elapsed(),
        error: safeErrorMessage(caught, "Failed to attach WebSocket listeners."),
      });
      return;
    }

    if (callerSignal) {
      const cancelHealthCheck = () => {
        finish({
          ok: false,
          url: trimmed,
          latencyMs: elapsed(),
          error: "Health check canceled.",
        });
        try {
          ws?.close();
        } catch {
          /* ignore */
        }
      };
      onAbort = cancelHealthCheck;
      try {
        const addAbort = safeReadProp<
          (type: string, fn: () => void, options?: { once?: boolean }) => void
        >(callerSignal, "addEventListener");
        if (typeof addAbort === "function") {
          addAbort.call(callerSignal, "abort", onAbort, { once: true });
        } else {
          onAbort = null;
        }
      } catch {
        onAbort = null;
      }
      if (safeIsSignalAborted(callerSignal)) {
        cancelHealthCheck();
        return;
      }
    }
  });
}

export type PipecatSessionLike = Pick<
  PipecatVoiceSession,
  | "isActive"
  | "mode"
  | "currentPhase"
  | "start"
  | "stop"
  | "setMuted"
  | "sendText"
  | "setPipelineMode"
  | "sendBargeIn"
> & {
  setWireSampleRate?: (sampleRate: number) => boolean;
};

export type XaiSessionLike = Pick<
  LiveVoiceSession,
  | "speaker"
  | "isActive"
  | "lastTranscript"
  | "pressMic"
  | "start"
  | "end"
  | "toggleMute"
  | "sendText"
  | "attachImageContext"
> & {
  setMuted?: (next: boolean) => void;
};

export type VoiceTransportHandlers = {
  onState?: (state: LiveVoicePublicState) => void;
  onUserTranscript?: (text: string) => void;
  onAssistantTranscript?: (text: string) => void;
  onError?: (message: string) => void;
  onNotice?: (message: string) => void;
  onTransportChange?: (resolution: VoiceTransportResolution) => void;
  onAudioChunk?: PipecatSessionHandlers["onAudioChunk"];
  onInterrupted?: PipecatSessionHandlers["onInterrupted"];
  onWireConfig?: PipecatSessionHandlers["onWireConfig"];
  onNegotiatedWireSampleRateChange?: (sampleRate: number | null) => void;
};

export type VoiceTransportDeps = {
  pipelineMode?: PipelineMode;
  pipecatWsUrl?: string;
  wireSampleRate?: PipecatWireSampleRate;
  allowFallback?: boolean;
  mintSecret: LiveSessionDeps["mintSecret"];
  isOverlayMicOpen?: () => boolean;
  getMode?: LiveSessionDeps["getMode"];
  getVoiceId?: LiveSessionDeps["getVoiceId"];
  speaker?: LiveSpeakerGain;
  pipecatDeps?: Omit<PipecatSessionDeps, "url">;
  createPipecatSession?: (
    handlers: PipecatSessionHandlers,
    deps: PipecatSessionDeps,
  ) => PipecatSessionLike;
  createXaiSession?: (
    handlers: LiveSessionHandlers,
    deps: LiveSessionDeps,
  ) => XaiSessionLike;
};

export class VoiceTransportController {
  readonly speaker: LiveSpeakerGain;
  private readonly ownsSpeaker: boolean;
  private disposed = false;
  private handlers: VoiceTransportHandlers;
  private deps: VoiceTransportDeps;
  private requestedMode: PipelineMode;
  private activeMode: PipelineMode;
  private activeTransport: VoiceTransportKind;
  private fallbackReason: string | null = null;
  private pipecatSession: PipecatSessionLike | null = null;
  private xaiSession: XaiSessionLike | null = null;
  private pipecatMuted = false;
  private lastUserTranscript = "";
  private lastPipecatError: string | null = null;
  private currentPipecatWsUrl: string;
  private currentWireSampleRate: PipecatWireSampleRate;
  private currentNegotiatedWireSampleRate: number | null = null;
  private startGeneration = 0;
  private startInFlightGen: number | null = null;
  private wantActive = false;
  private modeUpdatedDuringStart = false;

  private get isStarting(): boolean {
    return this.startInFlightGen !== null && this.startInFlightGen === this.startGeneration;
  }
  private readonly occupancyOwner = `voice-transport-${++transportOccupancyOwnerSeq}`;

  constructor(handlers: VoiceTransportHandlers = {}, deps: VoiceTransportDeps) {
    const safeHandlers =
      handlers && typeof handlers === "object" && !Array.isArray(handlers) ? handlers : {};
    const safeDeps =
      deps && typeof deps === "object" && !Array.isArray(deps)
        ? deps
        : ({} as VoiceTransportDeps);
    this.handlers = safeHandlers;
    this.deps = safeDeps;
    const rawSpeaker = safeReadProp<unknown>(safeDeps, "speaker");
    const providedSpeaker =
      rawSpeaker && typeof rawSpeaker === "object" && !Array.isArray(rawSpeaker)
        ? (rawSpeaker as LiveSpeakerGain)
        : undefined;
    this.ownsSpeaker = !providedSpeaker;
    this.speaker =
      providedSpeaker ??
      new LiveSpeakerGain(readStoredVolume(getSafeLocalStorage()));
    const rawPipelineMode = safeReadProp<unknown>(safeDeps, "pipelineMode");
    this.requestedMode = isValidPipelineMode(rawPipelineMode)
      ? rawPipelineMode
      : "xai_realtime";
    this.activeMode = this.requestedMode;
    this.activeTransport = transportForPipelineMode(this.requestedMode);
    const rawWsUrl = safeReadProp<unknown>(safeDeps, "pipecatWsUrl");
    this.currentPipecatWsUrl = sanitizePipecatWsUrl(rawWsUrl, DEFAULT_PIPECAT_WS_URL);
    const rawWireRate = safeReadProp<unknown>(safeDeps, "wireSampleRate");
    const pipecatDeps = safeReadProp<unknown>(safeDeps, "pipecatDeps");
    const candidateRate = rawWireRate ?? safeReadProp<unknown>(pipecatDeps, "wireSampleRate");
    this.currentWireSampleRate = isValidPipecatWireSampleRate(candidateRate)
      ? candidateRate
      : DEFAULT_PIPECAT_SAMPLE_RATE;
  }

  get resolution(): VoiceTransportResolution {
    return freezeResult({
      requestedMode: this.requestedMode,
      activeMode: this.activeMode,
      transport: this.activeTransport,
      fallbackReason: this.fallbackReason,
    });
  }

  get mode(): PipelineMode {
    return this.activeMode;
  }

  get transport(): VoiceTransportKind {
    return this.activeTransport;
  }

  get pipecatWsUrl(): string {
    return this.currentPipecatWsUrl;
  }

  get wireSampleRate(): PipecatWireSampleRate {
    return this.currentWireSampleRate;
  }

  get negotiatedWireSampleRate(): number | null {
    return this.currentNegotiatedWireSampleRate;
  }

  private setNegotiatedWireSampleRate(next: number | null): void {
    if (this.currentNegotiatedWireSampleRate === next) return;
    this.currentNegotiatedWireSampleRate = next;
    try {
      this.handlers.onNegotiatedWireSampleRateChange?.(next);
    } catch {
      /* isolate handler error from transport transition */
    }
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  get isActive(): boolean {
    if (this.disposed) return false;
    try {
      if (this.activeTransport === "pipecat") {
        return Boolean(this.pipecatSession?.isActive);
      }
      return Boolean(this.xaiSession?.isActive);
    } catch {
      return false;
    }
  }

  get lastTranscript(): string {
    if (this.activeTransport === "xai_realtime" && this.xaiSession) {
      try {
        return this.xaiSession.lastTranscript || this.lastUserTranscript;
      } catch {
        return this.lastUserTranscript;
      }
    }
    return this.lastUserTranscript;
  }

  private emitResolution() {
    try {
      this.handlers.onTransportChange?.(this.resolution);
    } catch {
      /* isolate handler error from transport transition */
    }
  }

  private safeNotice(message: string): void {
    try {
      this.handlers.onNotice?.(message);
    } catch {
      /* isolate handler error from transport lifecycle */
    }
  }

  private ensurePipecatSession(): PipecatSessionLike {
    if (this.pipecatSession) return this.pipecatSession;
    const factory =
      this.deps.createPipecatSession ??
      ((h, d) => new PipecatVoiceSession(h, d));
    const url = this.currentPipecatWsUrl;
    const playback = this.deps.pipecatDeps?.playback ?? createLivePlayback(this.speaker);
    const session = factory(
      {
        onState: (next) => {
          if (this.pipecatSession !== session || this.activeTransport !== "pipecat") return;
          if (next.active) {
            acquireLiveVoiceOccupancy(this.occupancyOwner);
          } else {
            releaseLiveVoiceOccupancy(this.occupancyOwner);
          }
          if (!next.active) {
            this.pipecatMuted = false;
            this.setNegotiatedWireSampleRate(null);
          } else {
            this.pipecatMuted = next.muted;
          }
          this.handlers.onState?.({
            ...next,
            modeBadge: pipelineModeBadge(this.activeMode),
          });
        },
        onPipelineMode: (serverMode) => {
          if (this.pipecatSession !== session || this.activeTransport !== "pipecat") return;
          if (!isValidPipelineMode(serverMode) || serverMode !== this.requestedMode) {
            return;
          }
          this.activeMode = serverMode;
          this.emitResolution();
        },
        onUserTranscript: (text) => {
          if (this.pipecatSession !== session || this.activeTransport !== "pipecat") return;
          this.lastUserTranscript = text;
          this.handlers.onUserTranscript?.(text);
        },
        onAudioChunk: (pcm16, sampleRate) => {
          if (this.pipecatSession !== session || this.activeTransport !== "pipecat") return;
          this.handlers.onAudioChunk?.(pcm16, sampleRate);
        },
        onInterrupted: (info) => {
          if (this.pipecatSession !== session || this.activeTransport !== "pipecat") return;
          this.handlers.onInterrupted?.(info);
        },
        onWireConfig: (sampleRate) => {
          if (this.pipecatSession !== session || this.activeTransport !== "pipecat") return;
          if (sampleRate !== this.currentWireSampleRate) return;
          this.setNegotiatedWireSampleRate(sampleRate);
          this.handlers.onWireConfig?.(sampleRate);
        },
        onTryAgainExhausted: (reason) => {
          if (this.pipecatSession !== session) return;
          if (this.activeTransport !== "pipecat") return;
          this.pipecatMuted = false;
          this.lastPipecatError = reason;
          this.setNegotiatedWireSampleRate(null);
          releaseLiveVoiceOccupancy(this.occupancyOwner);
          if (this.deps.allowFallback) {
            if (!this.wantActive || this.disposed) return;
            const gen = ++this.startGeneration;
            this.startInFlightGen = gen;
            this.fallbackReason = reason;
            this.activeTransport = "xai_realtime";
            this.activeMode = "xai_realtime";
            try {
              session.stop();
            } catch {
              /* ignore */
            }
            this.emitResolution();
            this.safeNotice(
              `Pipecat unavailable (${reason}); falling back to xAI Realtime.`,
            );
            let xai: XaiSessionLike;
            try {
              xai = this.ensureXaiSession();
            } catch (err: unknown) {
              if (this.startInFlightGen === gen) {
                this.startInFlightGen = null;
              }
              if (gen === this.startGeneration) {
                const shouldNotify = this.wantActive && !this.disposed;
                this.wantActive = false;
                if (shouldNotify) {
                  try {
                    this.handlers.onError?.(safeErrorMessage(err, String(err)));
                  } catch {
                    /* ignore */
                  }
                }
              }
              return;
            }
            void Promise.resolve()
              .then(() => xai.start())
              .then(
                () => {
                  if (this.startInFlightGen === gen) {
                    this.startInFlightGen = null;
                  }
                  if (
                    (gen !== this.startGeneration ||
                      !this.wantActive ||
                      this.disposed ||
                      this.xaiSession !== xai ||
                      this.activeTransport !== "xai_realtime") &&
                    xai.isActive
                  ) {
                    try {
                      xai.end();
                    } catch {
                      /* ignore */
                    }
                  } else if (gen === this.startGeneration && !xai.isActive) {
                    this.wantActive = false;
                  }
                },
                (err: unknown) => {
                  if (this.startInFlightGen === gen) {
                    this.startInFlightGen = null;
                  }
                  if (gen === this.startGeneration) {
                    const shouldNotify = this.wantActive && !this.disposed;
                    this.wantActive = false;
                    if (shouldNotify) {
                      try {
                        this.handlers.onError?.(safeErrorMessage(err, String(err)));
                      } catch {
                        /* ignore */
                      }
                    }
                  }
                },
              );
            return;
          }
          this.wantActive = false;
          this.safeNotice(`Pipecat server busy (${reason}).`);
        },
        onError: (msg) => {
          if (this.pipecatSession !== session || this.activeTransport !== "pipecat") return;
          this.lastPipecatError = msg;
          if (!this.deps.allowFallback) {
            this.handlers.onError?.(msg);
          }
        },
      },
      {
        ...(this.deps.pipecatDeps ?? {}),
        url,
        wireSampleRate: this.currentWireSampleRate,
        playback,
      },
    );
    this.pipecatSession = session;
    return session;
  }

  private ensureXaiSession(): XaiSessionLike {
    if (this.xaiSession) return this.xaiSession;
    const factory =
      this.deps.createXaiSession ??
      ((h, d) => new LiveVoiceSession(h, d));
    const session = factory(
      {
        onState: (next) => {
          if (this.xaiSession !== session || this.activeTransport !== "xai_realtime") return;
          this.handlers.onState?.(next);
        },
        onUserTranscript: (text) => {
          if (this.xaiSession !== session || this.activeTransport !== "xai_realtime") return;
          this.lastUserTranscript = text;
          this.handlers.onUserTranscript?.(text);
        },
        onAssistantTranscript: (text) => {
          if (this.xaiSession !== session || this.activeTransport !== "xai_realtime") return;
          this.handlers.onAssistantTranscript?.(text);
        },
        onError: (msg) => {
          if (this.xaiSession !== session || this.activeTransport !== "xai_realtime") return;
          this.handlers.onError?.(msg);
        },
        onNotice: (msg) => {
          if (this.xaiSession !== session || this.activeTransport !== "xai_realtime") return;
          this.handlers.onNotice?.(msg);
        },
      },
      {
        mintSecret: this.deps.mintSecret,
        isOverlayMicOpen: this.deps.isOverlayMicOpen,
        getMode: this.deps.getMode ?? (() => getVoiceMode()),
        getVoiceId:
          this.deps.getVoiceId ??
          (() => readStoredVoiceChoice(getSafeLocalStorage())),
        speaker: this.speaker,
      },
    );
    this.xaiSession = session;
    return session;
  }

  async start(): Promise<void> {
    if (this.disposed) return;
    const gen = ++this.startGeneration;
    this.startInFlightGen = gen;
    this.wantActive = true;
    this.fallbackReason = null;
    this.lastPipecatError = null;
    const targetTransport = transportForPipelineMode(this.requestedMode);

    try {
      if (targetTransport === "pipecat") {
        this.modeUpdatedDuringStart = false;
        this.xaiSession?.end();
        this.activeTransport = "pipecat";
        this.activeMode = this.requestedMode;
        this.emitResolution();

        const pipecat = this.ensurePipecatSession();
        const ok = await pipecat.start();
        if (gen !== this.startGeneration) {
          if (
            ok &&
            (!this.wantActive ||
              this.pipecatSession !== pipecat ||
              this.activeTransport !== "pipecat")
          ) {
            try {
              pipecat.stop();
            } catch {
              /* ignore */
            }
          }
          return;
        }
        if (ok) {
          if (this.requestedMode === "whisper_loop" && !this.modeUpdatedDuringStart) {
            pipecat.setPipelineMode("whisper_loop");
          }
          return;
        }

        this.pipecatMuted = false;
        this.setNegotiatedWireSampleRate(null);
        releaseLiveVoiceOccupancy(this.occupancyOwner);

        const reason =
          this.lastPipecatError ??
          `Pipecat WebSocket unavailable (${this.currentPipecatWsUrl})`;

        if (this.deps.allowFallback) {
          this.fallbackReason = reason;
          this.activeTransport = "xai_realtime";
          this.activeMode = "xai_realtime";
          this.emitResolution();
          this.safeNotice(`Pipecat unavailable (${reason}); falling back to xAI Realtime.`);
          const xai = this.ensureXaiSession();
          await xai.start();
          if (
            gen !== this.startGeneration &&
            xai.isActive &&
            (!this.wantActive ||
              this.xaiSession !== xai ||
              this.activeTransport !== "xai_realtime")
          ) {
            try {
              xai.end();
            } catch {
              /* ignore */
            }
          } else if (gen === this.startGeneration && !xai.isActive) {
            this.wantActive = false;
          }
          return;
        }

        // No fallback: clear wantActive and ensure error was surfaced even if transport failed silently
        this.wantActive = false;
        if (!this.lastPipecatError) {
          this.handlers.onError?.(reason);
        }
        return;
      }

      // xai_realtime requested
      try {
        this.pipecatSession?.stop();
      } catch {
        /* ignore */
      }
      this.pipecatMuted = false;
      this.setNegotiatedWireSampleRate(null);
      releaseLiveVoiceOccupancy(this.occupancyOwner);
      this.activeTransport = "xai_realtime";
      this.activeMode = "xai_realtime";
      this.emitResolution();
      const xai = this.ensureXaiSession();
      await xai.start();
      if (
        gen !== this.startGeneration &&
        xai.isActive &&
        (!this.wantActive ||
          this.xaiSession !== xai ||
          this.activeTransport !== "xai_realtime")
      ) {
        xai.end();
      } else if (gen === this.startGeneration && !xai.isActive) {
        this.wantActive = false;
      }
    } catch (err) {
      if (gen === this.startGeneration && !this.isActive) {
        this.wantActive = false;
      }
      throw err;
    } finally {
      if (this.startInFlightGen === gen) {
        this.startInFlightGen = null;
      }
    }
  }

  async pressMic(): Promise<void> {
    if (this.disposed) return;
    if (this.isActive) {
      this.toggleMute();
      return;
    }
    await this.start();
  }

  setMuted(next: boolean): void {
    if (!this.isActive) return;
    const muted = Boolean(next);
    if (this.activeTransport === "pipecat") {
      this.pipecatMuted = muted;
      this.pipecatSession?.setMuted(muted);
      return;
    }
    this.xaiSession?.setMuted?.(muted);
  }

  toggleMute(): void {
    if (!this.isActive) return;
    if (this.activeTransport === "pipecat") {
      this.setMuted(!this.pipecatMuted);
      return;
    }
    this.xaiSession?.toggleMute();
  }

  sendText(text: string): boolean {
    if (!this.isActive) return false;
    if (this.activeTransport === "pipecat") {
      return this.pipecatSession?.sendText(text) ?? false;
    }
    return this.xaiSession?.sendText(text) ?? false;
  }

  sendBargeIn(id?: string): string | null {
    if (!this.isActive) return null;
    if (this.activeTransport === "pipecat" && this.pipecatSession) {
      return this.pipecatSession.sendBargeIn(id);
    }
    return null;
  }

  attachImageContext(
    jpegBase64: string,
    caption?: string,
  ): { native: boolean; note: string; captionSent?: boolean } {
    if (!this.isActive) {
      void jpegBase64;
      return {
        native: false,
        captionSent: false,
        note: "Live voice session is not active; using chat vision fallback.",
      };
    }
    if (this.activeTransport === "xai_realtime" && this.xaiSession) {
      return this.xaiSession.attachImageContext(jpegBase64, caption);
    }
    void jpegBase64;
    const boundedCaption =
      typeof caption === "string"
        ? caption.length > MAX_IMAGE_CAPTION_SCAN_LEN
          ? caption.slice(0, MAX_IMAGE_CAPTION_SCAN_LEN)
          : caption
        : "";
    const trimmed = boundedCaption.trim();
    if (trimmed) {
      const captionSent = this.sendText(`(Attached image) ${trimmed}`);
      if (!captionSent) {
        return {
          native: false,
          captionSent: false,
          note: "Voice pipeline is connecting and could not deliver the image caption yet; using chat vision fallback.",
        };
      }
      return {
        native: false,
        captionSent: true,
        note: "Voice pipeline does not accept images natively; using chat vision fallback.",
      };
    }
    return {
      native: false,
      captionSent: false,
      note: "Voice pipeline does not accept images natively; using chat vision fallback.",
    };
  }

  end(notice?: string): void {
    if (this.disposed) return;
    this.endInternal(notice);
  }

  private endInternal(notice?: string): void {
    this.startGeneration += 1;
    this.wantActive = false;
    this.pipecatMuted = false;
    this.setNegotiatedWireSampleRate(null);
    try {
      if (this.pipecatSession) {
        try {
          this.pipecatSession.stop();
        } catch {
          /* ignore */
        }
      }
      if (this.xaiSession) {
        if (this.activeTransport === "xai_realtime") {
          try {
            this.xaiSession.end(notice);
          } catch {
            /* ignore */
          }
        } else {
          try {
            this.xaiSession.end();
          } catch {
            /* ignore */
          }
          if (notice) this.safeNotice(notice);
        }
      } else if (notice) {
        this.safeNotice(notice);
      }
    } finally {
      releaseLiveVoiceOccupancy(this.occupancyOwner);
    }
  }

  /**
   * Permanently tear down this controller (e.g. on React unmount): ends any active
   * transport, drops cached sessions, disposes an owned LiveSpeakerGain AudioContext
   * (interrupting an externally-injected speaker without disposing it), and turns
   * subsequent lifecycle/config calls into safe no-ops.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.endInternal();
    this.pipecatSession = null;
    this.xaiSession = null;
    try {
      if (this.ownsSpeaker) {
        this.speaker.dispose();
      } else {
        this.speaker.interrupt();
      }
    } catch {
      /* ignore */
    }
  }

  /**
   * Change the requested pipeline mode at runtime.
   * - Switching between "pipecat" and "whisper_loop" while active on Pipecat
   *   sends pipeline.mode in-place over the open WebSocket without dropping the call.
   * - Switching across transports (pipecat <-> xai_realtime) ends the current
   *   transport cleanly and reconnects if a session was active.
   */
  async setPipelineMode(next: PipelineMode): Promise<VoiceTransportResolution> {
    if (this.disposed || !isValidPipelineMode(next)) return this.resolution;
    const wasActive = this.isActive;
    const wasActiveOrStarting = wasActive || (this.wantActive && this.isStarting);
    const prevTransport = this.activeTransport;
    const nextTransport = transportForPipelineMode(next);
    this.requestedMode = next;
    this.fallbackReason = null;

    if (wasActiveOrStarting && prevTransport === "pipecat" && nextTransport === "pipecat") {
      this.activeMode = next;
      if (wasActive) {
        this.modeUpdatedDuringStart = true;
        this.pipecatSession?.setPipelineMode(next);
      }
      this.emitResolution();
      return this.resolution;
    }

    if (wasActiveOrStarting && prevTransport !== nextTransport) {
      this.end();
      await this.start();
      return this.resolution;
    }

    this.activeMode = next;
    this.activeTransport = nextTransport;
    this.emitResolution();
    return this.resolution;
  }

  /**
   * Update the Pipecat WebSocket endpoint URL at runtime.
   * Resets any cached Pipecat session so the next start connects to the new URL,
   * and reconnects immediately if a Pipecat session is currently active or starting.
   */
  async setPipecatWsUrl(nextUrl: string): Promise<string> {
    if (this.disposed) return this.currentPipecatWsUrl;
    const valid = sanitizePipecatWsUrl(nextUrl, DEFAULT_PIPECAT_WS_URL);
    if (valid === this.currentPipecatWsUrl) {
      return this.currentPipecatWsUrl;
    }
    const onPipecat = this.activeTransport === "pipecat";
    const wasActiveOnPipecat =
      onPipecat &&
      (Boolean(this.pipecatSession?.isActive) || (this.wantActive && this.isStarting));
    if (onPipecat) {
      this.startGeneration += 1;
      this.pipecatMuted = false;
      this.setNegotiatedWireSampleRate(null);
    }
    if (this.pipecatSession) {
      const oldSession = this.pipecatSession;
      this.pipecatSession = null;
      try {
        oldSession.stop();
      } catch {
        /* ignore */
      }
    }
    if (onPipecat) {
      releaseLiveVoiceOccupancy(this.occupancyOwner);
    }
    this.currentPipecatWsUrl = valid;
    if (wasActiveOnPipecat && !this.disposed) {
      await this.start();
    }
    return this.currentPipecatWsUrl;
  }

  /**
   * Update the Pipecat PCM16 wire sample rate (16 kHz wideband vs 8 kHz phone-width)
   * at runtime. When a Pipecat session is active and supports in-place wire.config
   * switching, renegotiates over the open WebSocket without dropping the call;
   * otherwise resets any cached session and reconnects if active or starting.
   */
  async setWireSampleRate(nextRate: number): Promise<PipecatWireSampleRate> {
    if (this.disposed) return this.currentWireSampleRate;
    const valid: PipecatWireSampleRate = isValidPipecatWireSampleRate(nextRate)
      ? nextRate
      : DEFAULT_PIPECAT_SAMPLE_RATE;
    if (valid === this.currentWireSampleRate) {
      return this.currentWireSampleRate;
    }
    const onPipecat = this.activeTransport === "pipecat";
    const isLivePipecat =
      onPipecat && Boolean(this.pipecatSession?.isActive);
    const wasActiveOnPipecat =
      onPipecat &&
      (isLivePipecat || (this.wantActive && this.isStarting));
    if (onPipecat) {
      this.setNegotiatedWireSampleRate(null);
    }
    this.currentWireSampleRate = valid;
    if (isLivePipecat && this.pipecatSession?.setWireSampleRate?.(valid)) {
      return this.currentWireSampleRate;
    }
    if (onPipecat) {
      this.startGeneration += 1;
      this.pipecatMuted = false;
    }
    if (this.pipecatSession) {
      const oldSession = this.pipecatSession;
      this.pipecatSession = null;
      try {
        oldSession.stop();
      } catch {
        /* ignore */
      }
    }
    if (onPipecat) {
      releaseLiveVoiceOccupancy(this.occupancyOwner);
    }
    if (wasActiveOnPipecat && !this.disposed) {
      await this.start();
    }
    return this.currentWireSampleRate;
  }
}

export type LatestWinsConfigLane<T, R> = {
  run: (value: T, apply: (v: T) => Promise<R>, onDisposed: () => R) => Promise<R>;
  dispose: () => void;
  isDisposed: () => boolean;
};

/**
 * Serializes async configuration updates so rapid overlapping calls (A -> B -> C)
 * never run concurrently against the same VoiceTransportController, coalesce
 * superseded intermediate values (running A then C), and no-op cleanly after
 * component unmount / disposal.
 */
export function createLatestWinsConfigLane<T, R>(): LatestWinsConfigLane<T, R> {
  let disposed = false;
  let inflight = false;
  let pending: {
    value: T;
    apply: (v: T) => Promise<R>;
    onDisposed: () => R;
    waiters: Array<{ resolve: (r: R) => void; reject: (err: unknown) => void }>;
  } | null = null;

  const settleDisposedWaiters = (
    onDisposed: () => R,
    waiters: Array<{ resolve: (r: R) => void; reject: (err: unknown) => void }>,
  ) => {
    try {
      const fallback = onDisposed();
      for (const w of waiters) w.resolve(fallback);
    } catch (err) {
      for (const w of waiters) w.reject(err);
    }
  };

  const drain = async (
    firstValue: T,
    firstApply: (v: T) => Promise<R>,
    firstOnDisposed: () => R,
    firstWaiters: Array<{ resolve: (r: R) => void; reject: (err: unknown) => void }>,
  ) => {
    let curValue = firstValue;
    let curApply = firstApply;
    let curOnDisposed = firstOnDisposed;
    let curWaiters = firstWaiters;

    inflight = true;
    try {
      while (true) {
        let result: R;
        try {
          result = disposed ? curOnDisposed() : await curApply(curValue);
        } catch (err) {
          for (const w of curWaiters) w.reject(err);
          if (pending) {
            const next = pending;
            pending = null;
            if (disposed) {
              settleDisposedWaiters(next.onDisposed, next.waiters);
              break;
            }
            curValue = next.value;
            curApply = next.apply;
            curOnDisposed = next.onDisposed;
            curWaiters = next.waiters;
            continue;
          }
          break;
        }
        for (const w of curWaiters) w.resolve(result);
        if (!pending) break;
        const next = pending;
        pending = null;
        if (disposed) {
          settleDisposedWaiters(next.onDisposed, next.waiters);
          break;
        }
        curValue = next.value;
        curApply = next.apply;
        curOnDisposed = next.onDisposed;
        curWaiters = next.waiters;
      }
    } finally {
      inflight = false;
    }
  };

  return freezeResult({
    run(value, apply, onDisposed) {
      if (disposed) {
        try {
          return Promise.resolve(onDisposed());
        } catch (err) {
          return Promise.reject(err);
        }
      }
      return new Promise<R>((resolve, reject) => {
        if (!inflight) {
          void drain(value, apply, onDisposed, [{ resolve, reject }]);
          return;
        }
        if (pending) {
          pending.value = value;
          pending.apply = apply;
          pending.onDisposed = onDisposed;
          pending.waiters.push({ resolve, reject });
        } else {
          pending = {
            value,
            apply,
            onDisposed,
            waiters: [{ resolve, reject }],
          };
        }
      });
    },
    dispose() {
      disposed = true;
      if (pending) {
        const dropped = pending;
        pending = null;
        settleDisposedWaiters(dropped.onDisposed, dropped.waiters);
      }
    },
    isDisposed() {
      return disposed;
    },
  });
}

export type SessionConfigCoordinator = {
  pipelineMode: LatestWinsConfigLane<PipelineMode, VoiceTransportResolution>;
  pipecatWsUrl: LatestWinsConfigLane<string, string>;
  wireSampleRate: LatestWinsConfigLane<PipecatWireSampleRate, PipecatWireSampleRate>;
  dispose: () => void;
  isDisposed: () => boolean;
};

/**
 * Coordinates the three async runtime configuration setters exposed by
 * `useLiveVoiceSession` (`setPipelineMode`, `setPipecatWsUrl`, `setWireSampleRate`)
 * with latest-wins serialization and unmount disposal.
 */
export function createSessionConfigCoordinator(): SessionConfigCoordinator {
  const pipelineMode = createLatestWinsConfigLane<PipelineMode, VoiceTransportResolution>();
  const pipecatWsUrl = createLatestWinsConfigLane<string, string>();
  const wireSampleRate = createLatestWinsConfigLane<PipecatWireSampleRate, PipecatWireSampleRate>();
  let disposed = false;
  return freezeResult({
    pipelineMode,
    pipecatWsUrl,
    wireSampleRate,
    dispose() {
      disposed = true;
      pipelineMode.dispose();
      pipecatWsUrl.dispose();
      wireSampleRate.dispose();
    },
    isDisposed() {
      return disposed;
    },
  });
}
