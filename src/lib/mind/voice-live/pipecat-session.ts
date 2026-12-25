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

function toArrayBuffer(data: unknown): ArrayBuffer | null {
  if (data instanceof ArrayBuffer) return data;
  if (ArrayBuffer.isView(data)) {
    const view = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const copy = new Uint8Array(view.byteLength);
    copy.set(view);
    return copy.buffer;
  }
  return null;
}

const WS_CLOSE_TRY_AGAIN_LATER = 1013;
const MAX_TRY_AGAIN_RETRIES = 3;
const TRY_AGAIN_RETRY_DELAY_MS = 60;
const MAX_PIPECAT_SAMPLE_RATE = 384_000;
const MAX_PENDING_BARGE_INS = 64;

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
    this.handlers = handlers && typeof handlers === "object" ? handlers : {};
    const safeDeps = deps && typeof deps === "object" ? deps : {};
    this.deps = safeDeps;
    const rawRate = safeDeps.wireSampleRate;
    this.currentWireSampleRate =
      typeof rawRate === "number" &&
      Number.isFinite(rawRate) &&
      rawRate > 0 &&
      rawRate <= MAX_PIPECAT_SAMPLE_RATE
        ? rawRate
        : DEFAULT_PIPECAT_SAMPLE_RATE;
  }

  private now(): number {
    if (typeof this.deps.now === "function") {
      try {
        const value = this.deps.now();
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
    return {
      phase: this.phase,
      uiAttr: phaseToUiAttr(this.phase, this.muted),
      label: phaseToLabel(this.phase, this.muted),
      level: this.level,
      muted: this.muted,
      error: this.error,
      active: this.isActive,
      modeBadge: "Direct",
    };
  }

  private emitState() {
    this.handlers.onState?.(this.getPublicState());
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
      this.handlers.onNotice?.(LIVE_VOICE_BUSY_MESSAGE);
      return false;
    }
    this.stopped = false;
    this.error = null;
    this.resetTransientState();
    this.setPhase("connecting");

    const url =
      typeof this.deps.url === "string" && this.deps.url.trim().length > 0
        ? this.deps.url.trim()
        : DEFAULT_PIPECAT_WS_URL;
    const rawTimeout = this.deps.connectTimeoutMs;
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
        if (this.stopped || this.ws !== ws || ws.readyState !== 1) return;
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
            const closeCode =
              typeof (ev as { code?: unknown } | undefined)?.code === "number"
                ? (ev as { code: number }).code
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
              try {
                this.playback?.interrupt();
              } catch {
                /* ignore */
              }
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
                  this.handlers.onTryAgainExhausted?.(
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
        try {
          ws.close();
        } catch {
          /* ignore */
        }
        return false;
      }

      if (this.deps.playback) {
        this.disposeOwnedPlayback();
        this.playback = this.deps.playback;
        this.ownsPlayback = false;
      } else if (typeof AudioContext !== "undefined" && !this.playback) {
        this.playback = createLivePlayback();
        this.ownsPlayback = true;
      }

      this.sendWireConfig(this.wireSampleRate);
      if (this.desiredPipelineMode !== null) {
        if (this.safeSend(JSON.stringify({ type: "pipeline.mode", mode: this.desiredPipelineMode }))) {
          this.requestedPipelineMode = this.desiredPipelineMode;
        }
      }

      if (!this.deps.skipMic) {
        const mic = new LiveMicStream(
          {
            onPcm16: (pcm) => this.sendPcm16(pcm),
            onLevel: (lvl) => this.handleMicLevel(lvl),
            onError: (err) => {
              const msg = err instanceof Error ? err.message : String(err);
              this.handlers.onError?.(msg);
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
          mic.setMuted(true);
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
        try {
          ws.close();
        } catch {
          /* ignore */
        }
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
          try {
            localWs.close();
          } catch {
            /* ignore */
          }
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
          this.handlers.onTryAgainExhausted?.(
            `Pipecat server busy (1013 Try Again Later) after ${MAX_TRY_AGAIN_RETRIES} retries`,
          );
        }
        return false;
      }
      const preOpenCloseCode =
        err && typeof err === "object" && "closeCode" in err
          ? (err as { closeCode?: number | null }).closeCode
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
        this.handlers.onTryAgainExhausted?.(
          `Pipecat server busy (1013 Try Again Later) after ${MAX_TRY_AGAIN_RETRIES} retries`,
        );
        return false;
      }
      const msg =
        err instanceof ConnectTimeoutError
          ? `Pipecat connection timed out (${err.phase})`
          : err instanceof Error
            ? err.message
            : String(err);
      const wasTryAgainRetry = this.tryAgainRetries > 0;
      this.clearTryAgainTimer();
      this.tryAgainRetries = 0;
      this.desiredPipelineMode = null;
      this.muted = false;
      this.cleanupTransport();
      this.resetTransientState();
      this.setPhase("error", msg);
      this.handlers.onError?.(msg);
      if (wasTryAgainRetry) {
        this.handlers.onTryAgainExhausted?.(msg);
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
    try {
      pb.interrupt();
    } catch {
      /* ignore */
    }
    try {
      if (typeof pb.dispose === "function") {
        pb.dispose();
      } else {
        pb.speaker.dispose();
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
    this.mic?.setMuted(muted);
    if (this.phase === "listening" && muted) {
      this.setPhase("muted");
    } else if (this.phase === "muted" && !muted) {
      this.setPhase("listening");
    } else {
      this.emitState();
    }
  }

  private safeSend(data: string | ArrayBuffer | Uint8Array): boolean {
    if (!this.ws || this.ws.readyState !== 1) return false;
    try {
      this.ws.send(data);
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
      pcm.byteLength < 2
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
    if (typeof text !== "string") return false;
    const trimmed = text.trim();
    if (
      !trimmed ||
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
    if (!this.ws || this.ws.readyState !== 1) {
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
    if (this.phase === "connecting" && (!this.ws || this.ws.readyState !== 1)) {
      this.currentWireSampleRate = sampleRate;
      this.negotiatedWireSampleRate = null;
      this.wireConfigPending = true;
      return true;
    }
    if (!this.ws || this.ws.readyState !== 1) return false;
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
    this.mic?.setSampleRate(sampleRate);
    try {
      this.playback?.interrupt();
    } catch {
      /* ignore */
    }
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
      !this.ws ||
      this.ws.readyState !== 1
    ) {
      return null;
    }
    const cleanId = typeof id === "string" && id.trim().length > 0 ? id.trim() : null;
    const bargeId = cleanId ?? `bi-${++this.bargeInSeq}`;
    try {
      this.playback?.interrupt();
    } catch {
      /* ignore */
    }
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
      !this.ws ||
      this.ws.readyState !== 1
    ) {
      return { cut: false, reason: "not_connected", bargeId: null };
    }
    const nowMs = this.now();
    const assistantPlaying =
      this.phase === "assistant_speaking" || Boolean(this.playback?.isPlaying);
    const decision = decideBargeInCutoff({
      assistantPlaying,
      speakingStartedAtMs: this.assistantSpeakingStartedAt,
      nowMs,
      cancelAllowed: () => allowCancel(this.cancelBudget, nowMs),
      echoGuardMs:
        typeof this.deps.echoGuardMs === "number" &&
        Number.isFinite(this.deps.echoGuardMs) &&
        this.deps.echoGuardMs >= 0
          ? this.deps.echoGuardMs
          : BARGE_IN_ECHO_GUARD_MS,
    });
    if (!decision.cut) {
      return { cut: false, reason: decision.reason, bargeId: null };
    }
    const bargeId = this.sendBargeIn();
    if (!bargeId) {
      return { cut: false, reason: "not_connected", bargeId: null };
    }
    return { cut: true, reason: decision.reason, bargeId };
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
    if (typeof this.deps.socketFactory === "function") return this.deps.socketFactory(url);
    if (typeof WebSocket !== "function") {
      throw new Error("WebSocket is not available in this environment.");
    }
    return new WebSocket(url) as unknown as PipecatSocketLike;
  }

  private cleanupTransport() {
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }
    const mic = this.mic;
    this.mic = null;
    if (mic) {
      try {
        mic.stop();
      } catch {
        /* ignore */
      }
    }
    try {
      this.playback?.interrupt();
    } catch {
      /* ignore */
    }
  }

  private async handleMessage(ws: PipecatSocketLike, event: MessageEvent) {
    if (this.stopped || this.ws !== ws) return;
    this.tryAgainRetries = 0;
    const raw = event.data;

    if (typeof raw === "string") {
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
      const audioEpoch = this.audioEpoch;
      try {
        pcm = await raw.arrayBuffer();
      } catch {
        return;
      }
      if (
        this.stopped ||
        this.ws !== ws ||
        ws.readyState !== 1 ||
        this.audioEpoch !== audioEpoch
      ) {
        return;
      }
    }
    if (!pcm || pcm.byteLength < 2) return;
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

    if (this.phase !== "assistant_speaking") {
      this.assistantSpeakingStartedAt = this.now();
      this.setPhase("assistant_speaking");
    }

    this.handlers.onAudioChunk?.(pcm, this.wireSampleRate);
    if (this.stopped || this.ws !== ws || this.phase === "off" || this.phase === "error") {
      return;
    }
    if (this.playback) {
      try {
        void Promise.resolve(
          this.playback.playDeltaBase64(bufferToBase64(pcm), this.wireSampleRate),
        ).catch(() => {
          /* ignore playback failures when audio output is unavailable/blocked */
        });
      } catch {
        /* ignore synchronous playback errors */
      }
    }
  }

  private handleServerEvent(ev: PipecatServerEvent) {
    this.handlers.onServerEvent?.(ev);
    if (this.stopped || this.phase === "off" || this.phase === "error") {
      return;
    }
    switch (ev.type) {
      case "pipeline.mode": {
        if (isPipelineMode(ev.mode)) {
          if (
            this.requestedPipelineMode !== null &&
            ev.mode !== this.requestedPipelineMode
          ) {
            // Ignore stale or out-of-order pipeline.mode acks that do not match
            // the client's active requested mode (e.g. rapid pipecat -> whisper_loop -> pipecat).
            break;
          }
          this.pipelineMode = ev.mode;
          this.handlers.onPipelineMode?.(ev.mode);
        }
        break;
      }
      case "wire.config": {
        if (typeof ev.sample_rate === "number" && Number.isFinite(ev.sample_rate) && ev.sample_rate > 0) {
          if (ev.sample_rate !== this.currentWireSampleRate) {
            // Ignore any stale or out-of-order wire.config ack whose sample_rate does
            // not match the active requested rate — both while wireConfigPending is true
            // and after it has cleared — so negotiatedWireSampleRate cannot regress.
            break;
          }
          this.wireConfigPending = false;
          this.negotiatedWireSampleRate = ev.sample_rate;
          this.handlers.onWireConfig?.(ev.sample_rate);
        }
        break;
      }
      case "stt.partial": {
        const text = typeof ev.text === "string" ? ev.text : "";
        const lat =
          typeof ev.latency_ms === "number" && Number.isFinite(ev.latency_ms) && ev.latency_ms >= 0
            ? ev.latency_ms
            : null;
        if (
          this.pendingBargeIns.size === 0 &&
          (this.phase === "listening" || this.phase === "interrupted")
        ) {
          this.setPhase("user_speaking");
        }
        this.handlers.onPartialTranscript?.(text, lat);
        break;
      }
      case "stt.final": {
        const text = typeof ev.text === "string" ? ev.text : "";
        const lat =
          typeof ev.latency_ms === "number" && Number.isFinite(ev.latency_ms) && ev.latency_ms >= 0
            ? ev.latency_ms
            : null;
        if (this.pendingBargeIns.size === 0) {
          this.setPhase("thinking");
        }
        this.handlers.onUserTranscript?.(text, lat);
        break;
      }
      case "tts.start": {
        if (this.pendingBargeIns.size > 0) {
          // Ignore stale in-flight tts.start from before an explicit barge-in
          // until the server acknowledges the pending barge-in(s) with interrupted.
          break;
        }
        this.dropAudioUntilNextTurn = false;
        this.activeUtteranceId =
          typeof ev.utterance_id === "string" && ev.utterance_id.length > 0
            ? ev.utterance_id
            : null;
        this.assistantSpeakingStartedAt = this.now();
        this.setPhase("assistant_speaking");
        break;
      }
      case "tts.end": {
        const endUtteranceId =
          typeof ev.utterance_id === "string" && ev.utterance_id.length > 0
            ? ev.utterance_id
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
        const id = typeof ev.id === "string" ? ev.id : null;
        const source =
          typeof ev.source === "string" && ev.source.length > 0 ? ev.source : null;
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
        try {
      this.playback?.interrupt();
    } catch {
      /* ignore */
    }
        if (this.pendingBargeIns.size === 0) {
          this.dropAudioUntilNextTurn = false;
        }
        this.assistantSpeakingStartedAt = null;
        this.activeUtteranceId = null;
        this.handlers.onInterrupted?.({ id, ackMs });
        if (this.phase !== "off" && this.phase !== "error" && this.pendingBargeIns.size === 0) {
          this.setPhase(this.muted ? "muted" : "listening");
        }
        break;
      }
      default:
        break;
    }
  }
}
