/**
 * Pipecat primary WebSocket voice session (binary PCM16 + Speak State JSON control).
 * Speaks the exact wire protocol of server/pipecat/ws_server.py:
 * - Client -> Server binary: raw mono PCM16 audio frames at wireSampleRate (default 16000 Hz)
 * - Client -> Server JSON:
 *     {"type": "bargein", "id"?: string}
 *     {"type": "pipeline.mode", "mode": "pipecat" | "whisper_loop" | "xai_realtime"}
 *     {"type": "wire.config", "sample_rate": 8000 | 16000}
 *     {"type": "text", "text": string}
 * - Server -> Client binary: raw mono PCM16 TTS audio frames
 * - Server -> Client JSON:
 *     {"type": "pipeline.mode", "mode": ...}
 *     {"type": "stt.partial" | "stt.final", "text": string, "latency_ms"?: number}
 *     {"type": "tts.start" | "tts.chunk_played" | "tts.end", "utterance_id"?: string}
 *     {"type": "interrupted", "id"?: string}
 */

import {
  phaseToLabel,
  phaseToUiAttr,
  throttleLiveLevel,
  type LiveVoicePhase,
  type LiveVoicePublicState,
} from "./types.ts";
import { decideBargeInCutoff, BARGE_IN_ECHO_GUARD_MS } from "./barge-in.ts";
import {
  allowCancel,
  beginFlight,
  createCancelBudget,
  createFlightGate,
  endFlight,
  isCurrentFlight,
  type CancelBudget,
  type FlightGate,
} from "./spam-guard.ts";
import { bufferToBase64, LiveMicStream } from "./mic-stream.ts";
import { createLivePlayback, type LivePlayback } from "./playback.ts";
import {
  acquireLiveVoiceOccupancy,
  LIVE_VOICE_BUSY_MESSAGE,
  releaseLiveVoiceOccupancy,
} from "./occupancy.ts";
import {
  ConnectTimeoutError,
  MIC_START_TIMEOUT_MS,
  WS_OPEN_TIMEOUT_MS,
  isAbortError,
  withTimeout,
} from "./connect-timeout.ts";

export type PipelineMode = "pipecat" | "whisper_loop" | "xai_realtime";

export const DEFAULT_PIPECAT_WS_URL = "ws://127.0.0.1:8765";
export const DEFAULT_PIPECAT_SAMPLE_RATE = 16_000;

export type PipecatSocketLike = {
  readyState: number;
  binaryType?: string;
  send: (data: string | ArrayBuffer | Uint8Array) => void;
  close: (code?: number, reason?: string) => void;
  addEventListener: (
    type: string,
    listener: (event: MessageEvent | Event) => void,
  ) => void;
};

export type PipecatServerEvent =
  | { type: "pipeline.mode"; mode: PipelineMode }
  | { type: "wire.config"; sample_rate: number }
  | { type: "stt.partial"; text: string; latency_ms?: number | null }
  | { type: "stt.final"; text: string; latency_ms?: number | null }
  | { type: "tts.start"; utterance_id?: string | null }
  | { type: "tts.chunk_played"; utterance_id?: string | null }
  | { type: "tts.end"; utterance_id?: string | null }
  | { type: "interrupted"; id?: string | null; source?: string | null }
  | { type: string; [key: string]: unknown };

export type PipecatInterruptedInfo = {
  id: string | null;
  ackMs: number | null;
};

export type PipecatSessionHandlers = {
  onState?: (state: LiveVoicePublicState) => void;
  onPipelineMode?: (mode: PipelineMode) => void;
  onWireConfig?: (sampleRate: number) => void;
  onPartialTranscript?: (text: string, latencyMs: number | null) => void;
  onUserTranscript?: (text: string, latencyMs: number | null) => void;
  onAudioChunk?: (pcm16: ArrayBuffer, sampleRate: number) => void;
  onInterrupted?: (info: PipecatInterruptedInfo) => void;
  onServerEvent?: (event: PipecatServerEvent) => void;
  onTryAgainExhausted?: (reason: string) => void;
  onError?: (message: string) => void;
  onNotice?: (message: string) => void;
};

export type PipecatSessionDeps = {
  url?: string;
  wireSampleRate?: number;
  echoGuardMs?: number;
  connectTimeoutMs?: number;
  now?: () => number;
  skipMic?: boolean;
  playback?: LivePlayback;
  socketFactory?: (url: string) => PipecatSocketLike;
};

function isPipelineMode(value: unknown): value is PipelineMode {
  return value === "pipecat" || value === "whisper_loop" || value === "xai_realtime";
}

const WS_CLOSE_TRY_AGAIN_LATER = 1013;
const MAX_TRY_AGAIN_RETRIES = 3;
const TRY_AGAIN_RETRY_DELAY_MS = 60;
const MAX_PIPECAT_SAMPLE_RATE = 384_000;
const MAX_PENDING_BARGE_INS = 64;
const MAX_PIPECAT_WS_URL_LEN = 2048;
export const MAX_PIPECAT_WS_URL_SCAN_LEN = MAX_PIPECAT_WS_URL_LEN * 4;
const MAX_PIPECAT_TEXT_LEN = 32_768;
export const MAX_PIPECAT_TEXT_SCAN_LEN = MAX_PIPECAT_TEXT_LEN * 2;
const MAX_PIPECAT_BARGE_IN_ID_LEN = 256;
export const MAX_PIPECAT_BARGE_IN_ID_SCAN_LEN = MAX_PIPECAT_BARGE_IN_ID_LEN * 4;
export const MAX_PIPECAT_ERROR_LEN = 2048;
const MAX_PIPECAT_INBOUND_JSON_LEN = 65_536;
const MAX_PIPECAT_PCM_FRAME_BYTES = 1_048_576;

function safeReadProp(obj: unknown, key: string): unknown {
  if (obj === null || obj === undefined || (typeof obj !== "object" && typeof obj !== "function")) {
    return undefined;
  }
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

function safeFormatError(err: unknown, fallback = "Pipecat voice session error"): string {
  if (err instanceof Error) {
    const msg = safeReadProp(err, "message");
    if (typeof msg === "string" && msg.length > 0) {
      return msg.length > MAX_PIPECAT_ERROR_LEN ? msg.slice(0, MAX_PIPECAT_ERROR_LEN) : msg;
    }
  }
  try {
    const text = String(err);
    if (text.length === 0) return fallback;
    return text.length > MAX_PIPECAT_ERROR_LEN ? text.slice(0, MAX_PIPECAT_ERROR_LEN) : text;
  } catch {
    return fallback;
  }
}

function isSocketOpen(ws: PipecatSocketLike | null): ws is PipecatSocketLike {
  if (!ws) return false;
  return safeReadProp(ws, "readyState") === 1;
}

function safeCloseSocket(ws: PipecatSocketLike | null): void {
  if (!ws) return;
  const closeFn = safeReadProp(ws, "close");
  if (typeof closeFn !== "function") return;
  try {
    closeFn.call(ws);
  } catch {
    /* ignore */
  }
}

function safeInterruptPlayback(pb: LivePlayback | null): void {
  if (!pb) return;
  const interruptFn = safeReadProp(pb, "interrupt");
  if (typeof interruptFn !== "function") return;
  try {
    interruptFn.call(pb);
  } catch {
    /* ignore */
  }
}

function safeIsPlaybackPlaying(pb: LivePlayback | null): boolean {
  if (!pb || typeof pb !== "object" || Array.isArray(pb)) return false;
  return safeReadProp(pb, "isPlaying") === true;
}

function toArrayBuffer(data: unknown): ArrayBuffer | null {
  try {
    if (data instanceof ArrayBuffer) {
      return data.byteLength <= MAX_PIPECAT_PCM_FRAME_BYTES ? data : null;
    }
    if (ArrayBuffer.isView(data)) {
      if (data.byteLength > MAX_PIPECAT_PCM_FRAME_BYTES) return null;
      const view = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      const copy = new Uint8Array(view.byteLength);
      copy.set(view);
      return copy.buffer;
    }
  } catch {
    return null;
  }
  return null;
}

let pipecatSessionOccupancySeq = 0;

export class PipecatVoiceSession {
  private readonly occupancyOwner = `pipecat-session:${++pipecatSessionOccupancySeq}`;
  private handlers: PipecatSessionHandlers;
  private deps: PipecatSessionDeps;
  private ws: PipecatSocketLike | null = null;
  private mic: LiveMicStream | null = null;
  private playback: LivePlayback | null = null;
  private ownsPlayback = false;
  private phase: LiveVoicePhase = "off";
  private muted = false;
  private level = 0;
  private lastLevelAt = 0;
  private error: string | null = null;
  private pipelineMode: PipelineMode = "pipecat";
  private requestedPipelineMode: PipelineMode | null = null;
  private desiredPipelineMode: PipelineMode | null = null;
  private currentWireSampleRate: number;
  private negotiatedWireSampleRate: number | null = null;
  private wireConfigPending = false;
  private flight: FlightGate = createFlightGate();
  private connectAbort: AbortController | null = null;
  private tryAgainRetries = 0;
  private tryAgainTimer: ReturnType<typeof setTimeout> | null = null;
  private cancelBudget: CancelBudget = createCancelBudget();
  private assistantSpeakingStartedAt: number | null = null;
  private activeUtteranceId: string | null = null;
  private dropAudioUntilNextTurn = false;
  private audioEpoch = 0;
  private pendingBargeIns = new Map<string, number>();
  private bargeInSeq = 0;
  private stopped = false;

  constructor(handlers: PipecatSessionHandlers = {}, deps: PipecatSessionDeps = {}) {
    this.handlers =
      handlers && typeof handlers === "object" && !Array.isArray(handlers) ? handlers : {};
    const safeDeps = deps && typeof deps === "object" && !Array.isArray(deps) ? deps : {};
    this.deps = safeDeps;
    const rawRate = safeReadProp(safeDeps, "wireSampleRate");
    this.currentWireSampleRate =
      typeof rawRate === "number" &&
      Number.isFinite(rawRate) &&
      rawRate > 0 &&
      rawRate <= MAX_PIPECAT_SAMPLE_RATE
        ? rawRate
        : DEFAULT_PIPECAT_SAMPLE_RATE;
  }

  private callHandler<K extends keyof PipecatSessionHandlers>(
    key: K,
    ...args: Parameters<NonNullable<PipecatSessionHandlers[K]>>
  ): void {
    const fn = safeReadProp(this.handlers, key);
    if (typeof fn !== "function") return;
    try {
      (fn as (...a: unknown[]) => unknown).apply(this.handlers, args);
    } catch {
      /* isolate consumer handler errors from session state machine */
    }
  }

  private now(): number {
    const nowFn = safeReadProp(this.deps, "now");
    if (typeof nowFn === "function") {
      try {
        const value = (nowFn as () => unknown).call(this.deps);
        if (typeof value === "number" && Number.isFinite(value)) return value;
      } catch {
        /* fall back to performance.now() */
      }
    }
    return performance.now();
  }

  get wireSampleRate(): number {
    return this.currentWireSampleRate;
  }

  get negotiatedSampleRate(): number | null {
    return this.negotiatedWireSampleRate;
  }

  get mode(): PipelineMode {
    return this.pipelineMode;
  }

  get currentPhase(): LiveVoicePhase {
    return this.phase;
  }

  get isActive(): boolean {
    return this.phase !== "off" && this.phase !== "error";
  }

  getPublicState(): LiveVoicePublicState {
    return Object.freeze({
      phase: this.phase,
      uiAttr: phaseToUiAttr(this.phase, this.muted),
      label: phaseToLabel(this.phase, this.muted),
      level: this.level,
      muted: this.muted,
      error: this.error,
      active: this.isActive,
      modeBadge: "Direct",
    });
  }

  private emitState() {
    this.callHandler("onState", this.getPublicState());
  }

  private setPhase(next: LiveVoicePhase, err: string | null = null) {
    this.phase = next;
    this.error = err;
    if (next === "off" || next === "error") {
      releaseLiveVoiceOccupancy(this.occupancyOwner);
    } else {
      acquireLiveVoiceOccupancy(this.occupancyOwner);
    }
    this.emitState();
  }

  private clearTryAgainTimer() {
    if (this.tryAgainTimer !== null) {
      clearTimeout(this.tryAgainTimer);
      this.tryAgainTimer = null;
    }
  }

  async start(): Promise<boolean> {
    this.clearTryAgainTimer();
    if (this.ws) return false;
    const started = beginFlight(this.flight);
    if (!started) return false;
    const generation = started.generation;
    if (!acquireLiveVoiceOccupancy(this.occupancyOwner)) {
      endFlight(this.flight, generation);
      this.callHandler("onNotice", LIVE_VOICE_BUSY_MESSAGE);
      return false;
    }
    this.stopped = false;
    this.error = null;
    this.resetTransientState();
    this.setPhase("connecting");

    const rawUrl = safeReadProp(this.deps, "url");
    const trimmedUrl =
      typeof rawUrl === "string" && rawUrl.length <= MAX_PIPECAT_WS_URL_SCAN_LEN
        ? rawUrl.trim()
        : "";
    const url =
      trimmedUrl.length > 0 && trimmedUrl.length <= MAX_PIPECAT_WS_URL_LEN
        ? trimmedUrl
        : DEFAULT_PIPECAT_WS_URL;
    const rawTimeout = safeReadProp(this.deps, "connectTimeoutMs");
    const timeoutMs =
      typeof rawTimeout === "number" && Number.isFinite(rawTimeout) && rawTimeout > 0
        ? rawTimeout
        : WS_OPEN_TIMEOUT_MS;
    const abortController = new AbortController();
    this.connectAbort = abortController;
    let localWs: PipecatSocketLike | null = null;
    let localMic: LiveMicStream | null = null;
    let closedDuringSetup = false;
    let closedDuringSetupCode: number | null = null;

    try {
      const ws = this.createSocket(url);
      localWs = ws;
      try {
        ws.binaryType = "arraybuffer";
      } catch {
        /* ignore read-only binaryType on custom socket implementations */
      }
      this.ws = ws;
      ws.addEventListener("message", (event) => {
        if (this.stopped || this.ws !== ws || !isSocketOpen(ws)) return;
        void this.handleMessage(ws, event as MessageEvent);
      });

      await withTimeout(
        new Promise<void>((resolve, reject) => {
          let settled = false;
          let opened = false;
          ws.addEventListener("open", () => {
            if (settled) return;
            settled = true;
            opened = true;
            resolve();
          });
          ws.addEventListener("error", () => {
            if (settled) return;
            settled = true;
            reject(new Error(`Pipecat WebSocket failed to connect (${url})`));
          });
          ws.addEventListener("close", (ev) => {
            const rawCloseCode = safeReadProp(ev, "code");
            const closeCode =
              typeof rawCloseCode === "number" && Number.isFinite(rawCloseCode)
                ? rawCloseCode
                : null;
            if (!settled) {
              settled = true;
              const err = new Error(`Pipecat WebSocket closed before open (${url})`) as Error & {
                closeCode?: number | null;
              };
              err.closeCode = closeCode;
              reject(err);
            } else if (opened && !this.stopped && this.ws === ws) {
              this.ws = null;
              const mic = this.mic;
              this.mic = null;
              if (mic) {
                try {
                  mic.stop();
                } catch {
                  /* ignore */
                }
              }
              safeInterruptPlayback(this.playback);
              if (this.connectAbort === abortController) {
                // Socket closed after open while start() is still awaiting post-open setup (e.g. mic.start()).
                // Defer 1013 retry / teardown to start()'s catch/post-setup path so endFlight() runs before any retry fires.
                closedDuringSetup = true;
                closedDuringSetupCode = closeCode;
                abortController.abort();
                return;
              }
              const is1013BeforeNegotiation =
                closeCode === WS_CLOSE_TRY_AGAIN_LATER &&
                this.negotiatedWireSampleRate === null;
              const canRetry1013 =
                is1013BeforeNegotiation &&
                this.tryAgainRetries < MAX_TRY_AGAIN_RETRIES;
              const exhausted1013 =
                is1013BeforeNegotiation &&
                this.tryAgainRetries >= MAX_TRY_AGAIN_RETRIES;
              this.resetTransientState();
              if (canRetry1013) {
                this.tryAgainRetries += 1;
                this.setPhase("connecting");
                this.clearTryAgainTimer();
                this.tryAgainTimer = setTimeout(() => {
                  this.tryAgainTimer = null;
                  if (!this.stopped && !this.ws) {
                    void this.start();
                  }
                }, TRY_AGAIN_RETRY_DELAY_MS);
              } else {
                this.tryAgainRetries = 0;
                this.desiredPipelineMode = null;
                this.muted = false;
                this.setPhase("off");
                if (exhausted1013) {
                  this.callHandler(
                    "onTryAgainExhausted",
                    `Pipecat server busy (1013 Try Again Later) after ${MAX_TRY_AGAIN_RETRIES} retries`,
                  );
                }
              }
            }
          });
        }),
        timeoutMs,
        "ws",
        `Pipecat WebSocket open timed out (${url})`,
        abortController.signal,
      );

      if (!isCurrentFlight(this.flight, generation) || this.stopped || this.ws !== ws) {
        safeCloseSocket(ws);
        return false;
      }

      const depPlayback = safeReadProp(this.deps, "playback") as LivePlayback | undefined;
      if (depPlayback && typeof depPlayback === "object" && !Array.isArray(depPlayback)) {
        this.disposeOwnedPlayback();
        this.playback = depPlayback;
        this.ownsPlayback = false;
      } else if (typeof safeReadProp(globalThis, "AudioContext") === "function" && !this.playback) {
        this.playback = createLivePlayback();
        this.ownsPlayback = true;
      }

      this.sendWireConfig(this.wireSampleRate);
      if (this.desiredPipelineMode !== null) {
        if (this.safeSend(JSON.stringify({ type: "pipeline.mode", mode: this.desiredPipelineMode }))) {
          this.requestedPipelineMode = this.desiredPipelineMode;
        }
      }

      if (!safeReadProp(this.deps, "skipMic")) {
        const mic = new LiveMicStream(
          {
            onPcm16: (pcm) => this.sendPcm16(pcm),
            onLevel: (lvl) => this.handleMicLevel(lvl),
            onError: (err) => {
              this.callHandler("onError", safeFormatError(err));
            },
          },
          { sampleRate: this.wireSampleRate },
        );
        localMic = mic;
        this.mic = mic;
        await withTimeout(
          mic.start(),
          MIC_START_TIMEOUT_MS,
          "mic-start",
          "Pipecat microphone start timed out",
          abortController.signal,
        );
        if (this.muted) {
          try {
            mic.setMuted(true);
          } catch {
            /* ignore */
          }
        }
      }

      if (closedDuringSetup && isCurrentFlight(this.flight, generation) && !this.stopped) {
        throw new Error("Pipecat WebSocket closed during setup");
      }

      if (!isCurrentFlight(this.flight, generation) || this.stopped || this.ws !== ws) {
        if (localMic) {
          try {
            localMic.stop();
          } catch {
            /* ignore */
          }
        }
        safeCloseSocket(ws);
        return false;
      }

      if (this.phase === "connecting") {
        this.setPhase(this.muted ? "muted" : "listening");
      }
      return true;
    } catch (err) {
      if (
        !isCurrentFlight(this.flight, generation) ||
        this.stopped ||
        (isAbortError(err) && !closedDuringSetup)
      ) {
        if (localMic) {
          try {
            localMic.stop();
          } catch {
            /* ignore */
          }
          if (this.mic === localMic) this.mic = null;
        }
        if (localWs) {
          safeCloseSocket(localWs);
          if (this.ws === localWs) this.ws = null;
        }
        return false;
      }
      if (closedDuringSetup) {
        if (localMic) {
          try {
            localMic.stop();
          } catch {
            /* ignore */
          }
          if (this.mic === localMic) this.mic = null;
        }
        this.cleanupTransport();
        const is1013BeforeNegotiation =
          closedDuringSetupCode === WS_CLOSE_TRY_AGAIN_LATER &&
          this.negotiatedWireSampleRate === null;
        this.resetTransientState();
        if (is1013BeforeNegotiation && this.tryAgainRetries < MAX_TRY_AGAIN_RETRIES) {
          this.tryAgainRetries += 1;
          this.setPhase("connecting");
          this.clearTryAgainTimer();
          this.tryAgainTimer = setTimeout(() => {
            this.tryAgainTimer = null;
            if (!this.stopped && !this.ws) {
              void this.start();
            }
          }, TRY_AGAIN_RETRY_DELAY_MS);
          return true;
        }
        this.tryAgainRetries = 0;
        this.desiredPipelineMode = null;
        this.muted = false;
        this.setPhase("off");
        if (is1013BeforeNegotiation) {
          this.callHandler(
            "onTryAgainExhausted",
            `Pipecat server busy (1013 Try Again Later) after ${MAX_TRY_AGAIN_RETRIES} retries`,
          );
        }
        return false;
      }
      const rawPreOpenCloseCode = safeReadProp(err, "closeCode");
      const preOpenCloseCode =
        typeof rawPreOpenCloseCode === "number" && Number.isFinite(rawPreOpenCloseCode)
          ? rawPreOpenCloseCode
          : null;
      if (preOpenCloseCode === WS_CLOSE_TRY_AGAIN_LATER) {
        this.cleanupTransport();
        this.resetTransientState();
        if (this.tryAgainRetries < MAX_TRY_AGAIN_RETRIES) {
          this.tryAgainRetries += 1;
          this.setPhase("connecting");
          this.clearTryAgainTimer();
          this.tryAgainTimer = setTimeout(() => {
            this.tryAgainTimer = null;
            if (!this.stopped && !this.ws) {
              void this.start();
            }
          }, TRY_AGAIN_RETRY_DELAY_MS);
          return true;
        }
        this.tryAgainRetries = 0;
        this.desiredPipelineMode = null;
        this.muted = false;
        this.setPhase("off");
        this.callHandler(
          "onTryAgainExhausted",
          `Pipecat server busy (1013 Try Again Later) after ${MAX_TRY_AGAIN_RETRIES} retries`,
        );
        return false;
      }
      const msg =
        err instanceof ConnectTimeoutError
          ? `Pipecat connection timed out (${err.phase})`
          : safeFormatError(err);
      const wasTryAgainRetry = this.tryAgainRetries > 0;
      this.clearTryAgainTimer();
      this.tryAgainRetries = 0;
      this.desiredPipelineMode = null;
      this.muted = false;
      this.cleanupTransport();
      this.resetTransientState();
      this.setPhase("error", msg);
      this.callHandler("onError", msg);
      if (wasTryAgainRetry) {
        this.callHandler("onTryAgainExhausted", msg);
      }
      return false;
    } finally {
      if (this.connectAbort === abortController) {
        this.connectAbort = null;
      }
      endFlight(this.flight, generation);
    }
  }

  private resetTransientState() {
    this.pendingBargeIns.clear();
    this.dropAudioUntilNextTurn = false;
    this.audioEpoch += 1;
    this.assistantSpeakingStartedAt = null;
    this.activeUtteranceId = null;
    this.requestedPipelineMode = null;
    this.negotiatedWireSampleRate = null;
    this.wireConfigPending = false;
    this.level = 0;
  }

  stop() {
    this.stopped = true;
    this.clearTryAgainTimer();
    this.tryAgainRetries = 0;
    this.desiredPipelineMode = null;
    if (this.flight.inflight) {
      this.flight.generation += 1;
      this.flight.inflight = false;
    }
    const abort = this.connectAbort;
    this.connectAbort = null;
    if (abort) {
      try {
        abort.abort();
      } catch {
        /* ignore */
      }
    }
    this.cleanupTransport();
    this.disposeOwnedPlayback();
    this.muted = false;
    this.resetTransientState();
    this.setPhase("off");
  }

  private disposeOwnedPlayback() {
    if (!this.ownsPlayback) return;
    const pb = this.playback;
    this.playback = null;
    this.ownsPlayback = false;
    if (!pb) return;
    safeInterruptPlayback(pb);
    try {
      const disposeFn = safeReadProp(pb, "dispose");
      if (typeof disposeFn === "function") {
        disposeFn.call(pb);
      } else {
        const speaker = safeReadProp(pb, "speaker");
        const speakerDispose = safeReadProp(speaker, "dispose");
        if (typeof speakerDispose === "function") {
          speakerDispose.call(speaker);
        }
      }
    } catch {
      /* ignore */
    }
  }

  setMuted(next: boolean) {
    if (this.phase === "off" || this.phase === "error") return;
    const muted = Boolean(next);
    this.muted = muted;
    if (muted) this.level = 0;
    const mic = this.mic;
    if (mic) {
      const setMutedFn = safeReadProp(mic, "setMuted");
      if (typeof setMutedFn === "function") {
        try {
          setMutedFn.call(mic, muted);
        } catch {
          /* ignore */
        }
      }
    }
    if (this.phase === "listening" && muted) {
      this.setPhase("muted");
    } else if (this.phase === "muted" && !muted) {
      this.setPhase("listening");
    } else {
      this.emitState();
    }
  }

  private safeSend(data: string | ArrayBuffer | Uint8Array): boolean {
    const ws = this.ws;
    if (!isSocketOpen(ws)) return false;
    const sendFn = safeReadProp(ws, "send");
    if (typeof sendFn !== "function") return false;
    try {
      sendFn.call(ws, data);
      return true;
    } catch {
      return false;
    }
  }

  /** Send raw mono PCM16 audio frame directly over binary WebSocket (no intermediate write). */
  sendPcm16(pcm: ArrayBuffer | Uint8Array): boolean {
    if (
      this.stopped ||
      this.muted ||
      this.phase === "off" ||
      this.phase === "error" ||
      !(pcm instanceof ArrayBuffer || pcm instanceof Uint8Array) ||
      pcm.byteLength < 2 ||
      pcm.byteLength > MAX_PIPECAT_PCM_FRAME_BYTES
    ) {
      return false;
    }
    const alignedLen = pcm.byteLength & ~1;
    const payload =
      alignedLen === pcm.byteLength
        ? pcm
        : pcm instanceof Uint8Array
          ? pcm.subarray(0, alignedLen)
          : pcm.slice(0, alignedLen);
    return this.safeSend(payload);
  }

  /** Inject a text turn (ws_server.py converts to TranscriptionFrame). */
  sendText(text: string): boolean {
    if (typeof text !== "string" || text.length > MAX_PIPECAT_TEXT_SCAN_LEN) return false;
    const trimmed = text.trim();
    if (
      !trimmed ||
      trimmed.length > MAX_PIPECAT_TEXT_LEN ||
      this.phase === "off" ||
      this.phase === "error" ||
      this.phase === "connecting"
    ) {
      return false;
    }
    return this.safeSend(JSON.stringify({ type: "text", text: trimmed }));
  }

  /** Request a runtime pipeline.mode switch on the Pipecat server. */
  setPipelineMode(mode: PipelineMode): boolean {
    if (!isPipelineMode(mode)) return false;
    if (!isSocketOpen(this.ws)) {
      if (this.phase === "connecting") {
        this.desiredPipelineMode = mode;
      }
      return false;
    }
    if (!this.safeSend(JSON.stringify({ type: "pipeline.mode", mode }))) {
      return false;
    }
    this.desiredPipelineMode = mode;
    this.requestedPipelineMode = mode;
    return true;
  }

  /** Negotiate per-connection PCM16 wire sample rate (8000 or 16000 Hz) with ws_server.py. */
  sendWireConfig(sampleRate: number = this.wireSampleRate): boolean {
    if (
      typeof sampleRate !== "number" ||
      !Number.isFinite(sampleRate) ||
      sampleRate <= 0 ||
      sampleRate > MAX_PIPECAT_SAMPLE_RATE
    ) {
      return false;
    }
    return this.safeSend(JSON.stringify({ type: "wire.config", sample_rate: sampleRate }));
  }

  /**
   * Switch PCM16 wire sample rate (8000 or 16000 Hz) in-place on an already-open WebSocket
   * without dropping the connection or restarting getUserMedia.
   */
  setWireSampleRate(sampleRate: number): boolean {
    if (sampleRate !== 16_000 && sampleRate !== 8_000) return false;
    if (this.phase === "connecting" && !isSocketOpen(this.ws)) {
      this.currentWireSampleRate = sampleRate;
      this.negotiatedWireSampleRate = null;
      this.wireConfigPending = true;
      return true;
    }
    if (!isSocketOpen(this.ws)) return false;
    if (
      sampleRate === this.currentWireSampleRate &&
      this.negotiatedWireSampleRate === sampleRate
    ) {
      return true;
    }
    const prevRate = this.currentWireSampleRate;
    const prevNegotiated = this.negotiatedWireSampleRate;
    const prevPending = this.wireConfigPending;
    this.currentWireSampleRate = sampleRate;
    this.negotiatedWireSampleRate = null;
    this.wireConfigPending = true;
    if (!this.sendWireConfig(sampleRate)) {
      this.currentWireSampleRate = prevRate;
      this.negotiatedWireSampleRate = prevNegotiated;
      this.wireConfigPending = prevPending;
      return false;
    }
    this.audioEpoch += 1;
    const mic = this.mic;
    if (mic) {
      const setRateFn = safeReadProp(mic, "setSampleRate");
      if (typeof setRateFn === "function") {
        try {
          setRateFn.call(mic, sampleRate);
        } catch {
          /* ignore */
        }
      }
    }
    safeInterruptPlayback(this.playback);
    return true;
  }

  /**
   * Trigger instant barge-in:
   * 1. Cuts local playback immediately (<1ms local mute).
   * 2. Drops any in-flight stale binary audio until the next tts.start.
   * 3. Sends {"type": "bargein", "id": ...} to server for InterruptionFrame ack.
   */
  sendBargeIn(id?: string): string | null {
    if (
      this.phase === "off" ||
      this.phase === "error" ||
      this.phase === "connecting" ||
      !isSocketOpen(this.ws)
    ) {
      return null;
    }
    const boundedId =
      typeof id === "string"
        ? id.length > MAX_PIPECAT_BARGE_IN_ID_SCAN_LEN
          ? id.slice(0, MAX_PIPECAT_BARGE_IN_ID_SCAN_LEN)
          : id
        : "";
    const trimmedId = boundedId.trim();
    const cleanId =
      trimmedId.length > 0 ? trimmedId.slice(0, MAX_PIPECAT_BARGE_IN_ID_LEN) : null;
    const bargeId = cleanId ?? `bi-${++this.bargeInSeq}`;
    safeInterruptPlayback(this.playback);
    this.assistantSpeakingStartedAt = null;
    this.activeUtteranceId = null;
    this.audioEpoch += 1;
    if (!this.safeSend(JSON.stringify({ type: "bargein", id: bargeId }))) {
      if (this.phase === "assistant_speaking") {
        this.setPhase(this.muted ? "muted" : "listening");
      }
      return null;
    }
    this.dropAudioUntilNextTurn = true;
    if (this.pendingBargeIns.size >= MAX_PENDING_BARGE_INS && !this.pendingBargeIns.has(bargeId)) {
      const oldest = this.pendingBargeIns.keys().next().value;
      if (oldest !== undefined) this.pendingBargeIns.delete(oldest);
    }
    this.pendingBargeIns.set(bargeId, this.now());
    this.setPhase("interrupted");
    return bargeId;
  }

  /**
   * Evaluate local speech-started trigger against the 400 ms echo guard and cancel budget.
   * Cuts playback and sends barge-in only when decideBargeInCutoff approves.
   */
  notifyLocalSpeechStarted(): { cut: boolean; reason: string; bargeId: string | null } {
    if (
      this.phase === "off" ||
      this.phase === "error" ||
      this.phase === "connecting" ||
      !isSocketOpen(this.ws)
    ) {
      return Object.freeze({ cut: false, reason: "not_connected", bargeId: null });
    }
    const nowMs = this.now();
    const assistantPlaying =
      this.phase === "assistant_speaking" || safeIsPlaybackPlaying(this.playback);
    const rawEchoGuard = safeReadProp(this.deps, "echoGuardMs");
    const decision = decideBargeInCutoff({
      assistantPlaying,
      speakingStartedAtMs: this.assistantSpeakingStartedAt,
      nowMs,
      cancelAllowed: () => allowCancel(this.cancelBudget, nowMs),
      echoGuardMs:
        typeof rawEchoGuard === "number" &&
        Number.isFinite(rawEchoGuard) &&
        rawEchoGuard >= 0
          ? rawEchoGuard
          : BARGE_IN_ECHO_GUARD_MS,
    });
    if (!decision.cut) {
      return Object.freeze({ cut: false, reason: decision.reason, bargeId: null });
    }
    const bargeId = this.sendBargeIn();
    if (!bargeId) {
      return Object.freeze({ cut: false, reason: "not_connected", bargeId: null });
    }
    return Object.freeze({ cut: true, reason: decision.reason, bargeId });
  }

  private handleMicLevel(lvl: number) {
    if (this.stopped || this.muted || this.phase === "off" || this.phase === "error") return;
    const nowMs = this.now();
    const next = throttleLiveLevel(this.lastLevelAt, nowMs, lvl);
    if (!next.emit) return;
    this.lastLevelAt = next.at;
    this.level = next.value;
    this.emitState();
  }

  private createSocket(url: string): PipecatSocketLike {
    const factory = safeReadProp(this.deps, "socketFactory");
    if (typeof factory === "function") {
      return (factory as (u: string) => PipecatSocketLike).call(this.deps, url);
    }
    const WsCtor = safeReadProp(globalThis, "WebSocket");
    if (typeof WsCtor !== "function") {
      throw new Error("WebSocket is not available in this environment.");
    }
    return new (WsCtor as typeof WebSocket)(url) as unknown as PipecatSocketLike;
  }

  private cleanupTransport() {
    const ws = this.ws;
    this.ws = null;
    safeCloseSocket(ws);
    const mic = this.mic;
    this.mic = null;
    if (mic) {
      try {
        mic.stop();
      } catch {
        /* ignore */
      }
    }
    safeInterruptPlayback(this.playback);
  }

  private async handleMessage(ws: PipecatSocketLike, event: MessageEvent) {
    if (this.stopped || this.ws !== ws) return;
    this.tryAgainRetries = 0;
    const raw = safeReadProp(event, "data");

    if (typeof raw === "string") {
      if (raw.length > MAX_PIPECAT_INBOUND_JSON_LEN) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return;
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return;
      }
      this.handleServerEvent(parsed as PipecatServerEvent);
      return;
    }

    let pcm = toArrayBuffer(raw);
    if (!pcm && typeof Blob !== "undefined" && raw instanceof Blob) {
      const blobSize = safeReadProp(raw, "size");
      if (typeof blobSize === "number" && blobSize > MAX_PIPECAT_PCM_FRAME_BYTES) {
        return;
      }
      const arrayBufferFn = safeReadProp(raw, "arrayBuffer");
      if (typeof arrayBufferFn !== "function") return;
      const audioEpoch = this.audioEpoch;
      try {
        pcm = await (arrayBufferFn as () => Promise<ArrayBuffer>).call(raw);
      } catch {
        return;
      }
      if (
        this.stopped ||
        this.ws !== ws ||
        !isSocketOpen(ws) ||
        this.audioEpoch !== audioEpoch
      ) {
        return;
      }
    }
    if (!pcm || pcm.byteLength < 2 || pcm.byteLength > MAX_PIPECAT_PCM_FRAME_BYTES) return;
    const alignedLen = pcm.byteLength & ~1;
    if (alignedLen !== pcm.byteLength) {
      pcm = pcm.slice(0, alignedLen);
    }

    if (
      this.dropAudioUntilNextTurn ||
      this.wireConfigPending ||
      this.phase === "off" ||
      this.phase === "error"
    ) {
      return;
    }

    const chunkAudioEpoch = this.audioEpoch;
    const chunkSampleRate = this.wireSampleRate;

    if (this.phase !== "assistant_speaking") {
      this.assistantSpeakingStartedAt = this.now();
      this.setPhase("assistant_speaking");
      if (
        this.stopped ||
        this.ws !== ws ||
        this.audioEpoch !== chunkAudioEpoch ||
        this.dropAudioUntilNextTurn ||
        this.wireConfigPending ||
        this.phase === "off" ||
        this.phase === "error"
      ) {
        return;
      }
    }

    this.callHandler("onAudioChunk", pcm, chunkSampleRate);
    if (
      this.stopped ||
      this.ws !== ws ||
      this.audioEpoch !== chunkAudioEpoch ||
      this.dropAudioUntilNextTurn ||
      this.wireConfigPending ||
      this.phase === "off" ||
      this.phase === "error"
    ) {
      return;
    }
    const pb = this.playback;
    if (pb) {
      const playFn = safeReadProp(pb, "playDeltaBase64");
      if (typeof playFn === "function") {
        try {
          void Promise.resolve(
            (playFn as (b64: string, sr: number) => unknown).call(
              pb,
              bufferToBase64(pcm),
              chunkSampleRate,
            ),
          ).catch(() => {
            /* ignore playback failures when audio output is unavailable/blocked */
          });
        } catch {
          /* ignore synchronous playback errors */
        }
      }
    }
  }

  private handleServerEvent(ev: PipecatServerEvent) {
    this.callHandler("onServerEvent", ev);
    if (this.stopped || this.phase === "off" || this.phase === "error") {
      return;
    }
    const evType = safeReadProp(ev, "type");
    switch (evType) {
      case "pipeline.mode": {
        const mode = safeReadProp(ev, "mode");
        if (isPipelineMode(mode)) {
          if (
            this.requestedPipelineMode !== null &&
            mode !== this.requestedPipelineMode
          ) {
            // Ignore stale or out-of-order pipeline.mode acks that do not match
            // the client's active requested mode (e.g. rapid pipecat -> whisper_loop -> pipecat).
            break;
          }
          this.pipelineMode = mode;
          this.callHandler("onPipelineMode", mode);
        }
        break;
      }
      case "wire.config": {
        const sampleRate = safeReadProp(ev, "sample_rate");
        if (typeof sampleRate === "number" && Number.isFinite(sampleRate) && sampleRate > 0) {
          if (sampleRate !== this.currentWireSampleRate) {
            // Ignore any stale or out-of-order wire.config ack whose sample_rate does
            // not match the active requested rate — both while wireConfigPending is true
            // and after it has cleared — so negotiatedWireSampleRate cannot regress.
            break;
          }
          this.wireConfigPending = false;
          this.negotiatedWireSampleRate = sampleRate;
          this.callHandler("onWireConfig", sampleRate);
        }
        break;
      }
      case "stt.partial": {
        const rawText = safeReadProp(ev, "text");
        const text = typeof rawText === "string" ? rawText : "";
        const rawLat = safeReadProp(ev, "latency_ms");
        const lat =
          typeof rawLat === "number" && Number.isFinite(rawLat) && rawLat >= 0
            ? rawLat
            : null;
        if (
          this.pendingBargeIns.size === 0 &&
          (this.phase === "listening" || this.phase === "interrupted")
        ) {
          this.setPhase("user_speaking");
        }
        this.callHandler("onPartialTranscript", text, lat);
        break;
      }
      case "stt.final": {
        const rawText = safeReadProp(ev, "text");
        const text = typeof rawText === "string" ? rawText : "";
        const rawLat = safeReadProp(ev, "latency_ms");
        const lat =
          typeof rawLat === "number" && Number.isFinite(rawLat) && rawLat >= 0
            ? rawLat
            : null;
        if (this.pendingBargeIns.size === 0) {
          this.setPhase("thinking");
        }
        this.callHandler("onUserTranscript", text, lat);
        break;
      }
      case "tts.start": {
        if (this.pendingBargeIns.size > 0) {
          // Ignore stale in-flight tts.start from before an explicit barge-in
          // until the server acknowledges the pending barge-in(s) with interrupted.
          break;
        }
        this.dropAudioUntilNextTurn = false;
        const rawUttId = safeReadProp(ev, "utterance_id");
        this.activeUtteranceId =
          typeof rawUttId === "string" && rawUttId.length > 0
            ? rawUttId
            : null;
        this.assistantSpeakingStartedAt = this.now();
        this.setPhase("assistant_speaking");
        break;
      }
      case "tts.end": {
        const rawEndUttId = safeReadProp(ev, "utterance_id");
        const endUtteranceId =
          typeof rawEndUttId === "string" && rawEndUttId.length > 0
            ? rawEndUttId
            : null;
        if (
          endUtteranceId !== null &&
          this.activeUtteranceId !== null &&
          endUtteranceId !== this.activeUtteranceId
        ) {
          // Ignore stale tts.end for a previous utterance so it cannot clobber
          // the active utterance's echo-guard timestamp or phase.
          break;
        }
        this.activeUtteranceId = null;
        this.assistantSpeakingStartedAt = null;
        if (this.phase === "assistant_speaking" || this.phase === "thinking") {
          this.setPhase(this.muted ? "muted" : "listening");
        }
        break;
      }
      case "interrupted": {
        const rawId = safeReadProp(ev, "id");
        const id = typeof rawId === "string" ? rawId : null;
        const rawSource = safeReadProp(ev, "source");
        const source =
          typeof rawSource === "string" && rawSource.length > 0 ? rawSource : null;
        let ackMs: number | null = null;
        if (id && this.pendingBargeIns.has(id)) {
          const rawAck = this.now() - this.pendingBargeIns.get(id)!;
          ackMs = Number.isFinite(rawAck) ? Math.max(0, rawAck) : null;
          this.pendingBargeIns.delete(id);
        } else if (!source && this.pendingBargeIns.size > 0) {
          const [firstKey, startedAt] = this.pendingBargeIns.entries().next().value!;
          const rawAck = this.now() - startedAt;
          ackMs = Number.isFinite(rawAck) ? Math.max(0, rawAck) : null;
          this.pendingBargeIns.delete(firstKey);
        }
        this.audioEpoch += 1;
        safeInterruptPlayback(this.playback);
        if (this.pendingBargeIns.size === 0) {
          this.dropAudioUntilNextTurn = false;
        }
        this.assistantSpeakingStartedAt = null;
        this.activeUtteranceId = null;
        this.callHandler("onInterrupted", Object.freeze({ id, ackMs }));
        if (
          !this.stopped &&
          this.phase !== "off" &&
          this.phase !== "error" &&
          this.pendingBargeIns.size === 0
        ) {
          this.setPhase(this.muted ? "muted" : "listening");
        }
        break;
      }
      default:
        break;
    }
  }
}
