/**
 * Persistent two-way live voice session (server VAD, barge-in, reconnect).
 * Browser auth: ephemeral client secret only (never the voice API key).
 */

import type { SharedAudioOutput } from "../voice/audio-output.ts";
import { LiveSpeakerGain, readStoredVolume } from "./speaker-gain.ts";
import {
  REALTIME_ENDPOINT,
  REALTIME_SAMPLE_RATE,
} from "../voice/realtime-session.ts";
import { resolveXaiVoiceId } from "../voice/voices.ts";
import { formatMicCaptureError, formatVoiceClientError } from "../voice/errors.ts";
import { OLLAMA_UNREACHABLE, runOllamaConductor } from "../voice/ollama-conductor.ts";
import { getVoiceMode } from "../voice/mode-store.ts";
import type { VoiceRoutingMode } from "../voice/mode.ts";
import { voiceModeLabel } from "../voice/mode.ts";
import { sanitizeVoiceTranscript } from "../voice/limits.ts";
import {
  phaseToLabel,
  phaseToUiAttr,
  throttleLiveLevel,
  type LiveVoicePhase,
  type LiveVoicePublicState,
} from "./types.ts";
import {
  allowCancel,
  beginFlight,
  createCancelBudget,
  createFlightGate,
  createTranscriptDedupe,
  endFlight,
  isCurrentFlight,
  MAX_RECONNECT_ATTEMPTS,
  nextReconnectDelayMs,
  shouldAcceptTranscript,
  type CancelBudget,
  type FlightGate,
  type TranscriptDedupe,
} from "./spam-guard.ts";
import { decideBargeInCutoff } from "./barge-in.ts";
import { bufferToBase64, LiveMicStream } from "./mic-stream.ts";
import { createLivePlayback, type LivePlayback } from "./playback.ts";
import {
  acquireLiveVoiceOccupancy,
  LIVE_VOICE_BUSY_MESSAGE,
  OVERLAY_MIC_BUSY_MESSAGE,
  releaseLiveVoiceOccupancy,
} from "./occupancy.ts";
import { probeMicrophone } from "./mic-probe.ts";
import {
  ConnectTimeoutError,
  isAbortError,
  MIC_PROBE_TIMEOUT_MS,
  MIC_START_TIMEOUT_MS,
  MINT_TIMEOUT_MS,
  WS_OPEN_TIMEOUT_MS,
  withTimeout,
} from "./connect-timeout.ts";

export type MintSecretResult =
  | { ok: true; value: string; expiresAt: number }
  | { ok: false; error: string };

export type LiveSessionHandlers = {
  onState?: (state: LiveVoicePublicState) => void;
  onUserTranscript?: (text: string) => void;
  onAssistantTranscript?: (text: string) => void;
  onError?: (message: string) => void;
  onNotice?: (message: string) => void;
};

export type LiveSessionDeps = {
  mintSecret: (signal?: AbortSignal) => Promise<MintSecretResult>;
  /** True when overlay/PTT mic is already open. */
  isOverlayMicOpen?: () => boolean;
  getMode?: () => VoiceRoutingMode;
  getVoiceId?: () => string;
  output?: SharedAudioOutput; // unused for playback; kept for API compat
  speaker?: LiveSpeakerGain;
  /** Optional injected playback implementation (tests / custom audio sink). */
  playback?: LivePlayback;
  socketFactory?: (url: string, protocols: string[]) => WsLike;
  runConductor?: typeof runOllamaConductor;
  now?: () => number;
  /** Injected mic preflight (tests / headless). */
  probeMic?: (options?: { signal?: AbortSignal }) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** Skip opening getUserMedia (tests driving WS only). */
  skipMic?: boolean;
};

type WsLike = {
  readyState: number;
  send: (data: string) => void;
  close: () => void;
  addEventListener: (type: string, listener: (event: MessageEvent | Event) => void) => void;
};

function defaultSocketFactory(url: string, protocols: string[]): WsLike {
  const WebSocketCtor = safeReadProp(globalThis, "WebSocket");
  if (typeof WebSocketCtor !== "function") {
    throw new Error("WebSocket is not available in this environment.");
  }
  return new (WebSocketCtor as unknown as new (u: string, p: string[]) => WsLike)(url, protocols);
}

const INTERRUPTED_FLASH_MS = 350;
const MAX_PENDING_ASSISTANT_TEXT_CHARS = 65_536;
const MAX_SEND_TEXT_CHARS = 4000;
const MAX_SPEAK_FORCE_CHARS = 500;
const MAX_WS_TOKEN_CHARS = 4096;
const MAX_INBOUND_JSON_CHARS = 1_500_000;
const MAX_AUDIO_DELTA_BASE64_CHARS = 1_398_104;
const MAX_PCM_FRAME_BYTES = 1_048_576;
const MAX_ERROR_MSG_CHARS = 1024;
export const MAX_LIVE_ERROR_SCAN_LEN = 8_192;
export const MAX_LIVE_TEXT_SCAN_LEN = 65_536;
export const MAX_LIVE_WS_TOKEN_SCAN_LEN = 16_384;
export const MAX_LIVE_TRANSCRIPT_SCAN_LEN = 131_072;
const INVALID_WS_TOKEN_RE = /[\s,\x00-\x1f\x7f]/;

function safeReadProp(obj: unknown, key: string): unknown {
  if (obj === null || (typeof obj !== "object" && typeof obj !== "function")) return undefined;
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function boundTrim(raw: string, maxScan: number, maxOut: number): string {
  const scanned = raw.length > maxScan ? raw.slice(0, maxScan) : raw;
  const trimmed = scanned.trim();
  return trimmed.length > maxOut ? trimmed.slice(0, maxOut) : trimmed;
}

function safeFormatError(err: unknown, fallback: string): string {
  try {
    const formatted = formatVoiceClientError(err);
    if (typeof formatted === "string") {
      const bounded = boundTrim(formatted, MAX_LIVE_ERROR_SCAN_LEN, MAX_ERROR_MSG_CHARS);
      if (bounded) return bounded;
    }
  } catch {
    /* ignore */
  }
  return fallback;
}

function safeFormatMicError(err: unknown): string {
  try {
    const formatted = formatMicCaptureError(err);
    if (typeof formatted === "string") {
      const bounded = boundTrim(formatted, MAX_LIVE_ERROR_SCAN_LEN, MAX_ERROR_MSG_CHARS);
      if (bounded) return bounded;
    }
  } catch {
    /* ignore */
  }
  return "";
}

function isSocketOpen(ws: WsLike | null): ws is WsLike {
  if (!ws) return false;
  return safeReadProp(ws, "readyState") === 1;
}

function safeCloseSocket(ws: WsLike | null): void {
  if (!ws) return;
  const closeFn = safeReadProp(ws, "close");
  if (typeof closeFn !== "function") return;
  try {
    (closeFn as () => void).call(ws);
  } catch {
    /* ignore */
  }
}

function safeSendSocket(ws: WsLike | null, data: string): boolean {
  if (!isSocketOpen(ws)) return false;
  const sendFn = safeReadProp(ws, "send");
  if (typeof sendFn !== "function") return false;
  try {
    (sendFn as (payload: string) => void).call(ws, data);
    return true;
  } catch {
    return false;
  }
}

function safeMicStop(mic: LiveMicStream | null): void {
  if (!mic) return;
  const stopFn = safeReadProp(mic, "stop");
  if (typeof stopFn !== "function") return;
  try {
    (stopFn as () => void).call(mic);
  } catch {
    /* ignore */
  }
}

function safeMicSetMuted(mic: LiveMicStream | null, muted: boolean): void {
  if (!mic) return;
  const setMutedFn = safeReadProp(mic, "setMuted");
  if (typeof setMutedFn !== "function") return;
  try {
    (setMutedFn as (next: boolean) => void).call(mic, muted);
  } catch {
    /* ignore */
  }
}

function getSafeLocalStorage(): Storage | null {
  try {
    const storage = safeReadProp(globalThis, "localStorage");
    if (!isPlainRecord(storage)) return null;
    const getItem = safeReadProp(storage, "getItem");
    return typeof getItem === "function" ? (storage as Storage) : null;
  } catch {
    return null;
  }
}

let liveSessionOccupancySeq = 0;

export class LiveVoiceSession {
  private readonly occupancyOwner = `live-session:${++liveSessionOccupancySeq}`;
  private handlers: LiveSessionHandlers;
  private deps: Required<
    Pick<LiveSessionDeps, "mintSecret">
  > &
    LiveSessionDeps;
  private phase: LiveVoicePhase = "off";
  private error: string | null = null;
  private muted = false;
  private level = 0;
  private levelAt = 0;
  private flight: FlightGate = createFlightGate();
  private cancelBudget: CancelBudget = createCancelBudget();
  private dedupe: TranscriptDedupe = createTranscriptDedupe();
  private ws: WsLike | null = null;
  private mic: LiveMicStream | null = null;
  private playback: LivePlayback;
  private readonly ownsSpeaker: boolean;
  private intentionalClose = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private interruptTimer: ReturnType<typeof setTimeout> | null = null;
  private errorSettleTimer: ReturnType<typeof setTimeout> | null = null;
  private mintAbort: AbortController | null = null;
  private connectAbort: AbortController | null = null;
  private assistantPlaying = false;
  private speakingStartedAtMs: number | null = null;
  private pendingAssistantText = "";
  private lastUserTranscript = "";
  private open = false;
  private generation = 0;
  private conductorSeq = 0;
  private dropCancelledResponseOutput = false;

  constructor(handlers: LiveSessionHandlers = {}, deps: LiveSessionDeps) {
    this.handlers = isPlainRecord(handlers) ? (handlers as LiveSessionHandlers) : {};
    const safeDeps = (isPlainRecord(deps) ? deps : {}) as LiveSessionDeps;
    this.deps = safeDeps;
    const injectedPlayback = safeReadProp(safeDeps, "playback");
    if (isPlainRecord(injectedPlayback)) {
      this.ownsSpeaker = false;
      this.playback = injectedPlayback as unknown as LivePlayback;
    } else {
      const injectedSpeaker = safeReadProp(safeDeps, "speaker");
      const hasSpeaker = isPlainRecord(injectedSpeaker);
      this.ownsSpeaker = !hasSpeaker;
      this.playback = createLivePlayback(
        hasSpeaker
          ? (injectedSpeaker as LiveSpeakerGain)
          : new LiveSpeakerGain(readStoredVolume(getSafeLocalStorage())),
      );
    }
  }

  get state(): LiveVoicePublicState {
    return this.buildState();
  }

  get isActive() {
    return this.phase !== "off" && this.phase !== "error";
  }

  private callHandler<K extends keyof LiveSessionHandlers>(
    key: K,
    arg: Parameters<NonNullable<LiveSessionHandlers[K]>>[0],
  ): void {
    const fn = safeReadProp(this.handlers, key);
    if (typeof fn !== "function") return;
    try {
      (fn as (value: unknown) => void).call(this.handlers, arg);
    } catch {
      /* isolate consumer callback errors from session state */
    }
  }

  private safeIsPlaybackPlaying(): boolean {
    return safeReadProp(this.playback, "isPlaying") === true;
  }

  private safeInterruptPlayback(): void {
    const interruptFn = safeReadProp(this.playback, "interrupt");
    if (typeof interruptFn !== "function") return;
    try {
      (interruptFn as () => void).call(this.playback);
    } catch {
      /* ignore playback interrupt errors */
    }
  }

  private safePlayDeltaBase64(delta: string): void {
    const playFn = safeReadProp(this.playback, "playDeltaBase64");
    if (typeof playFn !== "function") return;
    try {
      void Promise.resolve((playFn as (b64: string) => unknown).call(this.playback, delta)).catch(
        () => undefined,
      );
    } catch {
      /* ignore synchronous playback errors */
    }
  }

  private safeDisposeSpeaker(): void {
    const speaker = safeReadProp(this.playback, "speaker");
    const disposeFn = safeReadProp(speaker, "dispose");
    if (typeof disposeFn !== "function") return;
    try {
      (disposeFn as () => void).call(speaker);
    } catch {
      /* ignore */
    }
  }

  private safeGetMode(): VoiceRoutingMode {
    const getModeFn = safeReadProp(this.deps, "getMode");
    if (typeof getModeFn === "function") {
      try {
        const mode = (getModeFn as () => VoiceRoutingMode).call(this.deps);
        if (mode === "direct" || mode === "orchestrator") return mode;
      } catch {
        /* fall back to stored mode */
      }
    }
    return getVoiceMode();
  }

  private safeGetVoiceId(): string | undefined {
    const getVoiceIdFn = safeReadProp(this.deps, "getVoiceId");
    if (typeof getVoiceIdFn !== "function") return undefined;
    try {
      const value = (getVoiceIdFn as () => unknown).call(this.deps);
      return typeof value === "string" ? value : undefined;
    } catch {
      return undefined;
    }
  }

  private safeNow(): number {
    const nowFn = safeReadProp(this.deps, "now");
    if (typeof nowFn === "function") {
      try {
        const value = (nowFn as () => unknown).call(this.deps);
        if (typeof value === "number" && Number.isFinite(value)) return value;
      } catch {
        /* fall back to Date.now() */
      }
    }
    return Date.now();
  }

  private buildState(): LiveVoicePublicState {
    const mode = this.safeGetMode();
    return Object.freeze({
      phase: this.phase,
      uiAttr: phaseToUiAttr(this.phase, this.muted),
      label: phaseToLabel(this.phase, this.muted),
      level: this.level,
      muted: this.muted,
      error: this.error,
      active: this.phase !== "off",
      modeBadge: voiceModeLabel(mode),
    });
  }

  private emit() {
    this.callHandler("onState", this.buildState());
  }

  private setPhase(phase: LiveVoicePhase) {
    this.phase = phase;
    if (phase === "off" || phase === "error") {
      releaseLiveVoiceOccupancy(this.occupancyOwner);
    } else {
      acquireLiveVoiceOccupancy(this.occupancyOwner);
    }
    this.emit();
  }

  private clearErrorSettle() {
    if (this.errorSettleTimer) {
      clearTimeout(this.errorSettleTimer);
      this.errorSettleTimer = null;
    }
  }

  private fail(message: string) {
    const trimmed =
      typeof message === "string"
        ? boundTrim(message, MAX_LIVE_ERROR_SCAN_LEN, MAX_ERROR_MSG_CHARS)
        : "";
    const bounded = trimmed || "Live voice error.";
    this.clearErrorSettle();
    this.clearReconnect();
    this.error = bounded;
    this.callHandler("onError", bounded);
    this.teardownMedia(true);
    this.setPhase("error");
    // Settle to off so the button can restart; keep error text visible via handlers.
    this.errorSettleTimer = setTimeout(() => {
      this.errorSettleTimer = null;
      if (this.phase === "error") {
        this.setPhase("off");
      }
    }, 50);
  }

  async start() {
    const ticket = beginFlight(this.flight);
    if (!ticket) {
      this.callHandler("onNotice", "Live voice is already starting.");
      return;
    }
    try {
      if (this.phase !== "off" && this.phase !== "error") {
        this.callHandler("onNotice", "Live voice is already on.");
        return;
      }
      const isOverlayMicOpenFn = safeReadProp(this.deps, "isOverlayMicOpen");
      let overlayOpen = false;
      if (typeof isOverlayMicOpenFn === "function") {
        try {
          overlayOpen = Boolean((isOverlayMicOpenFn as () => unknown).call(this.deps));
        } catch {
          overlayOpen = false;
        }
      }
      if (overlayOpen) {
        this.error = OVERLAY_MIC_BUSY_MESSAGE;
        this.callHandler("onError", OVERLAY_MIC_BUSY_MESSAGE);
        this.emit();
        return;
      }
      if (!acquireLiveVoiceOccupancy(this.occupancyOwner)) {
        this.callHandler("onNotice", LIVE_VOICE_BUSY_MESSAGE);
        return;
      }
      this.clearErrorSettle();
      this.intentionalClose = false;
      this.error = null;
      this.reconnectAttempt = 0;
      this.generation = ticket.generation;
      try {
        this.connectAbort?.abort();
      } catch {
        /* ignore */
      }
      const connectAbort = new AbortController();
      this.connectAbort = connectAbort;
      this.setPhase("connecting");
      let probe: unknown;
      const probeAbort = new AbortController();
      const onConnectAbort = () => probeAbort.abort();
      if (connectAbort.signal.aborted) {
        probeAbort.abort();
      } else {
        connectAbort.signal.addEventListener("abort", onConnectAbort, { once: true });
      }
      try {
        const probeFn = safeReadProp(this.deps, "probeMic");
        const runProbe =
          typeof probeFn === "function"
            ? (opts: { signal?: AbortSignal }) =>
                (probeFn as (options?: { signal?: AbortSignal }) => Promise<unknown>).call(
                  this.deps,
                  opts,
                )
            : probeMicrophone;
        probe = await withTimeout(
          runProbe({ signal: probeAbort.signal }),
          MIC_PROBE_TIMEOUT_MS,
          "mic",
          "Microphone did not respond in time. Check permissions or connect a mic, then try again.",
          connectAbort.signal,
        );
      } catch (caught) {
        probeAbort.abort();
        if (this.intentionalClose || isAbortError(caught) || connectAbort.signal.aborted) return;
        if (caught instanceof ConnectTimeoutError) {
          this.fail(caught.message);
          return;
        }
        this.fail(safeFormatMicError(caught) || safeFormatError(caught, "Microphone check failed."));
        return;
      } finally {
        connectAbort.signal.removeEventListener("abort", onConnectAbort);
      }
      if (this.intentionalClose || connectAbort.signal.aborted) return;
      const probeOk = safeReadProp(probe, "ok") === true;
      if (!probeOk) {
        const rawErr = safeReadProp(probe, "error");
        const probeErr =
          typeof rawErr === "string"
            ? boundTrim(rawErr, MAX_LIVE_ERROR_SCAN_LEN, MAX_ERROR_MSG_CHARS)
            : "";
        this.fail(probeErr || "Microphone check failed.");
        return;
      }
      await this.connectAndCapture(ticket.generation, connectAbort.signal);
    } catch (caught) {
      if (this.intentionalClose || isAbortError(caught)) return;
      if (caught instanceof ConnectTimeoutError) {
        this.fail(caught.message);
        return;
      }
      this.fail(safeFormatError(caught, "Live voice connection failed."));
    } finally {
      endFlight(this.flight, ticket.generation);
    }
  }

  /** Mic button: first tap starts; while connecting cancels; later taps toggle mute. */
  async pressMic() {
    if (this.phase === "connecting" || this.phase === "reconnecting") {
      this.end("Live voice start canceled.");
      return;
    }
    if (this.phase === "off" || this.phase === "error") {
      await this.start();
      return;
    }
    this.toggleMute();
  }

  /** @deprecated use pressMic / end — kept for tests */
  async toggle() {
    await this.pressMic();
  }

  get lastTranscript() {
    return this.lastUserTranscript;
  }

  get speaker() {
    return safeReadProp(this.playback, "speaker") as LiveSpeakerGain;
  }

  /** Typed Ask Anything → realtime input_text + response.create when live. */
  sendText(text: string) {
    if (typeof text !== "string") return false;
    const trimmed = boundTrim(text, MAX_LIVE_TEXT_SCAN_LEN, MAX_SEND_TEXT_CHARS);
    if (!trimmed) return false;
    if (this.intentionalClose || !this.open || this.phase === "off" || this.phase === "error") {
      return false;
    }
    const seq = ++this.conductorSeq;
    const gen = this.generation;
    if (this.assistantPlaying || this.safeIsPlaybackPlaying()) {
      this.safeInterruptPlayback();
      this.assistantPlaying = false;
      this.speakingStartedAtMs = null;
    }
    this.dropCancelledResponseOutput = false;
    this.pendingAssistantText = "";
    this.send({
      type: "conversation.item.create",
      item: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: trimmed }],
      },
    });
    this.send({ type: "response.create" });
    this.lastUserTranscript = trimmed;
    this.callHandler("onUserTranscript", trimmed);
    if (
      this.intentionalClose ||
      !this.open ||
      this.phase === "off" ||
      this.phase === "error" ||
      this.generation !== gen ||
      this.conductorSeq !== seq
    ) {
      return true;
    }
    this.setPhase("thinking");
    return true;
  }

  /**
   * Attach image context. Native input_image is unsupported on grok-voice (ignored);
   * returns { native: false } so UI can run chat/vision fallback.
   */
  attachImageContext(
    _jpegBase64: string,
    caption?: string,
  ): { native: boolean; note: string; captionSent: boolean } {
    void _jpegBase64;
    const trimmed =
      typeof caption === "string"
        ? boundTrim(caption, MAX_LIVE_TEXT_SCAN_LEN, MAX_SEND_TEXT_CHARS)
        : "";
    if (trimmed) {
      const captionSent = this.sendText(`(Attached image) ${trimmed}`);
      return Object.freeze({
        native: false,
        captionSent,
        note: captionSent
          ? "Realtime voice does not accept images natively; using chat vision fallback."
          : "Realtime voice is not open yet and could not deliver the image caption; using chat vision fallback.",
      });
    }
    return Object.freeze({
      native: false,
      captionSent: false,
      note: "Realtime voice does not accept images natively; using chat vision fallback.",
    });
  }

  end(notice?: string) {
    this.intentionalClose = true;
    this.generation += 1;
    this.conductorSeq += 1;
    this.clearErrorSettle();
    this.clearReconnect();
    try {
      this.connectAbort?.abort();
    } catch {
      /* ignore */
    }
    this.connectAbort = null;
    try {
      this.mintAbort?.abort();
    } catch {
      /* ignore */
    }
    this.mintAbort = null;
    this.teardownMedia(true);
    if (this.ownsSpeaker) {
      this.safeDisposeSpeaker();
    }
    this.pendingAssistantText = "";
    this.muted = false;
    this.error = null;
    this.level = 0;
    this.open = false;
    this.setPhase("off");
    if (typeof notice === "string" && notice) this.callHandler("onNotice", notice);
  }

  setMuted(next: boolean) {
    if (typeof next !== "boolean") return;
    if (this.phase === "off" || this.phase === "error") return;
    const muted = next;
    this.muted = muted;
    if (muted) this.level = 0;
    safeMicSetMuted(this.mic, muted);
    if (muted && (this.phase === "listening" || this.phase === "user_speaking")) {
      this.phase = "muted";
    } else if (!muted && this.phase === "muted") {
      this.phase = "listening";
    }
    this.emit();
  }

  toggleMute() {
    this.setMuted(!this.muted);
  }

  private clearReconnect() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private teardownMedia(closeWs: boolean) {
    this.conductorSeq += 1;
    if (this.interruptTimer) {
      clearTimeout(this.interruptTimer);
      this.interruptTimer = null;
    }
    this.safeInterruptPlayback();
    this.assistantPlaying = false;
    this.speakingStartedAtMs = null;
    this.dropCancelledResponseOutput = false;
    safeMicStop(this.mic);
    this.mic = null;
    if (closeWs) {
      const ws = this.ws;
      this.ws = null;
      this.open = false;
      safeCloseSocket(ws);
    }
  }

  private send(payload: unknown): boolean {
    const ws = this.ws;
    if (!isSocketOpen(ws)) return false;
    let serialized: string;
    try {
      serialized = JSON.stringify(payload);
    } catch {
      return false;
    }
    return safeSendSocket(ws, serialized);
  }

  private isStaleGeneration(generation: number): boolean {
    return this.generation !== generation || !isCurrentFlight(this.flight, generation);
  }

  private handleConnectFailure(message: string, reconnecting: boolean) {
    if (reconnecting && !this.intentionalClose && this.reconnectAttempt < MAX_RECONNECT_ATTEMPTS) {
      this.teardownMedia(true);
      this.onSocketClose();
      return;
    }
    this.fail(message);
  }

  private async connectAndCapture(
    generation: number,
    outerSignal?: AbortSignal,
    reconnecting = false,
  ) {
    try {
      this.mintAbort?.abort();
    } catch {
      /* ignore */
    }
    const mintAbort = new AbortController();
    this.mintAbort = mintAbort;
    const onOuter = () => mintAbort.abort();
    outerSignal?.addEventListener("abort", onOuter, { once: true });
    if (outerSignal?.aborted || this.intentionalClose || this.isStaleGeneration(generation)) {
      outerSignal?.removeEventListener("abort", onOuter);
      return;
    }
    const mintSecretFn = safeReadProp(this.deps, "mintSecret");
    if (typeof mintSecretFn !== "function") {
      outerSignal?.removeEventListener("abort", onOuter);
      this.handleConnectFailure("Voice secret could not be minted.", reconnecting);
      return;
    }
    let secret: unknown;
    try {
      secret = await withTimeout(
        (mintSecretFn as (signal?: AbortSignal) => Promise<unknown>).call(
          this.deps,
          mintAbort.signal,
        ),
        MINT_TIMEOUT_MS,
        "mint",
        "Voice secret mint timed out. Check the network, then try again.",
        mintAbort.signal,
      );
    } catch (caught) {
      outerSignal?.removeEventListener("abort", onOuter);
      if (
        mintAbort.signal.aborted ||
        this.intentionalClose ||
        this.isStaleGeneration(generation) ||
        isAbortError(caught)
      ) {
        return;
      }
      if (caught instanceof ConnectTimeoutError) {
        this.handleConnectFailure(caught.message, reconnecting);
        return;
      }
      this.handleConnectFailure(
        safeFormatError(caught, "Voice secret could not be minted."),
        reconnecting,
      );
      return;
    }
    outerSignal?.removeEventListener("abort", onOuter);
    if (
      mintAbort.signal.aborted ||
      this.intentionalClose ||
      outerSignal?.aborted ||
      this.isStaleGeneration(generation)
    ) {
      return;
    }
    const secretOk = safeReadProp(secret, "ok") === true;
    if (!secretOk) {
      const rawErr = safeReadProp(secret, "error");
      const errText =
        typeof rawErr === "string"
          ? boundTrim(rawErr, MAX_LIVE_ERROR_SCAN_LEN, MAX_ERROR_MSG_CHARS)
          : "";
      this.handleConnectFailure(errText || "Voice secret could not be minted.", reconnecting);
      return;
    }
    const rawToken = safeReadProp(secret, "value");
    const token =
      typeof rawToken === "string" && rawToken.length <= MAX_LIVE_WS_TOKEN_SCAN_LEN
        ? rawToken.trim()
        : "";
    if (!token || token.length > MAX_WS_TOKEN_CHARS || INVALID_WS_TOKEN_RE.test(token)) {
      this.handleConnectFailure("Voice secret was empty or malformed.", reconnecting);
      return;
    }

    const customFactory = safeReadProp(this.deps, "socketFactory");
    const factory =
      typeof customFactory === "function"
        ? (url: string, protocols: string[]) =>
            (customFactory as (u: string, p: string[]) => WsLike).call(this.deps, url, protocols)
        : defaultSocketFactory;
    let ws: WsLike;
    try {
      ws = factory(REALTIME_ENDPOINT, [`xai-client-secret.${token}`]);
    } catch (caught) {
      this.handleConnectFailure(safeFormatError(caught, "Live voice connection failed."), reconnecting);
      return;
    }
    const addEventListenerFn = safeReadProp(ws, "addEventListener");
    if (!isPlainRecord(ws) || typeof addEventListenerFn !== "function") {
      this.handleConnectFailure("Live voice connection failed.", reconnecting);
      return;
    }
    this.ws = ws;

    let opened = false;
    let startingMic = false;
    let closedDuringMicStart = false;
    let micAbort: AbortController | null = null;

    try {
      await withTimeout(
        new Promise<void>((resolve, reject) => {
          let settled = false;
          const cleanupOpenSignals = () => {
            outerSignal?.removeEventListener("abort", onAbort);
            mintAbort.signal.removeEventListener("abort", onAbort);
          };
          const onOpen = () => {
            if (settled) return;
            settled = true;
            opened = true;
            cleanupOpenSignals();
            this.open = true;
            resolve();
          };
          const onError = () => {
            if (settled) return;
            settled = true;
            cleanupOpenSignals();
            reject(new Error("Live voice connection failed."));
          };
          const onAbort = () => {
            if (settled) return;
            settled = true;
            cleanupOpenSignals();
            reject(Object.assign(new Error("Live voice start was canceled."), { name: "AbortError" }));
          };
          const bindListener = addEventListenerFn as (
            type: string,
            listener: (event: MessageEvent | Event) => void,
          ) => void;
          bindListener.call(ws, "open", onOpen);
          bindListener.call(ws, "error", onError);
          bindListener.call(ws, "message", (event) => {
            if (this.ws !== ws || !isSocketOpen(ws)) return;
            this.onMessage(event as MessageEvent);
          });
          bindListener.call(ws, "close", () => {
            if (this.ws !== ws) return;
            if (!opened) {
              if (!settled) {
                settled = true;
                cleanupOpenSignals();
                reject(new Error("Live voice connection closed before opening."));
              }
              return;
            }
            if (startingMic) {
              closedDuringMicStart = true;
              this.open = false;
              micAbort?.abort();
              return;
            }
            this.onSocketClose();
          });
          if (outerSignal?.aborted || mintAbort.signal.aborted) onAbort();
          else {
            outerSignal?.addEventListener("abort", onAbort, { once: true });
            mintAbort.signal.addEventListener("abort", onAbort, { once: true });
          }
        }),
        WS_OPEN_TIMEOUT_MS,
        "ws",
        "Live voice did not connect in time. Check the network, then try again.",
        outerSignal ?? mintAbort.signal,
      );
    } catch (caught) {
      if (
        this.intentionalClose ||
        isAbortError(caught) ||
        mintAbort.signal.aborted ||
        outerSignal?.aborted ||
        this.isStaleGeneration(generation)
      ) {
        if (this.ws === ws) this.teardownMedia(true);
        return;
      }
      if (caught instanceof ConnectTimeoutError) {
        this.handleConnectFailure(caught.message, reconnecting);
        return;
      }
      this.handleConnectFailure(
        safeFormatError(caught, "Live voice connection failed."),
        reconnecting,
      );
      return;
    }

    if (
      this.intentionalClose ||
      mintAbort.signal.aborted ||
      outerSignal?.aborted ||
      this.isStaleGeneration(generation)
    ) {
      if (this.ws === ws) this.teardownMedia(true);
      return;
    }

    const voiceId = resolveXaiVoiceId(this.safeGetVoiceId());
    const mode = this.safeGetMode();
    this.send({
      type: "session.update",
      session: {
        voice: voiceId,
        instructions:
          mode === "orchestrator"
            ? "You are a silent speech-to-text capture helper. Do not speak replies; only transcribe the user."
            : "You are a helpful voice assistant. Keep spoken replies concise.",
        turn_detection: { type: "server_vad" },
        audio: {
          input: {
            format: { type: "audio/pcm", rate: REALTIME_SAMPLE_RATE },
            transcription: {},
          },
          output: { format: { type: "audio/pcm", rate: REALTIME_SAMPLE_RATE } },
        },
      },
    });

    const skipMic = safeReadProp(this.deps, "skipMic") === true;
    if (!skipMic) {
      this.mic = new LiveMicStream(
        {
          onPcm16: (pcm) => {
            if (!this.open || this.muted) return;
            if (!(pcm instanceof ArrayBuffer) || pcm.byteLength < 2 || pcm.byteLength > MAX_PCM_FRAME_BYTES) {
              return;
            }
            const aligned = (pcm.byteLength & 1) === 0 ? pcm : pcm.slice(0, pcm.byteLength & ~1);
            this.send({ type: "input_audio_buffer.append", audio: bufferToBase64(aligned) });
          },
          onLevel: (level) => {
            const now = this.safeNow();
            const t = throttleLiveLevel(this.levelAt, now, level);
            if (t.emit) {
              this.level = t.value;
              this.levelAt = t.at;
              this.emit();
            }
          },
          onError: (err) => {
            const mic = safeFormatMicError(err);
            this.fail(mic || safeFormatError(err, "Microphone capture failed."));
          },
        },
        { sampleRate: REALTIME_SAMPLE_RATE },
      );

      micAbort = new AbortController();
      const parentSignal = outerSignal ?? mintAbort.signal;
      const onParentAbort = () => micAbort?.abort();
      if (parentSignal?.aborted) {
        micAbort.abort();
      } else {
        parentSignal?.addEventListener("abort", onParentAbort, { once: true });
      }
      startingMic = true;
      try {
        await withTimeout(
          this.mic.start(),
          MIC_START_TIMEOUT_MS,
          "mic-start",
          "Microphone start timed out. Check permissions or connect a mic, then try again.",
          micAbort.signal,
        );
      } catch (err) {
        startingMic = false;
        parentSignal?.removeEventListener("abort", onParentAbort);
        if (closedDuringMicStart && !this.intentionalClose) {
          safeMicStop(this.mic);
          this.mic = null;
          this.onSocketClose();
          return;
        }
        if (this.intentionalClose || isAbortError(err) || outerSignal?.aborted) {
          this.teardownMedia(true);
          return;
        }
        if (err instanceof ConnectTimeoutError) {
          this.fail(err.message);
          return;
        }
        const mic = safeFormatMicError(err);
        this.fail(mic || safeFormatError(err, "Microphone start failed."));
        return;
      }
      startingMic = false;
      parentSignal?.removeEventListener("abort", onParentAbort);
      if (closedDuringMicStart) {
        safeMicStop(this.mic);
        this.mic = null;
        if (!this.intentionalClose) this.onSocketClose();
        return;
      }
    }

    if (this.ws !== ws || !this.open || this.intentionalClose || this.isStaleGeneration(generation)) {
      if (this.ws === ws) this.teardownMedia(true);
      return;
    }

    this.reconnectAttempt = 0;
    this.setPhase(this.muted ? "muted" : "listening");
  }

  private onSocketClose() {
    this.open = false;
    this.ws = null;
    if (this.intentionalClose) {
      this.teardownMedia(false);
      return;
    }
    // Unexpected drop — reconnect with backoff up to 3 times.
    this.safeInterruptPlayback();
    this.assistantPlaying = false;
    this.speakingStartedAtMs = null;
    safeMicStop(this.mic);
    this.mic = null;
    if (this.reconnectAttempt >= MAX_RECONNECT_ATTEMPTS) {
      this.fail("Live voice connection dropped after 3 reconnect attempts. Press the speak button to try again.");
      return;
    }
    this.reconnectAttempt += 1;
    const delay = nextReconnectDelayMs(this.reconnectAttempt);
    this.setPhase("reconnecting");
    if (this.intentionalClose || this.phase === "off" || this.phase === "error") return;
    this.callHandler(
      "onNotice",
      `Live voice connection dropped. Reconnecting (${this.reconnectAttempt}/${MAX_RECONNECT_ATTEMPTS})…`,
    );
    if (this.intentionalClose || this.phase === "off" || this.phase === "error") return;
    this.clearReconnect();
    this.reconnectTimer = setTimeout(() => {
      void this.reconnectNow();
    }, delay);
  }

  private async reconnectNow() {
    if (this.intentionalClose) return;
    const ticket = beginFlight(this.flight);
    if (!ticket) return;
    try {
      this.generation = ticket.generation;
      try {
        this.connectAbort?.abort();
      } catch {
        /* ignore */
      }
      const connectAbort = new AbortController();
      this.connectAbort = connectAbort;
      this.setPhase("connecting");
      await this.connectAndCapture(ticket.generation, connectAbort.signal, true);
    } catch (caught) {
      if (this.intentionalClose || isAbortError(caught)) return;
      if (this.reconnectAttempt >= MAX_RECONNECT_ATTEMPTS) {
        this.fail(safeFormatError(caught, "Live voice connection failed."));
      } else {
        this.onSocketClose();
      }
    } finally {
      endFlight(this.flight, ticket.generation);
    }
  }

  private bargeIn() {
    const now = this.safeNow();
    const decision = decideBargeInCutoff({
      assistantPlaying: this.assistantPlaying || this.safeIsPlaybackPlaying(),
      speakingStartedAtMs: this.speakingStartedAtMs,
      nowMs: now,
      cancelAllowed: () => allowCancel(this.cancelBudget, now),
    });
    if (!decision.cut) return;
    this.conductorSeq += 1;
    this.safeInterruptPlayback();
    if (decision.sendCancel) this.send({ type: "response.cancel" });
    this.dropCancelledResponseOutput = true;
    this.assistantPlaying = false;
    this.speakingStartedAtMs = null;
    this.pendingAssistantText = "";
    this.setPhase("interrupted");
    if (this.intentionalClose || this.phase !== "interrupted") return;
    if (this.interruptTimer) clearTimeout(this.interruptTimer);
    this.interruptTimer = setTimeout(() => {
      if (this.phase === "interrupted") this.setPhase(this.muted ? "muted" : "user_speaking");
    }, INTERRUPTED_FLASH_MS);
  }

  private onMessage(event: MessageEvent) {
    if (this.intentionalClose || !this.open || this.phase === "off" || this.phase === "error") {
      return;
    }
    const rawData = safeReadProp(event, "data");
    const raw = typeof rawData === "string" ? rawData : null;
    if (!raw || raw.length > MAX_INBOUND_JSON_CHARS) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
    const msg = parsed as {
      type?: unknown;
      transcript?: unknown;
      delta?: unknown;
      text?: unknown;
      error?: { message?: unknown };
    };
    const rawType = safeReadProp(msg, "type");
    const type = typeof rawType === "string" ? rawType : "";
    if (type === "error") {
      const errObj = safeReadProp(msg, "error");
      const rawErrMsg = safeReadProp(errObj, "message");
      const trimmedErr =
        typeof rawErrMsg === "string"
          ? boundTrim(rawErrMsg, MAX_LIVE_ERROR_SCAN_LEN, MAX_ERROR_MSG_CHARS)
          : "";
      const errMsg = trimmedErr || "Live voice realtime error.";
      this.callHandler("onError", errMsg);
      return;
    }
    if (type === "input_audio_buffer.speech_started") {
      this.bargeIn();
      if (this.intentionalClose || !this.open || this.phase === "off" || this.phase === "error") {
        return;
      }
      if (this.phase !== "interrupted") this.setPhase(this.muted ? "muted" : "user_speaking");
      return;
    }
    if (type === "input_audio_buffer.speech_stopped") {
      if (this.phase === "user_speaking" || this.phase === "interrupted") {
        this.setPhase("thinking");
      }
      return;
    }
    if (
      type === "conversation.item.input_audio_transcription.delta" ||
      type === "conversation.item.input_audio_transcription.partial" ||
      type === "conversation.item.input_audio_transcription.updated" ||
      type === "input_audio_transcription.delta"
    ) {
      return;
    }
    if (type === "conversation.item.input_audio_transcription.completed") {
      const rawTranscript = safeReadProp(msg, "transcript");
      const text =
        typeof rawTranscript === "string"
          ? boundTrim(rawTranscript, MAX_LIVE_TRANSCRIPT_SCAN_LEN, MAX_LIVE_TRANSCRIPT_SCAN_LEN)
          : "";
      void this.handleUserTranscript(text);
      return;
    }
    if (type === "response.created") {
      this.dropCancelledResponseOutput = false;
      return;
    }
    if (type === "response.output_audio.delta" || type === "response.audio.delta") {
      if (this.dropCancelledResponseOutput) return;
      const rawDelta = safeReadProp(msg, "delta");
      if (typeof rawDelta === "string" && rawDelta && rawDelta.length <= MAX_AUDIO_DELTA_BASE64_CHARS) {
        const deltaGen = this.generation;
        const deltaSeq = this.conductorSeq;
        this.assistantPlaying = true;
        if (this.speakingStartedAtMs == null) this.speakingStartedAtMs = this.safeNow();
        this.setPhase("assistant_speaking");
        if (
          this.intentionalClose ||
          !this.open ||
          this.dropCancelledResponseOutput ||
          this.phase !== "assistant_speaking" ||
          this.generation !== deltaGen ||
          this.conductorSeq !== deltaSeq
        ) {
          return;
        }
        this.safePlayDeltaBase64(rawDelta);
      }
      return;
    }
    if (
      type === "response.output_audio_transcript.delta" ||
      type === "response.audio_transcript.delta" ||
      type === "response.output_text.delta"
    ) {
      if (this.dropCancelledResponseOutput) return;
      const rawDelta = safeReadProp(msg, "delta");
      const rawText = safeReadProp(msg, "text");
      const piece =
        typeof rawDelta === "string"
          ? rawDelta
          : typeof rawText === "string"
            ? rawText
            : "";
      if (piece && this.pendingAssistantText.length < MAX_PENDING_ASSISTANT_TEXT_CHARS) {
        const remaining = MAX_PENDING_ASSISTANT_TEXT_CHARS - this.pendingAssistantText.length;
        this.pendingAssistantText += piece.length <= remaining ? piece : piece.slice(0, remaining);
      }
      return;
    }
    if (
      type === "response.output_audio_transcript.done" ||
      type === "response.audio_transcript.done"
    ) {
      if (this.dropCancelledResponseOutput) {
        this.pendingAssistantText = "";
        return;
      }
      const msgTranscript = safeReadProp(msg, "transcript");
      const rawTranscript =
        typeof msgTranscript === "string" && msgTranscript
          ? msgTranscript
          : this.pendingAssistantText;
      const text = boundTrim(
        rawTranscript,
        MAX_LIVE_TRANSCRIPT_SCAN_LEN,
        MAX_PENDING_ASSISTANT_TEXT_CHARS,
      );
      this.pendingAssistantText = "";
      if (text) this.callHandler("onAssistantTranscript", text);
      return;
    }
    if (type === "response.done" || type === "response.cancelled") {
      const doneGen = this.generation;
      const doneSeq = this.conductorSeq;
      const wasDroppingCancelled = this.dropCancelledResponseOutput;
      this.dropCancelledResponseOutput = false;
      const leftover = boundTrim(
        this.pendingAssistantText,
        MAX_LIVE_TRANSCRIPT_SCAN_LEN,
        MAX_PENDING_ASSISTANT_TEXT_CHARS,
      );
      this.pendingAssistantText = "";
      this.assistantPlaying = false;
      this.speakingStartedAtMs = null;
      if (type === "response.done" && !wasDroppingCancelled && leftover) {
        this.callHandler("onAssistantTranscript", leftover);
      }
      if (
        this.intentionalClose ||
        !this.open ||
        this.phase === "off" ||
        this.phase === "error" ||
        this.generation !== doneGen ||
        this.conductorSeq !== doneSeq
      ) {
        return;
      }
      const preserveUserTurn =
        (type === "response.cancelled" || wasDroppingCancelled) &&
        (this.phase === "user_speaking" || this.phase === "interrupted");
      if (!preserveUserTurn) {
        this.setPhase(this.muted ? "muted" : "listening");
      }
    }
  }

  private async handleUserTranscript(text: string) {
    const now = this.safeNow();
    if (!shouldAcceptTranscript(this.dedupe, text, now)) return;
    const sanitized = sanitizeVoiceTranscript(text);
    if (!sanitized.ok) return;
    const clean = sanitized.text;
    this.lastUserTranscript = clean;
    this.callHandler("onUserTranscript", clean);
    if (this.intentionalClose || !this.open || this.phase === "off" || this.phase === "error") {
      return;
    }

    const mode = this.safeGetMode();
    if (mode !== "orchestrator") {
      // Direct: native realtime model already answers; transcript only.
      this.setPhase(this.muted ? "muted" : "thinking");
      return;
    }

    // Orchestrator: cancel any native audio, run local Ollama, speak via force_message.
    const seq = ++this.conductorSeq;
    const gen = this.generation;
    this.safeInterruptPlayback();
    this.assistantPlaying = false;
    this.speakingStartedAtMs = null;
    this.pendingAssistantText = "";
    this.dropCancelledResponseOutput = true;
    this.send({ type: "response.cancel" });
    this.setPhase("thinking");
    if (
      this.intentionalClose ||
      !this.open ||
      this.phase === "off" ||
      this.phase === "error" ||
      this.generation !== gen ||
      this.conductorSeq !== seq
    ) {
      return;
    }
    const customConductor = safeReadProp(this.deps, "runConductor");
    const conduct =
      typeof customConductor === "function"
        ? (input: string, opts?: { baseUrl?: string; model?: string }) =>
            (customConductor as typeof runOllamaConductor).call(this.deps, input, opts)
        : runOllamaConductor;
    const storage = getSafeLocalStorage();
    let storedBase: string | undefined;
    let storedModel: string | undefined;
    try {
      const getItem = safeReadProp(storage, "getItem");
      if (typeof getItem === "function") {
        const b = (getItem as (k: string) => unknown).call(storage, "amcos.ollama.base");
        const m = (getItem as (k: string) => unknown).call(storage, "amcos.ollama.model");
        if (typeof b === "string" && b) storedBase = b;
        if (typeof m === "string" && m) storedModel = m;
      }
    } catch {
      /* ignore private/sandboxed storage errors */
    }
    let result: unknown;
    try {
      result = await conduct(clean, {
        baseUrl: storedBase,
        model: storedModel,
      });
    } catch (caught) {
      if (
        this.intentionalClose ||
        this.phase === "off" ||
        this.phase === "error" ||
        this.phase === "reconnecting" ||
        !this.open ||
        this.generation !== gen ||
        this.conductorSeq !== seq
      ) {
        return;
      }
      this.callHandler("onNotice", safeFormatError(caught, OLLAMA_UNREACHABLE));
      if (this.intentionalClose || !this.open || this.phase === "off" || this.phase === "error") {
        return;
      }
      this.setPhase(this.muted ? "muted" : "listening");
      return;
    }
    if (
      this.intentionalClose ||
      this.phase === "off" ||
      this.phase === "error" ||
      this.phase === "reconnecting" ||
      !this.open ||
      this.generation !== gen ||
      this.conductorSeq !== seq
    ) {
      return;
    }
    const resultOk = safeReadProp(result, "ok") === true;
    if (!resultOk) {
      const rawErr = safeReadProp(result, "error");
      const errNotice =
        typeof rawErr === "string"
          ? boundTrim(rawErr, MAX_LIVE_ERROR_SCAN_LEN, MAX_ERROR_MSG_CHARS)
          : "";
      this.callHandler("onNotice", errNotice || OLLAMA_UNREACHABLE);
      if (this.intentionalClose || !this.open || this.phase === "off" || this.phase === "error") {
        return;
      }
      // Keep session alive; send nothing to a cloud model.
      this.setPhase(this.muted ? "muted" : "listening");
      return;
    }
    const rawResultText = safeReadProp(result, "text");
    const replyText =
      typeof rawResultText === "string"
        ? boundTrim(rawResultText, MAX_LIVE_TEXT_SCAN_LEN, MAX_PENDING_ASSISTANT_TEXT_CHARS)
        : "";
    if (!replyText) {
      this.setPhase(this.muted ? "muted" : "listening");
      return;
    }
    this.callHandler("onAssistantTranscript", replyText);
    if (
      this.intentionalClose ||
      !this.open ||
      this.phase === "off" ||
      this.phase === "error" ||
      this.generation !== gen ||
      this.conductorSeq !== seq
    ) {
      return;
    }
    this.speakForce(replyText);
  }

  /** Speak orchestrator text over the same realtime output (force_message). */
  speakForce(text: string) {
    if (typeof text !== "string") return;
    const trimmed = boundTrim(text, MAX_LIVE_TEXT_SCAN_LEN, MAX_SPEAK_FORCE_CHARS);
    if (
      !trimmed ||
      this.intentionalClose ||
      !this.open ||
      this.phase === "off" ||
      this.phase === "error"
    ) {
      return;
    }
    this.conductorSeq += 1;
    this.safeInterruptPlayback();
    this.assistantPlaying = false;
    this.speakingStartedAtMs = null;
    this.dropCancelledResponseOutput = false;
    this.pendingAssistantText = "";
    this.send({ type: "response.cancel" });
    this.send({
      type: "conversation.item.create",
      item: {
        type: "force_message",
        role: "assistant",
        interruptible: true,
        content: [{ type: "output_text", text: trimmed }],
      },
    });
    this.setPhase("assistant_speaking");
  }
}

/** Pure reducer helpers exported for unit tests. */
export function reduceLivePhaseAfterEvent(
  phase: LiveVoicePhase,
  event: "speech_started" | "speech_stopped" | "audio_delta" | "response_done" | "barge_cut",
  muted = false,
): LiveVoicePhase {
  if (phase === "off" || phase === "error") return phase;
  switch (event) {
    case "speech_started":
      return muted ? "muted" : "user_speaking";
    case "barge_cut":
      return "interrupted";
    case "speech_stopped":
      return "thinking";
    case "audio_delta":
      return "assistant_speaking";
    case "response_done":
      return muted ? "muted" : "listening";
    default:
      return phase;
  }
}
